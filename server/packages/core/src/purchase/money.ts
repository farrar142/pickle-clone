import { saidDigits } from '@pickle/protocol';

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
  [/^(?:NT\$|TWD|元|塊)$/i, 'TWD'],
];
const MONEY = /(US\$|NT\$|[$₩¥￥€£]|\b(?:USD|KRW|JPY|EUR|GBP|CNY|TWD))\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?(원|달러|円|엔|유로|위안|元|塊|(?:USD|KRW|JPY|EUR|GBP|CNY|TWD)\b)/gi;
/** 튀르키예 리라. 천 단위를 `.` 로, 소수를 `,` 로 적는다. */
const LIRA = /(?:₺\s?(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?)|(?<![\d.,])(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?)\s?(?:TL(?!\p{L})|₺|lira(?!\p{L})))/giu;

export const moneyIn = (text: string): Money[] => {
  const lira: Money[] = [];
  const rest = saidDigits(text).replace(LIRA, (_, before?: string, after?: string) => {
    lira.push({ currency: 'TRY', value: Number((before ?? after)!.replaceAll('.', '').replace(',', '.')) });
    return ' ';
  });
  return [
    ...lira,
    ...[...rest.matchAll(MONEY)].map((m) => {
      const unit = (m[1] ?? m[4])!;
      return { currency: CURRENCY.find(([re]) => re.test(unit))![1], value: Number((m[2] ?? m[3])!.replaceAll(',', '')) };
    }),
  ];
};

/** 통화가 빈 금액(단위 없이 적은 합계)은 어느 통화와도 맞춰 본다. */
export const sameCurrency = (a: Money, b: Money): boolean => !a.currency || !b.currency || a.currency === b.currency;

export const sameMoney = (a: Money, b: Money): boolean => sameCurrency(a, b) && a.value === b.value;

/** 결제할 금액을 적은 줄. */
const TOTAL_LINE = /결제|합계|총|지불|송금|이체|충전|total|amount due|支払|合計|付款|總計|合计|應付|總金額|toplam|ödenecek/i;
const NOT_PAID = /정가|원가|할인|적립|잔액|list price|discount|regular|balance|定価|割引|原價|折扣|優惠|餘額|[iİ]ndirim|bakiye|liste fiyat/i;

/** 허락 카드의 줄에서 결제할 금액. 결제·합계 줄이 없으면 적힌 금액 모두. */
export function payable(lines: string[]): Money[] {
  const money = lines.filter((l) => !NOT_PAID.test(l) && amountsIn(l).length > 0);
  const totals = money.filter((l) => TOTAL_LINE.test(l));
  return (totals.length > 0 ? totals : money).flatMap(amountsIn);
}

/** 화면 글의 결제 금액 줄. */
const PAY_LINE = /(?:총\s*결제(?:\s*(?:예정\s*)?금액)?|결제(?:\s*(?:할|예정|하실))?\s*금액|최종\s*결제(?:\s*금액)?|(?:보낼|송금|이체|충전)\s*금액|order total|total due|お支払い?(?:金額|合計)|(?:應付|付款|訂單)(?:總)?(?:金額|總額)|(?:toplam|ödenecek) tutar)\s*[:：]?\s*\S{0,4}\s?\d[\d,.]*(?:\s?(?:원|円|달러|元|塊|TL|₺|[A-Z]{3}))?/gi;
const SUM_LINE = /(?:합계|\btotal|合計|總計|\btoplam)\s*[:：]?\s*\S{0,4}\s?\d[\d,.]*(?:\s?(?:원|円|달러|元|塊|TL|₺|[A-Z]{3}))?/gi;
/** 금액이 아니라 개수·비율·날짜인 수. */
const NOT_AMOUNT = /^\s*(?:개|건|명|점|매|장|박|종|個|件|張|位|adet|tane|%|items?\b|pcs\b|[-/.:]\d)/i;

/** 결제·합계 줄 하나의 금액. 단위를 적지 않았으면 통화를 비운다. */
const lineAmounts = (m: RegExpMatchArray): Money[] => {
  const found = moneyIn(m[0]);
  if (found.length > 0) return found;
  const digits = /(\d[\d,]*(?:\.\d+)?)[.,]?$/.exec(m[0])?.[1];
  const after = m.input!.slice(m.index! + m[0].length, m.index! + m[0].length + 8);
  return digits && !NOT_AMOUNT.test(after) ? [{ currency: '', value: Number(digits.replaceAll(',', '')) }] : [];
};

/** 화면의 결제 금액. 결제 금액 줄이 없으면 합계 줄. */
export const pageAmounts = (source: string): Money[] => {
  const text = saidDigits(source);
  const paid = [...text.matchAll(PAY_LINE)];
  return (paid.length > 0 ? paid : [...text.matchAll(SUM_LINE)]).flatMap(lineAmounts);
};

/** 한 줄의 금액. 단위를 적은 금액이 없으면 결제·합계 줄의 수. */
export const amountsIn = (line: string): Money[] => {
  const found = moneyIn(line);
  return found.length > 0 ? found : pageAmounts(line);
};
