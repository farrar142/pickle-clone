// 허락 카드의 글(#609). 서버가 아는 사실만 적는다: 답은 주문 완료가 아니다.

/**
 * 돈이 나가는 말과 그 일의 이름. 버튼을 누를 때의 판정과 허락 카드가 결제 승인인지의 판정이 이 표를 같이 쓴다.
 * 모델은 사용자의 말로 카드를 쓰므로 다섯 언어를 본다.
 */
export const MONEY_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/결제|\b(?:pay|payment|checkout)\b|\bcheck[ -]out\b(?=\s*(?:$|now\b|(?:(?:your|the|my)\s+)?(?:shopping\s+)?(?:cart|basket|order)\b))|支払|決済|課金|確定/i, '결제'],
  [/주문|\border\b|注文/i, '주문'],
  [/구매|구입|사기$|\b(?:purchase|buy)\b|購入/i, '구매'],
  [/예약|예매|발권|\b(?:book|booking|reserve|reservation)\b|予約/i, '예약'],
  [/신청|\bapply\b|申し?込/i, '신청'],
  [/구독|\b(?:subscribe|subscription)\b|定期購読/i, '구독'],
  [/(?:멤버[십쉽]|유료|프리미엄|정기)[^,.]{0,8}가입|有料(?:会員)?登録/i, '가입'],
  [/송금|돈\s?보내|\bsend\s+(?:money\b|(?=[$₩€£¥]|\d))|\bwire\b|送金/i, '송금'],
  [/이체|\btransfer\b|振り?込/i, '이체'],
  [/충전(?!기|\s*(?:케이블|단자|선))|\btop[ -]?up\b|\badd funds\b|チャージ/i, '충전'],
  [/후원|기부|\bdonat(?:e|ion)\b|寄付/i, '후원'],
  [/납부|(?:금|료|비|값)\s?내기|納付/i, '납부'],
  [/입금|\bdeposit\b|入金/i, '입금'],
  [/付款|支付|結帳|(?<!\p{L})(?:ödeme|öde(?!v))/iu, '결제'],
  [/下單|訂購|(?<!\p{L})sipariş/iu, '주문'],
  [/購買|(?<!\p{L})satın\s+al/iu, '구매'],
  [/預約|訂位|訂房|訂票|(?<!\p{L})(?:rezervasyon|ayırt)/iu, '예약'],
  [/申請|(?<!\p{L})başvur/iu, '신청'],
  [/訂閱|(?<!\p{L})abone/iu, '구독'],
  [/匯款|(?<!\p{L})(?:para\s+gönder|havale)/iu, '송금'],
  [/轉帳|(?<!\p{L})(?:EFT(?!\p{L})|para\s+aktar)/iu, '이체'],
  [/儲值|(?<!\p{L})bakiye\s+yükle/iu, '충전'],
  [/捐款|(?<!\p{L})bağış/iu, '후원'],
  [/繳費|繳款/, '납부'],
  [/存款|(?<!\p{L})para\s+yatır/iu, '입금'],
];
/** 장바구니에 담기만 하는 말. 담고 나서 사거나(「담아 주문」·add … and pay·入れて注文) 담긴 것을 사는 글은 아니다. */
const ADDS_TO_CART = [
  /(?:담기(?!\s*(?:후|하고|및))|담아\s*(?:두|놓|줘|줄|드)|(?:장바구니|카트)(?:에|로)?\s*(?:넣기|추가(?!한|했|된)|넣어\s*(?:두|놓|줘|줄|드)))/,
  /\b(?:add|put|save)\b(?:(?!\b(?:and|then)\b)[^.\n]){0,60}?\b(?:to|in|into)\s+(?:(?:the|your|my|a)\s+)?(?:shopping\s+)?(?:cart|basket)\b(?!\s*(?:and\b|then\b|&|,))/i,
  /カート(?:に|へ)?(?:追加(?!し|さ|済)|入れる|入れて(?:おく|おき|ください)|追加して(?:おく|ください))/,
];
/** 내 PC 일의 끝난 상태 말. 작업 카드·답·푸시·명령 기록이 함께 쓴다. */
export const PC_NOT_DONE_TEXT = '하지 않았어요';
export const PC_STOPPED_TEXT = '멈췄어요';

/** 이미 낸 것을 되돌리는 카드: 「주문하지 않았어요」라고 적으면 거짓이 된다. */
const UNDOES = /취소|환불|해지|변경|\b(?:cancel|refund|change|modify|unsubscribe)\b|キャンセル|取り?消|返金|解約|変更|退款|取消|退訂|變更|(?<!\p{L})(?:iptal|iade|değiştir)/iu;
const DECLINE_LABEL = /지 (않기|말기)$/;
const FOREIGN_DECLINE = /^(?:don[’']?t|do not|no\b|not now)|しない$|やめる$|^(?:不要|先不|不用|vazgeç|hayır)|(?:yapma|etme|ödeme\s+yapma)$/i;
/** 처음 나오는 낱말의 일 이름. */
const payWord = (text: string): string | null =>
  ADDS_TO_CART.some((p) => p.test(text)) ? null : (MONEY_WORDS.flatMap(([words, name]) => { const at = words.exec(text)?.index; return at === undefined ? [] : [{ at, name }]; }).sort((a, b) => a.at - b.at)[0]?.name ?? null);

export const paysFor = (texts: string[]): boolean => texts.some((t) => payWord(t) !== null);

/** 결제를 가리키는지 볼 글: 제목과 하지 않는 쪽이 아닌 선택지. */
export const payLabels = (input: { title: string; options: Array<{ label: string; declines?: boolean }> }): string[] => [input.title, ...input.options.filter((o) => !o.declines && !DECLINE_LABEL.test(o.label) && !FOREIGN_DECLINE.test(o.label)).map((o) => o.label)];

type Option = { id: string; label: string; declines?: boolean };

/** 새로 내는 카드면 그 일의 이름(「주문」·「예약」…), 아니면 null. */
function payVerb(card: { title: string; options: Option[] }): string | null {
  if (UNDOES.test(card.title)) return null;
  const found = payLabels(card).find((t) => paysFor([t]) && !UNDOES.test(t));
  return found ? payWord(found) : null;
}

const myAnswerOf = (words: string) => `내 답: ${words}`;

/** 물건을 적은 줄의 이름. */
const ITEM_LABEL = /상품|물건|품목|메뉴/;
const ITEM_MAX = 30;

/**
 * 버튼 답의 내 말풍선 글. 대기 카드가 여럿이면 버튼 글만으로는 어느 것에 대한 답인지 읽히지 않아,
 * 요청의 물건 줄(없고 새로 내는 카드면 제목)을 붙인다.
 */
export function answerBubbleText(card: { title: string; rows: Array<{ label: string; value: string }>; options: Option[] }, label: string): string {
  const item = card.rows.find((r) => ITEM_LABEL.test(r.label))?.value ?? (payVerb(card) ? card.title : null);
  if (!item) return label;
  const chars = [...item];
  return `${label} · ${chars.length > ITEM_MAX ? `${chars.slice(0, ITEM_MAX).join('')}…` : item}`;
}

/** 금액 줄의 값과 이름. */
const MONEY = /₩\s?\d|\d\s?(?:원|KRW)/;
const MONEY_LABEL = /금액|합계|총|결제|요금|가격/;

/** 열린 카드의 상태에 얹는 값: 금액 줄은 뒤로 보내 표시하고, 선택지마다 눌렀을 때의 글을 싣는다. */
export function openCardView(card: { title: string; rows: Array<{ label: string; value: string }>; options: Option[] }): {
  rows: Array<{ label: string; value: string; kind?: 'amount' }>;
  options: Array<{ id: string; label: string; myAnswer: string; unconfirmedText?: string }>;
} {
  const money = card.rows.filter((r) => MONEY_LABEL.test(r.label) && MONEY.test(r.value));
  const amount = money.findLast((r) => /합계|총|결제/.test(r.label)) ?? money.at(-1);
  const rows = amount ? [...card.rows.filter((r) => r !== amount), { ...amount, kind: 'amount' as const }] : card.rows;
  const verb = payVerb(card);
  const where = verb && ['주문', '구매', '결제'].includes(verb) ? '가게의 ' : '';
  const unconfirmed = verb && `${verb}됐는지 아직 몰라요. 다시 ${verb}하지 말고 ${where}${verb} 내역을 확인해 주세요.`;
  const options = card.options.map((o) => ({ id: o.id, label: o.label, myAnswer: myAnswerOf(o.label), ...(unconfirmed && !o.declines && !DECLINE_LABEL.test(o.label) && !FOREIGN_DECLINE.test(o.label) ? { unconfirmedText: unconfirmed } : {}) }));
  return { rows, options };
}

export interface AnswerView {
  /** 끝난 카드의 첫 줄. */
  resultText: string;
  /** `answered` 는 하겠다고 답한 것이지 한 것이 아니다. */
  result: 'answered' | 'no';
  /** 첫 줄에 담지 못한 답. */
  resultNote: string | null;
  /** 「내 답: …」. 서버가 닫았으면 null. */
  myAnswer: string | null;
}

export function answerView(a: {
  title: string;
  options: Option[];
  optionId: string | null;
  answerText: string;
  answeredBy: 'button' | 'chat';
  superseded?: boolean;
  declined?: boolean;
  /** `answerText` 가 사용자의 말이 아니라 서버가 닫으며 적은 글이다. */
  system?: boolean;
}): AnswerView {
  const verb = payVerb(a);
  if (a.system) return { resultText: verb ? `${verb}하지 않았어요` : a.answerText, result: 'no', resultNote: verb ? a.answerText : null, myAnswer: null };

  const option = a.options.find((o) => o.id === a.optionId);
  const chat = a.answeredBy === 'chat';
  const mine = myAnswerOf(chat ? a.answerText : (option?.label ?? a.answerText));
  const refused = !!(a.superseded || a.declined || option?.declines);
  if (!refused) {
    const resultText = option?.label.endsWith('기') ? `${option.label}로 답했어요` : mine;
    return { resultText, result: 'answered', resultNote: chat && resultText !== mine ? mine : null, myAnswer: mine };
  }
  const stated = !a.superseded && option && DECLINE_LABEL.test(option.label) ? option.label.replace(DECLINE_LABEL, '지 않았어요') : null;
  const resultText = stated ?? (verb ? `${a.superseded ? '이대로는 ' : ''}${verb}하지 않았어요` : mine);
  return { resultText, result: 'no', resultNote: resultText !== mine && (chat || !stated) ? mine : null, myAnswer: mine };
}
