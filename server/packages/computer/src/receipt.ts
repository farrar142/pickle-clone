/** 주문·예약·신청을 끝낸 화면이 알려 주는 번호. 「주문 번호 P-1A2B」 꼴(숫자가 하나는 있어야 한다). */
const RECEIPT_RE = /(주문|예약|신청|접수)\s*번호\s*(?:[:：]\s*)?#?\s*(?=[A-Za-z-]*\d)([A-Za-z0-9][A-Za-z0-9-]{3,29})/g;

export function receiptsIn(pageText: string): string[] {
  return [...new Set([...pageText.matchAll(RECEIPT_RE)].map((m) => `${m[1]} 번호 ${m[2]}`))];
}
