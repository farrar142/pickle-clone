/** 버튼 이름으로 결제를 끝낼 수 있는 누름을 가린다. */
import { MONEY_WORDS } from '@pickle/protocol';
import { moneyIn } from './money.js';

export const hasMoneyWord = (text: string): boolean => MONEY_WORDS.some(([words]) => words.test(text));

/** 버튼 이름에 덧붙인 조건 안내. 이름의 뜻을 바꾸지 않는다. */
const ASIDE = /\([^)]*\)|（[^）]*）|free\s+cancell?ation|cancel(?:lation)?\s+(?:any\s?time|(?:for\s+)?free)|free\s+to\s+cancel|change\s+any\s?time|(?:무료|언제든(?:지)?)\s*(?:취소|해지|변경)(?:\s*가능)?|(?:취소|해지|변경)\s*(?:가능|무료)|いつでも(?:キャンセル|解約|変更)(?:可能?|OK)?|(?:キャンセル|変更|解約)(?:無料|可能?)/gi;
const headOf = (name: string): string => name.replace(ASIDE, ' ').replace(/\s+/g, ' ').replace(/^[\s,·|/–—-]+|[\s,·|/–—\-!.>›→]+$/g, '').trim();

/** 내는 동사로 시작하면 뒤에 덧붙인 말(view tickets)이 있어도 내는 버튼이다. */
const PAYS_FIRST = /^(?:pay|buy|place)\b(?!.*\b(?:methods?|history)\b)/i;
/** 끝내는 누름일 수도, 보기만 하는 것일 수도 있다. */
const UNSURE = /(?:결제|송금|이체|입금|충전)\s*확인(?:하기)?$|(?:支払い?|決済)(?:の)?確認(?:する)?$|^(?:join|upgrade)\b|업그레이드(?:하기)?$/i;
/** 보거나 고치거나 담거나 고르거나 다음 화면으로 가기만 하는 이름. */
const NOT_FINAL: readonly RegExp[] = [
  /(?:내역|조회|목록|현황|상세|관리|안내|정책|변경|취소|해지|환불|수정|후기|리뷰|상태|검색|정렬|문의(?:\s*신청)?|(?:예약|주문|구매|신청)\s*확인|날짜(?:\s*(?:선택|고르기))?|시간(?:\s*(?:선택|고르기))?|가능\s*(?:시간|날짜|일)(?:\s*(?:선택|확인))?)(?:\s*(?:하기|보기))?(?:\s*\d[\d,]*(?:개|건)?)?$/,
  /결제\s*(?:수단|방법|정보)(?:\s*(?:관리|등록|추가|변경|선택))?$/,
  /담기$|(?:장바구니|카트)(?:\s*(?:보기|가기|이동))?$/,
  /(?:화면|페이지|단계)\s*(?:으)?로(?:\s*(?:가기|이동|넘어가기))?$|(?:하러|으로|로)\s*(?:가기|이동|넘어가기)$|^(?:내|나의)\s*(?:주문|예약|구매|신청)/,
  /\b(?:summary|history|orders|bookings|reservations|purchases|status|details|track(?:ing)?|manage|cancel(?:lation)?|refund|change|modify|methods?|view|reviews?|search|help|support|sort|club|calendar|dates?|availability|inquiry|policy)\b|\badd\b.*\b(?:cart|basket|bag)\b|\b(?:go|proceed|continue)\s+to\b|\bmy (?:order|booking|reservation|purchase)\b/i,
  /履歴|一覧|詳細|管理|キャンセル|取り?消|変更|方法|カート|レビュー|問い合わせ|状況|並び|日時|日付|確認(?:する|へ)?$|(?:へ|に)(?:進む|移動)|手続きへ/,
];

export type NameKind = 'pay' | 'unsure' | 'other';

export function nameKind(name: string): NameKind {
  const head = headOf(name);
  if (PAYS_FIRST.test(head)) return 'pay';
  if (UNSURE.test(head)) return 'unsure';
  if (NOT_FINAL.some((p) => p.test(head))) return 'other';
  if (hasMoneyWord(head)) return 'pay';
  return moneyIn(head).length > 0 ? 'unsure' : 'other';
}

export const endsPayment = (name: string): boolean => nameKind(name) === 'pay';

/** 결제 흐름의 마지막 누름. 「주문하기」「예약하기」처럼 다음 결제 화면이 있을 수 있는 이름은 아니다. */
const LAST = /결제(?!\s*하러)|송금|이체|충전|후원|기부|납부|입금|구독|(?:주문|예약|구매)\s*(?:확정|완료)|支払|決済|送金|振込|確定|\b(?:pay|purchase|transfer|donate|send|subscribe)\b|\bbuy now\b|\bplace (?:your |the |my )?order\b|\b(?:confirm|complete) (?:your |the |my )?(?:order|payment|booking|purchase|reservation)\b|\btop[ -]?up\b|\badd funds\b/i;
export const paysLast = (name: string): boolean => {
  const head = headOf(name);
  return LAST.test(head) || moneyIn(head).length > 0;
};

/** 한 승인에서 같은 버튼인지 보는 값: 금액·띄어쓰기·문장부호를 뺀 이름. */
export const nameKey = (name: string): string => headOf(name).toLowerCase().replace(/(?:[$₩¥€£]\s?)?\d[\d,.]*\s?(?:원|円|krw|usd)?/g, '').replace(/[\s\p{P}\p{S}]+/gu, '') || '?';

/** 접근성 트리 한 줄의 이름. 없으면 빈 글. */
export const nameOf = (line: string): string => (/^-?\s*[\w-]+\s+"((?:[^"\\]|\\.)*)"/.exec(line)?.[1] ?? /\]:\s*(.+)$/.exec(line)?.[1] ?? '').trim();

/** `: ` 가 든 이름의 줄은 통째로 작은따옴표에 싸여 온다. */
export const unquoteLine = (line: string): string => line.replace(/^(-\s*)'(.*)'(:.*)?$/, (_, dash: string, inner: string, rest?: string) => `${dash}${inner.replaceAll("''", "'")}${rest ?? ''}`);

/** 모델이 마지막으로 본 트리에서 [ref] 가 그 요소 자리에 적힌 줄. 본문 글에 섞인 [ref=…] 는 세지 않는다. */
export function elementLine(seen: unknown, ref: string): string | null {
  if (typeof seen === 'string') {
    if (!/^[\w-]+$/.test(ref)) return null;
    const at = new RegExp(`^-\\s*[\\w-]+(?:\\s+"(?:[^"\\\\]|\\\\.)*")?(?:\\s+\\[[^\\]]*\\])*?\\s+\\[ref=${ref}\\]`);
    return seen.split('\n').map((l) => unquoteLine(l.trim())).findLast((l) => at.test(l)) ?? null;
  }
  if (!seen || typeof seen !== 'object') return null;
  for (const v of Object.values(seen).reverse()) {
    const found = elementLine(v, ref);
    if (found) return found;
  }
  return null;
}
