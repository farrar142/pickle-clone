/**
 * 결제 버튼은 허락한 뒤에만 누른다. 「매번」·「되돌리기 힘든 일만」 수준에서 결제·주문·예약을 끝낼 수 있는 누름과 Enter 보내기는
 * 누르는 순간의 실제 요소로 판정해, 이 작업의 구매 승인이 그 사이트·금액에 맞을 때만 실행한다. 승인 하나는 한 결제의 흐름에 쓴다.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { permissionRequests, permissionRules, pickles, type Db } from '@pickle/db';
import { strictAutonomy } from '@pickle/agent';
import { siteName, type Press } from '@pickle/computer';
import { moneyIn, pageAmounts, payable, sameMoney } from './money.js';
import { elementLine, nameKey, nameKind, nameOf, paysLast } from './payName.js';
import { allowsPaying } from './payRule.js';
import { cardFilled, declinedPurchase, PICKS, purchaseApproval, sameSite, spendApproval } from './purchase.js';

export { allowsPaying };

/** 이름만으로는 무엇을 누르는지 모르는 것. */
const GENERIC = /^(?:확인|완료|다음|계속|진행|동의|동의하고 계속|전송|보내기|제출|ok|okay|confirm|submit|continue|next|done|yes|send|checkout|check out|確認|完了|次へ|続ける|送信|同意|はい)(?:\s*(?:하기|する))?$/i;
/** 이보다 긴 글은 버튼 이름이 아니라 감싼 영역의 글이다. */
const NAME_MAX = 80;

/** `name`: 결제를 끝낼 수 있는 누름. `unknown`: 무엇을 누르는지 모르는 누름·보내기. `free`: 그 밖. */
export function pressKind(press: Press): { kind: 'free' | 'unknown' } | { kind: 'name'; name: string } {
  if (press.pick) return { kind: 'free' };
  const short = press.names.filter((n) => n.length <= NAME_MAX);
  const paying = short.find((n) => !GENERIC.test(n) && nameKind(n) === 'pay');
  if (paying) return { kind: 'name', name: paying };
  if (short.length === 0 || short.some((n) => GENERIC.test(n) || nameKind(n) === 'unsure')) return { kind: 'unknown' };
  return { kind: 'free' };
}

/** 카드 번호 칸이나 결제 금액이 있거나, 주소·제목이 결제 화면이다. */
export function looksLikePayment(press: Press): boolean {
  if (press.cardField || /\/(?:checkout|payment|pay)(?:[/?#.]|$)/i.test(press.url)) return true;
  if (press.headings.some((h) => /결제|checkout|payment|お支払|決済/i.test(h) && !/완료|내역|수단|안내|complete|history|method|完了|履歴|方法|案内/i.test(h))) return true;
  return pageAmounts(press.text).length > 0;
}

/** 모델이 마지막으로 본 화면. */
function lastPage(seen: unknown): string {
  if (typeof seen === 'string') return seen.includes('[ref=') ? seen : '';
  if (!seen || typeof seen !== 'object') return '';
  for (const v of Object.values(seen).reverse()) {
    const found = lastPage(v);
    if (found) return found;
  }
  return '';
}

/**
 * 실제 요소를 읽을 수 없는 브라우저(내 PC)의 누름: 모르는 누름으로 본다.
 * 모델이 본 줄의 이름이 결제 말이면 그것은 결제 누름이다(더 막는 쪽으로만 쓴다).
 */
export function seenPress(tool: string, input: unknown, seen: unknown, url: string): Press {
  const ref = (input as { ref?: unknown } | null)?.ref;
  const line = tool === 'browser_click' && typeof ref === 'string' ? elementLine(seen, ref) : null;
  const name = line ? nameOf(line) : '';
  const page = lastPage(seen);
  return {
    names: name && nameKind(name) === 'pay' ? [name] : [],
    pick: !!line && PICKS.test(line),
    url,
    cardField: /textbox "[^"]*(?:카드\s*번호|card\s*number|カード番号)/i.test(page),
    headings: [...page.matchAll(/heading "([^"]*)"/g)].map((m) => m[1]!),
    text: page,
  };
}

export const PAY_APPROVAL_TEXT = '누르지 않았다. 결제·주문·예약을 끝내는 누름과 보내기는 허락을 받은 뒤에만 한다. 상품·결제 금액을 줄에 적고 제목이나 버튼에 결제·주문·구매·예약·신청·송금·충전처럼 하려는 일을 써서 ask_permission 을 부른 뒤, 승인되면 누른다.';
export const PAY_DECLINED_TEXT = '누르지 않았다. 사용자가 거절했다. 다시 묻지 말고, 누르지 않은 채 end_declined 로 그만둔다.';
/** 막은 누름을 거듭 불러 작업을 끝낼 때의 답. */
export const PAY_STOPPED_TEXT = '허락을 받지 못해 결제 버튼은 누르지 않았어요.';

export interface Held {
  text: string;
  /** 같은 누름인지 보는 값. */
  key: string;
}

/**
 * 누르기 직전의 판정. 막으면 모델에 줄 글을 낸다. 누르게 두면 승인에 누른 것을 **하기 전에** 적는다
 * (worker 가 그사이 죽어도 되살아나지 않는다).
 */
export async function judgePress(db: Db, o: { userId: string; taskId: string; fromCall: boolean; press: Press; after: Date | null; at: Date }): Promise<Held | null> {
  const { press } = o;
  const kind = pressKind(press);
  if (kind.kind === 'free') return null;
  const filled = await cardFilled(db, o.taskId);
  if (kind.kind === 'unknown' && !filled && !looksLikePayment(press)) return null;

  const name = kind.kind === 'name' ? kind.name : (press.names[0] ?? '');
  const key = nameKey(name);
  const site = siteName(press.url);
  const named = press.names.flatMap(moneyIn);
  const amounts = named.length > 0 ? named : pageAmounts(press.text);
  const approval = await purchaseApproval(db, o.taskId, o.after);
  const fits =
    !!approval &&
    sameSite(approval.press?.site, site) &&
    !(approval.press?.names ?? []).includes(key) &&
    (() => {
      const had = payable([approval.title, ...approval.lines]);
      return had.length === 0 || amounts.length === 0 || amounts.some((a) => had.some((h) => sameMoney(a, h)));
    })();

  if (!fits && (await gated(db, o, amounts))) {
    return { text: (await declinedPurchase(db, o.taskId, o.after)) ? PAY_DECLINED_TEXT : PAY_APPROVAL_TEXT, key };
  }
  if (approval) {
    await db
      .update(permissionRequests)
      .set({ press: { site: approval.press?.site ?? site, names: [...(approval.press?.names ?? []), key] } })
      .where(eq(permissionRequests.id, approval.id));
    if ((kind.kind === 'name' && paysLast(name)) || (kind.kind === 'unknown' && filled)) await spendApproval(db, o.taskId, o.at);
  }
  return null;
}

/** 승인이 있어야 하는 사용자인가. */
async function gated(db: Db, o: { userId: string; fromCall: boolean; press: Press }, amounts: ReturnType<typeof moneyIn>): Promise<boolean> {
  const [p] = await db.select({ autonomy: pickles.autonomy }).from(pickles).where(eq(pickles.userId, o.userId)).limit(1);
  if ((o.fromCall ? strictAutonomy(p?.autonomy) : p?.autonomy) === 'ask_when_needed') return false;
  // 통화에서 시작한 일에는 「허락 없이」 예외를 쓰지 않는다. 바깥 글을 읽은 일에서 저장한 예외도 세지 않는다.
  if (o.fromCall) return true;
  const rules = await db.select({ text: permissionRules.text }).from(permissionRules).where(and(eq(permissionRules.userId, o.userId), isNull(permissionRules.pausedAt), eq(permissionRules.tainted, false)));
  const scope = { text: [o.press.url, ...o.press.headings, o.press.text].join('\n'), amounts };
  return !rules.some((r) => allowsPaying(r.text, scope));
}

/** 주문·결제가 끝났다고 말하는 화면 글. */
const DONE = /(?:주문|결제|예약|구매|송금|이체|충전|후원)(?:이|가)?\s*(?:정상적으로\s*)?(?:완료|접수)(?:\s*(?:되었|됐|했)|(?=\s*(?:$|[!."])))|order (?:confirmed|placed|complete)|thank you for your order|payment (?:successful|complete)|(?:注文|決済|予約|送金)(?:が)?完了|ご注文ありがとう/im;

/** 누른 뒤의 화면에 끝났다고 보이면 그 승인은 쓴 것이다. */
export async function spendIfDone(db: Db, taskId: string, seen: string, at: Date): Promise<void> {
  if (!DONE.test(seen)) return;
  await db
    .update(permissionRequests)
    .set({ spentAt: at })
    .where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'answered'), isNull(permissionRequests.spentAt), sql`jsonb_array_length(coalesce(${permissionRequests.press}->'names', '[]'::jsonb)) > 0`));
}
