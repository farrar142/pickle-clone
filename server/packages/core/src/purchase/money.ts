/** 글에 적힌 금액과 통화. */
export interface Money {
  currency: string;
  value: number;
}

const CURRENCY: Array<[RegExp, string]> = [
  [/^(?:₩|원|KRW)$/i, 'KRW'],
  [/^(?:US\$|\$|USD|달러)$/i, 'USD'],
  [/^(?:¥|￥|円|엔|JPY)$/i, 'JPY'],
  [/^(?:€|EUR|유로)$/i, 'EUR'],
  [/^(?:£|GBP)$/i, 'GBP'],
  [/^(?:CNY|위안)$/i, 'CNY'],
];
const MONEY = /(US\$|[$₩¥￥€£]|\b(?:USD|KRW|JPY|EUR|GBP|CNY))\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?(원|달러|円|엔|유로|위안|(?:USD|KRW|JPY|EUR|GBP|CNY)\b)/gi;

export const moneyIn = (text: string): Money[] =>
  [...text.matchAll(MONEY)].map((m) => {
    const unit = (m[1] ?? m[4])!;
    return { currency: CURRENCY.find(([re]) => re.test(unit))![1], value: Number((m[2] ?? m[3])!.replaceAll(',', '')) };
  });

export const sameMoney = (a: Money, b: Money): boolean => a.currency === b.currency && a.value === b.value;

/** 결제할 금액을 적은 줄. */
const TOTAL_LINE = /결제|합계|총|지불|송금|이체|충전|total|amount due|支払|合計/i;
const NOT_PAID = /정가|원가|할인|적립|잔액|list price|discount|regular|balance|定価|割引/i;

/** 허락 카드의 줄에서 결제할 금액. 결제·합계 줄이 없으면 적힌 금액 모두. */
export function payable(lines: string[]): Money[] {
  const money = lines.filter((l) => !NOT_PAID.test(l) && moneyIn(l).length > 0);
  const totals = money.filter((l) => TOTAL_LINE.test(l));
  return (totals.length > 0 ? totals : money).flatMap(moneyIn);
}

/** 화면 글의 결제 금액 줄. */
const PAY_LINE = /(?:총\s*결제(?:\s*(?:예정\s*)?금액)?|결제(?:\s*(?:할|예정|하실))?\s*금액|최종\s*결제(?:\s*금액)?|(?:보낼|송금|이체|충전)\s*금액|order total|total due|お支払い?(?:金額|合計))\s*[:：]?\s*\S{0,4}\s?\d[\d,.]*(?:\s?(?:원|円|달러|[A-Z]{3}))?/gi;
const SUM_LINE = /(?:합계|\btotal|合計)\s*[:：]?\s*\S{0,4}\s?\d[\d,.]*(?:\s?(?:원|円|달러|[A-Z]{3}))?/gi;
/** 화면의 결제 금액. 결제 금액 줄이 없으면 합계 줄. */
export const pageAmounts = (text: string): Money[] => {
  const paid = text.match(PAY_LINE) ?? [];
  return (paid.length > 0 ? paid : (text.match(SUM_LINE) ?? [])).flatMap(moneyIn);
};
