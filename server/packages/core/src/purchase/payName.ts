/** 버튼 이름으로 결제를 끝내는 누름을 가린다. */

/** 결제·주문을 끝내는 이름. */
const FINAL = /결제|주문|구매|예약|신청|송금|이체|충전|후원|사기$|\b(?:pay|buy|purchase|order|book|reserve|subscribe|place|donate)\b|\bsend money\b|\bconfirm (?:booking|order|payment|purchase|reservation)\b|支払|決済|注文|購入|予約|申し?込|確定/i;
/** 보거나 고치거나 담거나 다음 화면으로 가기만 하는 이름. */
const NOT_FINAL: readonly RegExp[] = [
  /(?:내역|조회|목록|현황|상세|관리|안내|정책|변경|취소|해지|환불|수정)(?:\s*(?:하기|보기))?$/,
  /결제\s*(?:수단|방법|정보)(?:\s*(?:관리|등록|추가|변경|선택))?$/,
  /담기$|(?:장바구니|카트)(?:\s*(?:보기|가기|이동))?$/,
  /(?:화면|페이지|단계)\s*(?:으)?로(?:\s*(?:가기|이동|넘어가기))?$|(?:하러|으로|로)\s*(?:가기|이동|넘어가기)$|^(?:내|나의)\s*(?:주문|예약|구매|신청)/,
  /\b(?:history|orders|bookings|reservations|purchases|status|details|track|manage|cancel|refund|change|modify|methods?|view)\b|\badd\b.*\b(?:cart|basket|bag)\b|\b(?:go|proceed|continue)\s+to\b|\bmy (?:order|booking|reservation|purchase)\b/i,
  /履歴|一覧|詳細|管理|キャンセル|取り?消|変更|方法|カート|確認(?:する|へ)?$|(?:へ|に)(?:進む|移動)|手続きへ/,
];
/** 접근성 트리 한 줄의 이름. 없으면 빈 글. */
export const nameOf = (line: string): string => (/^-?\s*[\w-]+\s+"((?:[^"\\]|\\.)*)"/.exec(line)?.[1] ?? /\]:\s*(.+)$/.exec(line)?.[1] ?? '').trim();

/** 내는 동사로 시작하면 뒤에 덧붙인 말(cancel anytime, view tickets)이 있어도 내는 버튼이다. */
const PAYS_FIRST = /^(?:pay|buy|place)\b(?!.*\b(?:methods?|history)\b)/i;

export const endsPayment = (name: string): boolean => PAYS_FIRST.test(name) || (FINAL.test(name) && !NOT_FINAL.some((p) => p.test(name)));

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
