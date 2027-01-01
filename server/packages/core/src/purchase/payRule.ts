/** 사용자의 말로 저장한 「묻지 말고 사라」는 예외. 분명한 긍정문일 때만, 말한 가게·물건·금액 안에서만 인정한다. 애매하면 카드를 한 번 더 띄운다. */
import { foldI, saidDigits } from '@pickle/protocol';
import { moneyIn, type Money } from './money.js';

/** `scoped`: 가게·물건을 말한 규칙이라 그 안인지는 모델이 본다. */
export type RuleSays = 'no' | 'yes' | 'scoped';

/** 묻지 말라는 말. */
const NO_ASK = /(?:그냥|알아서)|(?:묻지|물어\s?보지|여쭤\s?보지)\s*(?:말고|않고)|확인\s*(?:없이|하지\s*(?:말고|않고))|허락\s*(?:없이|받지\s*(?:말고|않고))|without (?:asking|checking|confirming|confirmation)|(?:don['’]?t|do not|no need to) (?:ask|check|confirm)(?: me)?|聞かずに|聞かないで|確認(?:せずに?|なしで|しないで)|許可なしで?|(?:不用|不必|無須|無需|不需要)(?:再)?(?:先)?(?:問|詢問|確認)(?:過)?(?:我)?|(?:bana )?sormadan|sormana gerek yok|onay(?:imi)? almadan/gi;
/** 번체 중국어·튀르키예어로 묻지 말라고 했다. 이 말의 규칙은 남은 수를 모두 읽지 못한 것으로 본다. */
const NO_ASK_ZH_TR = /不用|不必|無須|無需|不需要|sormadan|sormana|almadan/i;
const BUYING = /결제|주문|구매|예약|신청|송금|이체|충전|후원|구독|납부|입금|사\s?(?:줘|도|라)|시켜|시키|\b(?:pay|order|buy|purchase|book|reserve|checkout|subscribe|transfer|send|donate|top ?up)\b|注文|購入|予約|支払|決済|送金|チャージ|寄付|頼んで|付款|付錢|下單|訂|買|結帳|轉帳|匯款|儲值|捐|(?<!\p{L})(?:öde|ödeyebilirsin|ödeme(?:yi|ler(?:i)?)|satin al(?:abilirsin)?|sipariş ver(?:ebilirsin)?|al|alabilirsin|rezervasyon yap(?:abilirsin)?|gönder(?:ebilirsin)?|yükle|abone ol|bağiş yap)(?!\p{L})/iu;
/** 묻지 말라는 말을 뺀 나머지에 있으면 인정하지 않는 부정·확인·조건의 말. */
const HOLDS_BACK = /말고|말아|말자|않|하지\s*마|지\s*마|마(?:라|세요)?(?=$|[\s,.!])|(?:^|\s)(?:안|못)(?=\s|[돼되해함])|확인|물어|묻|여쭤|허락|먼저|전에|말해|알려|보여|(?:^|\s)(?:내|제)가|만(?=\s|$|[,.])|면(?=\s|$|[,.])|경우|때|이상|이하|미만|넘|제외|빼고|근데|지만|되[,\s]|\b(?:never|not|don['’]?t|first|before|ask|confirm|check|tell|if|unless|only|over|under|above|below|but|except|when|no)\b|ないで|確認|聞い|聞き|前に|なら|場合|だけ|以上|以下|超|不要|別|勿|先|問我|超過|以內|如果|若|除了|只|但|不可|不行|不能|時|的話|才|(?<!\p{L})(?:önce|eğer|sadece|yalnizca|ama|fakat|ancak|hariç|üzeri|üstü|kadar|fazla(?:ysa)?|aşarsa|geçerse|yoksa|değil|sakin|asla|hayir|sor|onayla|haber ver|söyle|göster|(?<!her )zaman|iken|ise|bin|yüz)(?!\p{L})|(?:m[ae](?:yin)?)(?=\s*(?:$|[.,!]))|r(?:se|sa)(?!\p{L})/iu;
/** 「3만원 이하」「under $20」. */
const LIMIT = /(\d[\d,]*)\s*(만)?\s*원\s*(?:이하|까지|미만|안쪽)(?:의|는|은|만)?|(\d[\d,]*)\s*(万)?\s*円\s*(?:以下|まで)(?:の|は)?|(?:under|up to|below)\s*\$\s?(\d[\d,]*)/i;
/** 「500元以下」「不超過500元」「500 TL'ye kadar」「en fazla 500 TL」. */
const LIMIT_ZH = /(?:不超過|最多)\s*(\d[\d,]*)\s*(?:元|塊)|(\d[\d,]*)\s*(?:元|塊)\s*(?:以下|以內|之內)(?:的)?/;
const LIMIT_TR = /en fazla\s*(\d[\d.]*)\s*(?:tl|₺|lira)|(\d[\d.]*)\s*(?:tl|₺|lira)(?:['’]?(?:ye|nin|ya))?\s*(?:kadar|altindaki|altinda|alti)/i;

interface Limit {
  said: string;
  max: number;
  currency: string;
}

function limitIn(rule: string): Limit | null {
  const m = LIMIT.exec(rule);
  if (m) {
    const max = m[1] ? Number(m[1].replaceAll(',', '')) * (m[2] ? 10_000 : 1) : m[3] ? Number(m[3].replaceAll(',', '')) * (m[4] ? 10_000 : 1) : Number(m[5]!.replaceAll(',', ''));
    return { said: m[0], max, currency: m[1] ? 'KRW' : m[3] ? 'JPY' : 'USD' };
  }
  const zh = LIMIT_ZH.exec(rule);
  if (zh) return { said: zh[0], max: Number((zh[1] ?? zh[2])!.replaceAll(',', '')), currency: 'TWD' };
  const tr = LIMIT_TR.exec(rule);
  return tr ? { said: tr[0], max: Number((tr[1] ?? tr[2])!.replaceAll('.', '')), currency: 'TRY' } : null;
}

/** 가게·물건을 가리키지 않는 말. 남는 말이 있으면 그 말이 화면에 있어야 한다. */
const FILLER = /^(?:(?:결제|주문|구매|예약|신청|송금|이체|충전|후원|구독|납부|입금|시켜|시키|사)(?:해|해줘|해라|해도|하고|할|하기|줘|도|라|서)?(?:은|는|을|를)?|해|해줘|해라|해도|해요|해주세요|줘|주세요|돼|되|돼요|된다|좋아|괜찮아|바로|그냥|알아서|나|내|한테|따로|다|항상|매번|앞으로|이제|것|건|거|just|please|the|a|an|my|me|from|at|on|for|and|it|is|fine|ok|okay|you|can|always|go|ahead|with|without|asking|order|orders|pay|buy|purchase|book|reserve|checkout|subscribe|transfer|send|donate|注文|購入|予約|支払い?|決済|して|してください|していい|ください|いい|よ|ね)$/i;
const PARTICLE = /(?:에서는|에서|에게|으로|은|는|이|가|을|를|의|도|에|로)$/;

/** 띄어 쓰지 않는 중국어와 튀르키예어에서 가게·물건이 아닌 말. */
const FILLER_ZH = /以後|之後|今後|直接|幫我|就好|就行|就可以|可以|付款|付錢|下單|訂購|購買|結帳|付|訂|買|就|都|請|我|吧|喔|了|也|的|，/g;
const FILLER_TR = /(?<!\p{L})(?:öde|ödeyebilirsin|ödemeyi|ödemeleri|satin|al|alabilirsin|sipariş|ver|verebilirsin|yap|yapabilirsin|rezervasyon|gönder|bundan|sonra|artik|direkt|bana|sen|için|her|zaman|lütfen)(?!\p{L})/giu;

const subjects = (rest: string): string[] =>
  rest
    .replace(FILLER_ZH, ' ')
    .replace(FILLER_TR, ' ')
    .split(/[\s,.!?、。]+|(?<=[぀-ヿ一-鿿])(?:は|を|で|の)/)
    .map((w) => w.trim())
    .filter((w) => w && !FILLER.test(w))
    .map((w) => (w.length > 2 ? w.replace(PARTICLE, '') : w))
    .filter((w) => w && !FILLER.test(w));

export function allowsPaying(rule: string, amounts?: Money[]): RuleSays {
  const said = foldI(saidDigits(rule));
  if (!BUYING.test(said)) return 'no';
  const limit = limitIn(said);
  const stripped = limit ? said.replace(limit.said, ' ') : said;
  const rest = stripped.replace(NO_ASK, ' ');
  if (rest === stripped || HOLDS_BACK.test(rest)) return 'no';
  // 읽어 내지 못한 금액 말이 남으면 범위를 모른다.
  if (/\d/.test(rest) && moneyIn(rest).length > 0) return 'no';
  if (NO_ASK_ZH_TR.test(said) && /[\d百千萬]/.test(rest)) return 'no';
  if (limit && amounts && (amounts.length === 0 || amounts.some((a) => a.currency !== limit.currency || a.value > limit.max))) return 'no';
  return subjects(rest).length > 0 ? 'scoped' : 'yes';
}
