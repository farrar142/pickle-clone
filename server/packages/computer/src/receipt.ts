/** 완료 화면의 주문·예약·신청 번호(#268). 「주문 번호 P-1234」 꼴로 돌려준다. */
const RECEIPT = /(주문|예약|신청|접수)\s*번호\s*(?:는|은)?\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9-]{3,30})/g;
const DONE = /완료|접수(?:했|되었|됐)|되었습니다|됐습니다|됐어요|감사합니다/;

/** 끝났다고 말하는 화면에 번호가 하나뿐일 때만 — 번호가 여럿인 주문 내역에서는 어느 것이 이번 것인지 모른다. */
export function receiptOf(pageText: string): string | null {
  if (!DONE.test(pageText)) return null;
  const found = new Map([...pageText.matchAll(RECEIPT)].filter((m) => /\d/.test(m[2]!)).map((m) => [m[2]!, m[1]!]));
  if (found.size !== 1) return null;
  const [[no, kind]] = [...found] as [[string, string]];
  return `${kind} 번호 ${no}`;
}

export const receiptLabel = (receipt: string): string => `${receipt} 화면을 확인했어요`;

/** 단계 줄에 남긴 번호들(작업 기록에서 다시 읽는다). */
export function receiptsInLabels(labels: readonly string[]): string[] {
  return [...new Set(labels.flatMap((l) => /^((?:주문|예약|신청|접수) 번호 [A-Za-z0-9-]+) 화면을 확인했어요$/.exec(l)?.[1] ?? []))];
}
