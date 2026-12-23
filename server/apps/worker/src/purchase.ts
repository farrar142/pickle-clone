/**
 * 한 구매에 구매 허락은 한 번(셋째 조각 명세 §5). 이 작업에서 사용자가 승인한 것을 요청 행에서 읽고,
 * 지금 묻는 것이 그 안인지 금액으로 가린다. 어느 쪽인지 모르면 다시 묻는다.
 */
import { and, desc, eq, gt, isNull, max, sql } from 'drizzle-orm';
import { permissionRequests, taskSteps, vaultItems, type Db } from '@pickle/db';
import type { VaultRequestData } from '@pickle/vault';

export interface PurchaseApproval {
  id: string;
  title: string;
  lines: string[];
}

const PAYS = /결제|주문|구매|예약|신청/;
const CART = /장바구니|담기/;

const AMOUNT = /(?:₩\s?(\d[\d,]*))|(?:(\d[\d,]*)\s?(?:원|KRW))/g;
const amountsOf = (texts: string[]): number[] => texts.flatMap((t) => [...t.matchAll(AMOUNT)].map((m) => Number((m[1] ?? m[2]!).replaceAll(',', ''))));

/** 묻는 금액이 모두 승인한 글에 있고, 가장 큰 금액(합계)이 같다. 금액이 없으면 같다고 보지 않는다. */
export function covered(approval: PurchaseApproval, asked: string[]): boolean {
  const had = amountsOf([approval.title, ...approval.lines]);
  const want = amountsOf(asked);
  return want.length > 0 && want.every((n) => had.includes(n)) && Math.max(...want) === Math.max(...had);
}

export const paysFor = (texts: string[]): boolean => texts.some((t) => PAYS.test(t) && !CART.test(t));

/** 이 작업에서 마지막으로 답한 허락·구매 확인이 승인이면 그 내용. 그 뒤의 거절이나 바꾸는 말([after])이 있으면 없다. */
export async function purchaseApproval(db: Db, taskId: string, after?: Date | null): Promise<PurchaseApproval | null> {
  const rows = await db
    .select()
    .from(permissionRequests)
    .where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'answered')))
    .orderBy(desc(permissionRequests.answeredAt));
  for (const r of rows) {
    // 화면을 넘겨받았으면 그 앞의 승인은 없다: 사용자가 이미 눌렀을 수 있다. 넘겨받지 않은 넘기기는 답이 아니다.
    if (r.kind === 'takeover') {
      if (r.takeover?.openedAt) return null;
      continue;
    }
    if (r.spentAt || (after && (!r.answeredAt || r.answeredAt <= after))) return null;
    if (r.kind === 'vault') {
      const v = r.vault as VaultRequestData;
      if (v.form !== 'card_site') continue;
      if (v.result === 'confirmed' && v.purchase) return { id: r.id, title: v.purchase.title, lines: v.purchase.lines };
      if (v.result === 'confirmed') continue;
      return null;
    }
    const option = (r.options as Array<{ id: string; label: string; declines?: boolean }>).find((o) => o.id === r.optionId);
    if (!option || option.declines || !paysFor([r.title, option.label])) return null;
    return { id: r.id, title: r.title, lines: (r.rows as Array<{ label: string; value: string }>).map((row) => `${row.label} ${row.value}`) };
  }
  return null;
}

/** 누르면 결제가 나갈 수 있는 것의 이름. */
const PAY_BUTTON = /결제|주문|구매|예약|신청|pay|buy|order|checkout/i;
/** 고르기만 하고 보내지 않는 것. */
const PICKS = /^-?\s*(?:radio|checkbox|switch|tab|combobox|option|textbox)\b/;

/** 모델이 마지막으로 본 접근성 트리에서 [ref] 인 줄. 못 찾으면 null. */
export function lineOfRef(seen: unknown, ref: string): string | null {
  if (typeof seen === 'string') return seen.split('\n').findLast((l) => l.includes(`[ref=${ref}]`))?.trim() ?? null;
  if (!seen || typeof seen !== 'object') return null;
  for (const v of Object.values(seen).reverse()) {
    const found = lineOfRef(v, ref);
    if (found) return found;
  }
  return null;
}

/** 누르면 결제가 나갈 수 있는 단추다. 무엇을 누르는지 모르면 결제 단추로 본다. */
export function pressesPayButton(input: unknown, seen: unknown): boolean {
  const ref = (input as { ref?: unknown } | null)?.ref;
  const line = typeof ref === 'string' ? lineOfRef(seen, ref) : null;
  return line === null || (!PICKS.test(line) && PAY_BUTTON.test(line));
}

/** 사용자가 바꿔 말한 뒤 새로 허락받지 않고 결제 단추를 누르려 할 때 모델에 주는 글. */
/** 허락 요청이 한도로 거절된 작업에서 사이트를 움직이는 도구에 돌려주는 글. */
export const LIMIT_BLOCKED_TEXT = '실행하지 않았다. 허락 요청이 한도로 거절됐으니 누르기·입력·vault_fill 은 쓸 수 없다. 화면 읽기만 되고, 사용자에게 하지 못한 까닭을 알리고 끝낸다.';
/** 막은 동작을 모델이 거듭 부르거나 무시하고 답하면 대신 내는 글. */
export const LIMIT_STOPPED_TEXT = '허락을 여쭐 수 있는 한도를 넘어 더 진행하지 않았어요. 열린 허락 카드에 먼저 답해 주세요.';

export const ASK_FIRST_TEXT = '누르지 않았다. 사용자가 내용을 바꿨으니 바뀐 내용으로 ask_permission 을 불러 허락을 받은 뒤에 누른다.';

/** 앞에서 승인을 쓴 뒤로 이 작업에서 카드를 넣었다(넣으려 했다). */
async function cardFilled(db: Db, taskId: string): Promise<boolean> {
  const [spent] = await db.select({ at: max(permissionRequests.spentAt) }).from(permissionRequests).where(eq(permissionRequests.taskId, taskId));
  const [step] = await db
    .select({ id: taskSteps.seq })
    .from(taskSteps)
    .where(and(eq(taskSteps.taskId, taskId), eq(taskSteps.tool, 'vault_fill'), sql`${taskSteps.input}->>'field' like 'card%'`, spent?.at ? gt(taskSteps.startedAt, spent.at) : undefined))
    .limit(1);
  return step !== undefined;
}

export async function spendApproval(db: Db, taskId: string, at: Date): Promise<void> {
  await db
    .update(permissionRequests)
    .set({ spentAt: at })
    .where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'answered'), isNull(permissionRequests.spentAt)));
}

/**
 * 결제가 나갔을 수 있는 동작이면 **하기 전에** 승인을 쓴 것으로 적는다(worker 가 그사이 죽어도 되살아나지 않는다).
 * 카드를 넣은 뒤의 누름·보내기, 또는 결제 단추 이름의 누름. 무엇을 누르는지 모르면 결제 단추로 본다.
 */
export async function spendOnPress(db: Db, o: { taskId: string; tool: string; input: unknown; seen: unknown; at: Date }): Promise<void> {
  const input = (o.input ?? {}) as { ref?: unknown; submit?: unknown };
  const click = o.tool === 'browser_click';
  if (!click && !(o.tool === 'browser_type' && input.submit)) return;
  const line = click && typeof input.ref === 'string' ? lineOfRef(o.seen, input.ref) : null;
  if (line && PICKS.test(line)) return;
  const pays = click && pressesPayButton(input, o.seen);
  if (pays || (await cardFilled(db, o.taskId))) await spendApproval(db, o.taskId, o.at);
}

export const approvalText = (a: PurchaseApproval): string => `「${a.title}」${a.lines.length ? ` (${a.lines.join(', ')})` : ''}`;

export const alreadyApprovedText = (a: PurchaseApproval): string =>
  `카드를 띄우지 않았다. 이 작업에서 이미 구매 허락을 받았다: ${approvalText(a)}. 지금 하려는 것이 이것과 같으면(상품·시간·금액) 다시 묻지 말고 진행한다. 하나라도 다르거나 한 번 더 사는 것이면 ask_permission 을 다시 부른다.`;

const savedCardsIn = (asked: string[]): string[] => [...asked.join(' ').matchAll(/저장(?:한|된|해 둔)\s?카드\s?(?:[:：]\s?)?끝\s?(?:네 자리\s?)?(\d{4})/g)].map((m) => m[1]!);

/** 허락 카드가 저장한 카드로 낸다고 적었는가. */
export const namesSavedCard = (asked: string[]): boolean => savedCardsIn(asked).length > 0;

/** 결제를 가리키는지 볼 글: 제목과 하지 않는 쪽이 아닌 선택지. */
export const payLabels = (input: { title: string; options: Array<{ label: string; declines?: boolean }> }): string[] => [input.title, ...input.options.filter((o) => !o.declines).map((o) => o.label)];

/** 「저장한 카드 끝 1111」이라고 적었는데 그런 카드가 없으면 모델에 줄 글. */
export async function missingCardText(db: Db, userId: string, asked: string[]): Promise<string | null> {
  const named = savedCardsIn(asked);
  if (named.length === 0) return null;
  const saved = await db.select({ last4: vaultItems.cardLast4 }).from(vaultItems).where(and(eq(vaultItems.userId, userId), eq(vaultItems.kind, 'card')));
  const gone = named.find((n) => !saved.some((s) => s.last4 === n));
  return gone ? `카드를 띄우지 않았다. 저장한 카드 가운데 끝 ${gone} 은 없다(앞 대화의 카드는 지워졌다). 저장된 비밀 목록의 카드를 쓰고, 카드가 없으면 request_card 부터 부른다.` : null;
}
