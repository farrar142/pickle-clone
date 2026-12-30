/** 사용자의 말로 저장한 「묻지 말고 사라」는 예외. 분명한 긍정문일 때만, 말한 가게·물건·금액 안에서만 인정한다. 애매하면 카드를 한 번 더 띄운다. */
import { moneyIn, type Money } from './money.js';

/** 묻지 말라는 말. */
const NO_ASK = /(?:그냥|알아서)|(?:묻지|물어\s?보지|여쭤\s?보지)\s*(?:말고|않고)|확인\s*(?:없이|하지\s*(?:말고|않고))|허락\s*(?:없이|받지\s*(?:말고|않고))|without (?:asking|checking|confirming|confirmation)|(?:don['’]?t|do not|no need to) (?:ask|check|confirm)(?: me)?|聞かずに|聞かないで|確認(?:せずに?|なしで|しないで)|許可なしで?/gi;
const BUYING = /결제|주문|구매|예약|신청|송금|이체|충전|후원|구독|납부|입금|사\s?(?:줘|도|라)|시켜|시키|\b(?:pay|order|buy|purchase|book|reserve|checkout|subscribe|transfer|send|donate|top ?up)\b|注文|購入|予約|支払|決済|送金|チャージ|寄付|頼んで/i;
/** 묻지 말라는 말을 뺀 나머지에 있으면 인정하지 않는 부정·확인·조건의 말. */
const HOLDS_BACK = /말고|말아|말자|않|하지\s*마|지\s*마|마(?:라|세요)?(?=$|[\s,.!])|(?:^|\s)(?:안|못)(?=\s|[돼되해함])|확인|물어|묻|여쭤|허락|먼저|전에|말해|알려|보여|(?:^|\s)(?:내|제)가|만(?=\s|$|[,.])|면(?=\s|$|[,.])|경우|때|이상|이하|미만|넘|제외|빼고|근데|지만|되[,\s]|\b(?:never|not|don['’]?t|first|before|ask|confirm|check|tell|if|unless|only|over|under|above|below|but|except|when|no)\b|ないで|確認|聞い|聞き|前に|なら|場合|だけ|以上|以下|超/i;
/** 「3만원 이하」「under $20」. */
const LIMIT = /(\d[\d,]*)\s*(만)?\s*원\s*(?:이하|까지|미만|안쪽)(?:의|는|은|만)?|(\d[\d,]*)\s*(万)?\s*円\s*(?:以下|まで)(?:の|は)?|(?:under|up to|below)\s*\$\s?(\d[\d,]*)/i;

/** 가게·물건을 가리키지 않는 말. 남는 말이 있으면 그 말이 화면에 있어야 한다. */
const FILLER = /^(?:(?:결제|주문|구매|예약|신청|송금|이체|충전|후원|구독|납부|입금|시켜|시키|사)(?:해|해줘|해라|해도|하고|할|하기|줘|도|라|서)?(?:은|는|을|를)?|해|해줘|해라|해도|해요|해주세요|줘|주세요|돼|되|돼요|된다|좋아|괜찮아|바로|그냥|알아서|나|내|한테|따로|다|항상|매번|앞으로|이제|것|건|거|just|please|the|a|an|my|me|from|at|on|for|and|it|is|fine|ok|okay|you|can|always|go|ahead|with|without|asking|order|orders|pay|buy|purchase|book|reserve|checkout|subscribe|transfer|send|donate|注文|購入|予約|支払い?|決済|して|してください|していい|ください|いい|よ|ね)$/i;
const PARTICLE = /(?:에서는|에서|에게|으로|은|는|이|가|을|를|의|도|에|로)$/;

const subjects = (rest: string): string[] =>
  rest
    .split(/[\s,.!?、。]+|(?<=[぀-ヿ一-鿿])(?:は|を|で|の)/)
    .map((w) => w.trim())
    .filter((w) => w && !FILLER.test(w))
    .map((w) => (w.length > 2 ? w.replace(PARTICLE, '') : w))
    .filter((w) => w && !FILLER.test(w));

/** 지금 누르는 곳: 화면의 글(주소·제목 포함)과 결제할 금액. */
export interface PayScope {
  text: string;
  amounts: Money[];
}

export function allowsPaying(rule: string, scope?: PayScope): boolean {
  if (!BUYING.test(rule)) return false;
  const limit = LIMIT.exec(rule);
  const rest = (limit ? rule.replace(limit[0], ' ') : rule).replace(NO_ASK, ' ');
  if (rest === (limit ? rule.replace(limit[0], ' ') : rule) || HOLDS_BACK.test(rest)) return false;
  // 읽어 내지 못한 금액 말이 남으면 범위를 모른다.
  if (/\d/.test(rest) && moneyIn(rest).length > 0) return false;
  if (!scope) return true;
  if (limit) {
    const max = limit[1] ? Number(limit[1].replaceAll(',', '')) * (limit[2] ? 10_000 : 1) : limit[3] ? Number(limit[3].replaceAll(',', '')) * (limit[4] ? 10_000 : 1) : Number(limit[5]!.replaceAll(',', ''));
    const currency = limit[1] ? 'KRW' : limit[3] ? 'JPY' : 'USD';
    if (scope.amounts.length === 0 || scope.amounts.some((a) => a.currency !== currency || a.value > max)) return false;
  }
  const page = scope.text.toLowerCase();
  return subjects(rest).every((w) => page.includes(w.toLowerCase()));
}
