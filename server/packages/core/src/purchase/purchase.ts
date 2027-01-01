/**
 * 한 구매에 구매 허락은 한 번(셋째 조각 명세 §5). 이 작업에서 사용자가 승인한 것을 요청 행에서 읽고,
 * 지금 묻는 것이 그 안인지 금액으로 가린다. 어느 쪽인지 모르면 다시 묻는다.
 */
import { and, desc, eq, gt, isNull, max, sql } from 'drizzle-orm';
import { cards, permissionRequests, taskSteps, vaultItems, type Db } from '@pickle/db';
import type { VaultRequestData } from '@pickle/vault';
import { payLabels, paysFor } from '@pickle/protocol';
import { mcpPinOf } from '../mcp/cards.js';
import { moneyIn, sameMoney } from './money.js';
import { hasMoneyWord } from './payName.js';
import { picksWallet, walletRefused } from './wallet.js';
import type { PreviousPayment } from '@pickle/agent';

export interface PurchaseApproval {
  id: string;
  title: string;
  lines: string[];
  /** 묶인 사이트와 이 승인으로 누른 것. */
  press?: (typeof permissionRequests.$inferSelect)['press'];
}

/** 묻는 금액이 모두 승인한 글에 있고, 가장 큰 금액(합계)이 같다. 금액이 없으면 같다고 보지 않는다. */
export function covered(approval: PurchaseApproval, asked: string[]): boolean {
  const had = [approval.title, ...approval.lines].flatMap(moneyIn);
  const want = asked.flatMap(moneyIn);
  const top = (all: typeof want) => Math.max(...all.map((m) => m.value));
  return want.length > 0 && want.every((w) => had.some((h) => sameMoney(w, h))) && top(want) === top(had);
}

/** 한쪽을 모르면 같다고 본다. 아래 도메인(pay.shop.example)은 같은 사이트다. */
export const sameSite = (a: string | null | undefined, b: string | null | undefined): boolean => !a || !b || a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

export { paysFor, payLabels };

/** 앞의 결제를 알리는 카드 줄의 이름. worker 만 적는다. */
export const PREVIOUS_LABEL = '앞의 결제';

/** 답한 구매 확인·허락 행이 승인한 것. 승인이 아니면 null. */
function approvalOf(r: typeof permissionRequests.$inferSelect): PurchaseApproval | null {
  if (r.kind === 'vault') {
    const v = r.vault as VaultRequestData;
    return v.form === 'card_site' && v.result === 'confirmed' && v.purchase ? { id: r.id, title: v.purchase.title, lines: v.purchase.lines, press: r.press } : null;
  }
  if (r.kind !== 'permission' || r.choice) return null;
  const option = (r.options as Array<{ id: string; label: string; declines?: boolean }>).find((o) => o.id === r.optionId);
  if (!option || option.declines || walletRefused(r) || !paysFor([r.title, option.label])) return null;
  const rows = (r.rows as Array<{ label: string; value: string }>).filter((row) => row.label !== PREVIOUS_LABEL);
  return { id: r.id, title: r.title, lines: rows.map((row) => `${row.label} ${row.value}`), press: r.press };
}

const answeredOf = (db: Db, taskId: string) =>
  db
    .select()
    .from(permissionRequests)
    .where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'answered')))
    .orderBy(desc(permissionRequests.answeredAt));

/** 이 작업에서 마지막으로 답한 허락·구매 확인이 승인이면 그 내용. 그 뒤의 거절이나 바꾸는 말([after])이 있으면 없다. */
export async function purchaseApproval(db: Db, taskId: string, after?: Date | null): Promise<PurchaseApproval | null> {
  for (const r of await answeredOf(db, taskId)) {
    // 연결한 앱의 도구 카드는 결제와 상관없다.
    if (mcpPinOf(r) || r.choice) continue;
    // 화면을 넘겨받았으면 그 앞의 승인은 없다: 사용자가 이미 눌렀을 수 있다. 넘겨받지 않은 넘기기는 답이 아니다.
    if (r.kind === 'takeover') {
      if (r.takeover?.openedAt) return null;
      continue;
    }
    if (r.spentAt || (after && (!r.answeredAt || r.answeredAt <= after))) return null;
    // 구매를 싣지 않은 카드 확인은 답이 아니다.
    const v = r.kind === 'vault' ? (r.vault as VaultRequestData) : null;
    if (v && (v.form !== 'card_site' || (v.result === 'confirmed' && !v.purchase))) continue;
    return approvalOf(r);
  }
  return null;
}

/** 이 승인으로 결제 버튼을 누른 적이 있다. */
const pressed = (r: typeof permissionRequests.$inferSelect): boolean => !!r.spentAt || (r.press?.presses.length ?? 0) > 0;

/** 마지막으로 답한 결제 카드가 거절이거나 간편결제 승인을 받지 못했다. */
export async function declinedPurchase(db: Db, taskId: string, after?: Date | null): Promise<boolean> {
  const last = (await answeredOf(db, taskId)).find((r) => r.kind === 'permission' && !r.choice && !mcpPinOf(r));
  if (!last || (after && (!last.answeredAt || last.answeredAt <= after))) return false;
  const options = last.options as Array<{ id: string; label: string; declines?: boolean }>;
  return (!!options.find((o) => o.id === last.optionId)?.declines || walletRefused(last)) && paysFor([last.title, ...options.map((o) => o.label)]);
}

/** 이 작업에서 마지막으로 답한 결제 카드. 결제와 무관한 카드는 세지 않는다. */
async function lastPayAnswer(db: Db, taskId: string) {
  return (await answeredOf(db, taskId)).find((r) => r.kind === 'permission' && !r.choice && !mcpPinOf(r) && paysFor([r.title, ...(r.options as Array<{ label: string }>).map((o) => o.label)]));
}

/** 마지막 결제 답이 승인받지 못한 간편결제다. 자율 수준과 상관없이 결제하지 않는다. */
export async function refusedWallet(db: Db, taskId: string, after?: Date | null): Promise<boolean> {
  const last = await lastPayAnswer(db, taskId);
  return !!last && !(after && (!last.answeredAt || last.answeredAt <= after)) && walletRefused(last);
}

/** 마지막 결제 답이 간편결제다(승인 여부와 상관없이). 그 결제에는 저장한 카드를 넣지 않는다. */
export async function pickedWallet(db: Db, taskId: string): Promise<boolean> {
  const last = await lastPayAnswer(db, taskId);
  return !!last && picksWallet(last.options, last.optionId);
}

/**
 * 결제 단추를 이미 누른 뒤의 다시 묻기(셋째 조각 명세 §5). 결제가 됐는지는 worker 가 모르므로, 무엇인지 적지 않은
 * 같은 금액의 물음은 카드를 띄우지 않고, 띄우는 카드에는 앞의 결제를 적는다.
 */
export async function previousPayment(db: Db, taskId: string, asked: string[], previous: PreviousPayment | undefined): Promise<{ error: string } | { row: { label: string; value: string } } | null> {
  const paid = (await answeredOf(db, taskId)).flatMap((r) => (pressed(r) ? (approvalOf(r) ?? []) : []));
  const same = paid.some((a) => covered(a, asked));
  if (same && !previous) return { error: PAID_ONCE_TEXT };
  if (previous?.result === 'failed' && paid.length > 0) return { row: { label: PREVIOUS_LABEL, value: `앞의 결제가 실패했어요: ${previous.reason}` } };
  return same ? { row: { label: PREVIOUS_LABEL, value: '같은 금액의 결제 단추를 이미 한 번 눌렀어요' } } : null;
}

export const PAID_ONCE_TEXT =
  '카드를 띄우지 않았다. 이 작업에서 같은 금액의 결제 단추를 이미 한 번 눌렀다. 화면이나 주문 내역에서 결과를 먼저 본다. 결제가 됐는지 모르면 다시 부르지 말고, 다시 결제하지 않은 채 모른다고 알린다. 화면에 실패가 보였으면 previous 를 failed 로, failure 에 화면의 까닭을 적어 다시 부른다. 다른 것을 한 번 더 사는 것이거나 앞의 누름이 다음 화면으로 넘어가기만 했으면 previous 를 another 로 적는다.';

/** 고르기만 하고 보내지 않는 것. */
export const PICKS = /^-?\s*(?:radio|checkbox|switch|tab|combobox|option|textbox)\b/;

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
  return line === null || (!PICKS.test(line) && hasMoneyWord(line));
}

/** 사용자가 바꿔 말한 뒤 새로 허락받지 않고 결제 단추를 누르려 할 때 모델에 주는 글. */
/** 허락 요청이 한도로 거절된 작업에서 사이트를 움직이는 도구에 돌려주는 글. */
export const LIMIT_BLOCKED_TEXT = '실행하지 않았다. 허락 요청이 한도로 거절됐으니 누르기·입력·vault_fill 은 쓸 수 없다. 화면 읽기만 되고, 사용자에게 하지 못한 까닭을 알리고 끝낸다.';
/** 막은 동작을 모델이 거듭 부르거나 무시하고 답하면 대신 내는 글. */
export const LIMIT_STOPPED_TEXT = '허락을 여쭐 수 있는 한도를 넘어 더 진행하지 않았어요. 열린 허락 카드에 먼저 답해 주세요.';

export const ASK_FIRST_TEXT = '누르지 않았다. 사용자가 내용을 바꿨으니 바뀐 내용으로 ask_permission 을 불러 허락을 받은 뒤에 누른다.';

/** 앞에서 승인을 쓴 뒤로 이 작업에서 카드를 넣었다(넣으려 했다). */
export async function cardFilled(db: Db, taskId: string): Promise<boolean> {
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

/** 결제를 묻거나 카드를 쓰려 한 일인데 결제가 나가지 않은 것이 분명하다. 눌렀거나 사용자가 직접 화면을 만졌으면 거짓이다. */
export async function unpaidPurchase(db: Db, taskId: string): Promise<boolean> {
  const rows = await db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId));
  if (rows.some((r) => pressed(r) || r.takeover?.openedAt)) return false;
  const [receipt] = await db
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.taskId, taskId), isNull(cards.requestId), sql`jsonb_array_length(coalesce(${cards.state}->'receipts', '[]'::jsonb)) > 0`));
  if (receipt) return false;
  return rows.some((r) => {
    if (r.kind === 'vault') return ['card', 'card_site'].includes((r.vault as VaultRequestData).form);
    return r.kind === 'permission' && !mcpPinOf(r) && paysFor([r.title, ...(r.options as Array<{ label: string }>).map((o) => o.label)]);
  });
}

export const approvalText = (a: PurchaseApproval): string => `「${a.title}」${a.lines.length ? ` (${a.lines.join(', ')})` : ''}`;

export const alreadyApprovedText = (a: PurchaseApproval): string =>
  `카드를 띄우지 않았다. 이 작업에서 이미 구매 허락을 받았다: ${approvalText(a)}. 지금 하려는 것이 이것과 같으면(상품·시간·금액) 다시 묻지 말고 진행한다. 하나라도 다르거나 한 번 더 사는 것이면 ask_permission 을 다시 부른다.`;

const savedCardsIn = (asked: string[]): string[] => [...asked.join(' ').matchAll(/저장(?:한|된|해 둔)\s?카드\s?(?:[:：]\s?)?끝\s?(?:네 자리\s?)?(\d{4})/g)].map((m) => m[1]!);

/** 허락 카드가 저장한 카드로 낸다고 적었는가. */
export const namesSavedCard = (asked: string[]): boolean => savedCardsIn(asked).length > 0;

/** 「저장한 카드 끝 1111」이라고 적었는데 그런 카드가 없으면 모델에 줄 글. */
export async function missingCardText(db: Db, userId: string, asked: string[]): Promise<string | null> {
  const named = savedCardsIn(asked);
  if (named.length === 0) return null;
  const saved = await db.select({ last4: vaultItems.cardLast4 }).from(vaultItems).where(and(eq(vaultItems.userId, userId), eq(vaultItems.kind, 'card')));
  const gone = named.find((n) => !saved.some((s) => s.last4 === n));
  return gone ? `카드를 띄우지 않았다. 저장한 카드 가운데 끝 ${gone} 은 없다(앞 대화의 카드는 지워졌다). 저장된 비밀 목록의 카드를 쓰고, 카드가 없으면 request_card 부터 부른다.` : null;
}
