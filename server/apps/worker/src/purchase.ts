/**
 * 한 구매에 구매 허락은 한 번(셋째 조각 명세 §5). 이 작업에서 사용자가 승인한 것을 요청 행에서 읽고,
 * 지금 묻는 것이 그 안인지 금액으로 가린다. 어느 쪽인지 모르면 다시 묻는다.
 */
import { and, desc, eq } from 'drizzle-orm';
import { permissionRequests, vaultItems, type Db } from '@pickle/db';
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
    if (after && (!r.answeredAt || r.answeredAt <= after)) return null;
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

export const approvalText = (a: PurchaseApproval): string => `「${a.title}」${a.lines.length ? ` (${a.lines.join(', ')})` : ''}`;

export const alreadyApprovedText = (a: PurchaseApproval): string =>
  `카드를 띄우지 않았다. 이 작업에서 이미 구매 허락을 받았다: ${approvalText(a)}. 지금 하려는 것이 이것과 같으면(상품·시간·금액) 다시 묻지 말고 진행한다. 하나라도 다르거나 한 번 더 사는 것이면 ask_permission 을 다시 부른다.`;

/** 「저장한 카드 끝 1111」이라고 적었는데 그런 카드가 없으면 모델에 줄 글. */
export async function missingCardText(db: Db, userId: string, asked: string[]): Promise<string | null> {
  const named = [...asked.join(' ').matchAll(/저장(?:한|된|해 둔)\s?카드\s?(?:[:：]\s?)?끝\s?(?:네 자리\s?)?(\d{4})/g)].map((m) => m[1]!);
  if (named.length === 0) return null;
  const saved = await db.select({ last4: vaultItems.cardLast4 }).from(vaultItems).where(and(eq(vaultItems.userId, userId), eq(vaultItems.kind, 'card')));
  const gone = named.find((n) => !saved.some((s) => s.last4 === n));
  return gone ? `카드를 띄우지 않았다. 저장한 카드 가운데 끝 ${gone} 은 없다(앞 대화의 카드는 지워졌다). 저장된 비밀 목록의 카드를 쓰고, 카드가 없으면 request_card 부터 부른다.` : null;
}
