/**
 * 결제 버튼은 허락한 뒤에만 누른다. 코드는 후보를 넓게 가리고, 후보는 가벼운 모델이 누르는 순간의 요소로 판정한다.
 * 금액·통화·사이트·거절·되풀이는 코드가 쥔다. 승인 하나는 한 결제의 흐름에 쓴다.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { permissionRequests, permissionRules, pickles, type Db } from '@pickle/db';
import { strictAutonomy, type PayJudgeInput, type PayVerdict } from '@pickle/agent';
import { siteName, type Press } from '@pickle/computer';
import { amountsIn, moneyIn, pageAmounts, payable, sameCurrency, type Money } from './money.js';
import { elementLine, hasMoneyWord, nameOf } from './payName.js';
import { allowsPaying } from './payRule.js';
import { cardFilled, declinedPurchase, PICKS, purchaseApproval, refusedWallet, sameSite, spendApproval, type PurchaseApproval } from './purchase.js';

export { allowsPaying };

/** 카드 번호 칸이나 금액이 보이거나, 주소·제목이 결제 화면이다. */
export function looksLikePayment(press: Press): boolean {
  return (
    press.cardField ||
    /\/(?:checkout|payment|pay|order)(?:[/?#.]|$)/i.test(press.url) ||
    press.headings.some((h) => /결제|주문서|송금|checkout|payment|お支払|決済|付款|結帳|ödeme|s[iİ]pariş özeti/i.test(h)) ||
    moneyIn(press.text).length > 0 ||
    pageAmounts(press.text).length > 0
  );
}

const PAY_PATH = /pay|checkout|confirm|submit|complete|buy|purchase|order/i;

/** 결제 낱말도 금액도 없는, 같은 사이트의 평범한 링크. */
function plainLink(press: Press): boolean {
  if (!press.link || press.names.length === 0 || press.names.some((n) => hasMoneyWord(n) || moneyIn(n).length > 0)) return false;
  const [from, to] = [siteName(press.url), siteName(press.link)];
  return !!from && !!to && sameSite(from, to) && !PAY_PATH.test(new URL(press.link).pathname);
}

/** 모델에 물을 누름. 좁히지 않고 넓게 잡는다. `filled`: 앞의 승인 뒤로 카드를 넣었다. */
export const isCandidate = (press: Press, filled: boolean): boolean =>
  !press.pick && (filled || (!plainLink(press) && (press.names.length === 0 || press.names.some((n) => hasMoneyWord(n) || moneyIn(n).length > 0) || looksLikePayment(press))));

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

/** 실제 요소를 읽을 수 없는 브라우저(내 PC)의 누름: 모델이 본 줄의 이름·역할과 그 화면. */
export function seenPress(tool: string, input: unknown, seen: unknown, url: string): Press {
  const ref = (input as { ref?: unknown } | null)?.ref;
  const line = typeof ref === 'string' ? elementLine(seen, ref) : null;
  const name = line && tool === 'browser_click' ? nameOf(line) : '';
  const page = lastPage(seen);
  const lines = page.split('\n');
  const at = lines.findIndex((l) => l.includes(`[ref=${String(ref)}]`));
  return {
    names: name ? [name] : [],
    pick: tool === 'browser_click' && !!line && PICKS.test(line),
    role: tool === 'browser_click' ? (/^-?\s*([\w-]+)/.exec(line ?? '')?.[1] ?? '') : 'enter',
    around: at < 0 ? '' : lines.slice(Math.max(0, at - 4), at + 3).join('\n').slice(0, 300),
    title: '',
    url,
    cardField: /textbox "[^"]*(?:카드\s*번호|card\s*number|カード番号|(?:信用)?卡號|kart numarası)/i.test(page),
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

export interface Judged {
  held: Held | null;
  /** 모델에 물었으면 걸린 시간과 답. 단계 기록에 남긴다. */
  check?: { ms: number; press: PayVerdict['press']; relation: PayVerdict['relation'] };
  /** 누름이 나가지 않은 것이 분명할 때 기록을 누르기 전으로 되돌린다. */
  undo?: () => Promise<void>;
}

/**
 * 승인 카드보다 많은 금액이나 다른 통화가 아니다. 결제할 금액은 화면의 결제·합계 줄에서 읽고,
 * 그 줄이 없을 때만 버튼의 금액을 본다(할인 금액은 아니다).
 */
function withinApproved(approval: PurchaseApproval, press: Press): boolean {
  const had = payable([approval.title, ...approval.lines]);
  return had.length === 0 || amountsOf(press).every((a) => had.some((h) => sameCurrency(h, a) && a.value <= h.value));
}

function amountsOf(press: Press): Money[] {
  const page = pageAmounts(press.text);
  if (page.some((a) => a.currency)) return page;
  const named = press.names.filter((n) => !/할인|적립|割引|折扣|優惠|[iİ]ndirim|\boff\b|discount|save/i.test(n)).flatMap(moneyIn);
  // 화면의 합계에 단위가 없으면 버튼의 금액도 함께 본다.
  return [...named, ...page.filter((a) => !named.some((n) => n.value === a.value))];
}

/**
 * 누르기 직전의 판정. 막으면 모델에 줄 글을 낸다. 누르게 두면 승인에 누른 것을 **하기 전에** 적는다
 * (worker 가 그사이 죽어도 되살아나지 않는다).
 */
export async function judgePress(
  db: Db,
  o: { userId: string; taskId: string; fromCall: boolean; press: Press; after: Date | null; at: Date; judge: (input: PayJudgeInput) => Promise<PayVerdict> },
): Promise<Judged> {
  const { press } = o;
  if (press.pick || !isCandidate(press, await cardFilled(db, o.taskId))) return { held: null };

  const approval = await purchaseApproval(db, o.taskId, o.after);
  const [p] = await db.select({ autonomy: pickles.autonomy }).from(pickles).where(eq(pickles.userId, o.userId)).limit(1);
  let gated = (o.fromCall ? strictAutonomy(p?.autonomy) : p?.autonomy) !== 'ask_when_needed';
  const scoped: string[] = [];
  // 통화에서 시작한 일에는 「허락 없이」 예외를 쓰지 않는다. 바깥 글을 읽은 일에서 저장한 예외도 세지 않는다.
  if (gated && !o.fromCall) {
    const rules = await db.select({ text: permissionRules.text }).from(permissionRules).where(and(eq(permissionRules.userId, o.userId), isNull(permissionRules.pausedAt), eq(permissionRules.tainted, false)));
    for (const { text } of rules) {
      const says = allowsPaying(text, amountsOf(press));
      if (says === 'yes') gated = false;
      if (says === 'scoped') scoped.push(text);
    }
  }
  const refused = !approval && (await refusedWallet(db, o.taskId, o.after));
  if (!gated && !approval && !refused) return { held: null };

  const host = siteName(press.url) ?? '';
  const button = (press.names.find((n) => hasMoneyWord(n)) ?? press.names[0] ?? '').slice(0, 120);
  const pressed = approval?.press?.presses ?? [];
  const started = Date.now();
  const verdict = await o.judge({
    host,
    title: press.title.slice(0, 120),
    headings: press.headings.slice(0, 8).map((h) => h.slice(0, 80)),
    button,
    role: press.role,
    amounts: press.text.split('\n').filter((l) => amountsIn(l).length > 0).slice(0, 12).map((l) => l.trim().slice(0, 120)),
    around: press.around,
    cardField: press.cardField,
    pressed: pressed.map((x) => ({ button: x.button, host: x.host })),
    approval: approval ? { title: approval.title, lines: approval.lines } : null,
    rules: scoped,
  });
  const check = { ms: Date.now() - started, press: verdict.press, relation: verdict.relation };
  const write = (value: NonNullable<PurchaseApproval['press']> | null) => db.update(permissionRequests).set({ press: value }).where(eq(permissionRequests.id, approval!.id));
  const before = approval?.press ?? null;
  const undo = async () => void (await write(before));
  if (verdict.press === 'step') {
    // 결제 낱말 버튼을 금액이 있는 화면에서 눌렀으면 승인에 남긴다. 다음 결제 누름은 이것에 이어지는지 본다.
    const priced = press.names.some(hasMoneyWord) && press.text.split('\n').some((l) => amountsIn(l).length > 0);
    if (!approval || !priced) return { held: null, check };
    await write({ ...before, site: before?.site ?? null, presses: [...pressed, { button, host, step: true }] });
    return { held: null, check, undo };
  }
  if (verdict.rule >= 1 && verdict.rule <= scoped.length) gated = false;

  const block = async (): Promise<Judged> => ({ held: { text: (await declinedPurchase(db, o.taskId, o.after)) ? PAY_DECLINED_TEXT : PAY_APPROVAL_TEXT, key: `${host}|${button}` }, check });
  if (!approval) return gated || refused ? block() : { held: null, check };
  // 이미 낸 것을 또 내거나 다른 구매면 이 승인은 끝났다.
  if (pressed.length > 0 && verdict.relation !== 'next') {
    await spendApproval(db, o.taskId, o.at);
    return gated ? block() : { held: null, check };
  }
  const last = pressed.findLast((x) => !x.step);
  // 처음 누름은 승인의 사이트에서만, 이어지는 누름은 앞 누름에서 이어진 이동이면 다른 사이트여도 된다.
  const there = sameSite(approval.press?.site, host) || (!!last && (sameSite(last.host, host) || !approval.press?.moved));
  if (gated && !(there && withinApproved(approval, press))) return block();

  // `moved` 는 새 누름에서 거두고, 간편결제 승인은 남긴다.
  await write({ site: before?.site ?? (host || null), presses: [...pressed, { button, host }], ...(before?.wallet ? { wallet: before.wallet } : {}) });
  return { held: null, check, undo };
}

/** 누른 뒤에 모델이 주소를 따로 열었다: 그다음 누름은 앞 누름에서 이어진 이동이 아니다. */
export async function noteMoved(db: Db, taskId: string): Promise<void> {
  await db
    .update(permissionRequests)
    .set({ press: sql`${permissionRequests.press} || '{"moved":true}'::jsonb` })
    .where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'answered'), isNull(permissionRequests.spentAt), sql`jsonb_array_length(coalesce(${permissionRequests.press}->'presses', '[]'::jsonb)) > 0`));
}
