/**
 * 결제 버튼은 허락한 뒤에만 누른다. 「매번」·「되돌리기 힘든 일만」 수준에서 결제·주문·예약을 끝낼 수 있는 누름과 Enter 보내기는
 * 이 작업에 아직 쓰지 않은 구매 승인이 있어야 실행한다.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { permissionRules, pickles, type Db } from '@pickle/db';
import { strictAutonomy } from '@pickle/agent';
import { elementLine, endsPayment, nameOf } from './payName.js';
import { cardFilled, covered, PICKS, purchaseApproval } from './purchase.js';

/** 이름만으로는 무엇을 누르는지 모르는 것. */
const GENERIC = /^(?:확인|완료|다음|계속|진행|동의|동의하고 계속|전송|보내기|제출|ok|okay|confirm|submit|continue|next|done|yes|send|checkout|check out|確認|完了|次へ|続ける|送信|同意|はい)(?:\s*(?:하기|する))?$/i;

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

/** 카드 번호 칸이 있거나 주소·제목이 결제 화면이다. */
export function looksLikePayment(seen: unknown, url: string): boolean {
  if (/\/(?:checkout|payment|pay)(?:[/?#.]|$)/i.test(url)) return true;
  const page = lastPage(seen);
  if (/textbox "[^"]*(?:카드\s*번호|card\s*number|カード番号)/i.test(page)) return true;
  return [...page.matchAll(/heading "([^"]*)"/g)].some(([, h]) => /결제|checkout|payment|お支払|決済/i.test(h!) && !/완료|내역|수단|complete|history|method|完了|履歴|方法/i.test(h!));
}

/** `name`: 결제를 끝내는 누름. `unknown`: 무엇을 누르는지 모르는 누름·보내기. `free`: 그 밖. */
export function pressKind(tool: string, input: unknown, seen: unknown): { kind: 'free' | 'unknown' } | { kind: 'name'; name: string } {
  const i = (input ?? {}) as { ref?: unknown; submit?: unknown; text?: unknown };
  if (tool === 'browser_type') return { kind: i.submit || (typeof i.text === 'string' && i.text.includes('\n')) ? 'unknown' : 'free' };
  if (tool !== 'browser_click') return { kind: 'free' };
  const line = typeof i.ref === 'string' ? elementLine(seen, i.ref) : null;
  if (line === null) return { kind: 'unknown' };
  if (PICKS.test(line)) return { kind: 'free' };
  const name = nameOf(line);
  if (!name || GENERIC.test(name)) return { kind: 'unknown' };
  return endsPayment(name) ? { kind: 'name', name } : { kind: 'free' };
}

/** 사용자의 말로 저장한 「묻지 말고 사라」는 예외. 어느 가게·물건까지인지는 모델이 적힌 대로 따른다. */
const NO_ASK = /그냥|알아서|묻지\s*(?:말|않|마)|물어\s?보지|여쭤\s?보지|확인\s*(?:없이|하지\s*(?:말|않|마))|허락\s*(?:없이|받지)|without (?:asking|checking|confirm)|(?:don['’]?t|do not|no need to) (?:ask|check|confirm)|聞かず|聞かないで|確認(?:せず|なし|しないで)|許可なし/i;
/** 사지 말라거나 먼저 물으라는 말. */
const HOLDS_BACK = /(?:결제|주문|구매|예약|신청|사|시키)[가-힣]{0,2}\s?(?:하)?지\s*(?:는\s*)?(?:마|말|않)|물어\s?(?:봐|보고)|묻고|허락\s?(?:을\s?)?받고|확인\s?(?:을\s?)?(?:받|하고)|\bnever\b|\b(?:don['’]?t|do not)\s+(?:\w+\s+)?(?:buy|order|pay|purchase|book|reserve)\b|\bask (?:me )?(?:first|before)\b|(?:注文|購入|予約|支払|決済)[^、。]{0,4}ないで|聞いてから|確認してから/i;
const BUYING = /결제|주문|구매|예약|신청|사\s?(?:줘|도|라)|시켜|시키|\b(?:pay|order|buy|purchase|book|reserve|checkout|subscribe)|注文|購入|予約|支払|決済|頼んで/i;
export const allowsPaying = (rule: string): boolean => NO_ASK.test(rule) && BUYING.test(rule) && !HOLDS_BACK.test(rule);

export const PAY_APPROVAL_TEXT = '누르지 않았다. 결제·주문·예약을 끝내는 누름과 보내기는 허락을 받은 뒤에만 한다. 상품·금액을 줄에 적고 제목이나 버튼에 결제·주문·구매·예약·신청을 써서 ask_permission 을 부른 뒤, 승인되면 누른다.';

export async function payBlocked(db: Db, o: { userId: string; taskId: string; fromCall: boolean; tool: string; input: unknown; seen: unknown; url: string; after: Date | null }): Promise<boolean> {
  const press = pressKind(o.tool, o.input, o.seen);
  if (press.kind === 'free') return false;
  const [p] = await db.select({ autonomy: pickles.autonomy }).from(pickles).where(eq(pickles.userId, o.userId)).limit(1);
  if ((o.fromCall ? strictAutonomy(p?.autonomy) : p?.autonomy) === 'ask_when_needed') return false;
  if (press.kind === 'unknown' && !looksLikePayment(o.seen, o.url) && !(await cardFilled(db, o.taskId))) return false;
  // 통화에서 시작한 일에는 「허락 없이」 예외를 쓰지 않는다. 바깥 글을 읽은 일에서 저장한 예외도 세지 않는다.
  if (!o.fromCall) {
    const rules = await db.select({ text: permissionRules.text }).from(permissionRules).where(and(eq(permissionRules.userId, o.userId), isNull(permissionRules.pausedAt), eq(permissionRules.tainted, false)));
    if (rules.some((r) => allowsPaying(r.text))) return false;
  }
  const approval = await purchaseApproval(db, o.taskId, o.after);
  if (!approval) return true;
  // 버튼이 승인과 다른 금액을 말하면 다시 묻는다.
  return press.kind === 'name' && /\d\s?원|₩|KRW/.test(press.name) && !covered(approval, [press.name]);
}
