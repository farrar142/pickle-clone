// 실제 전화의 서버 판정(명세 14 §8): 말의 표지, 확정 허용 범위, 되읽기 문장, 누를 수 있는 번호, 결과. 순수 함수만 둔다.
import { isBookingKind, maskNumberLike, DEFAULT_TIME_ZONE, hasTimeTerm, maskCardNumbers, phoneTimeTerm, phoneWhen, termsOn, type PhoneAgreed, type PhoneCallKind, type PhoneOutcome, type PhoneResult, type PhoneTerms, wallTime } from '@pickle/protocol';

export const REAL_TIMING = {
  /** 받은 뒤 상대의 말이 이 안에 없으면 첫 문장만 말한다. */
  firstWordMs: 1500,
  /** 이보다 긴 말은 자동 안내인지 모델이 본다. 첫 문장은 이만큼 겹쳐야 멈춘다. */
  longSpeechMs: 3000,
  /** 첫 문장 뒤의 기다림: 처음부터 말이 없었을 때 / 짧은 인사를 들었을 때. */
  silentStartMs: 8000,
  afterHelloMs: 2500,
  /** 「여보세요?」 뒤의 기다림. */
  afterCheckMs: 5000,
  /** 사람의 말 없이 이만큼 지나면 끊는다. */
  idleMs: 2 * 60_000,
  /** 자동 안내를 이 안에 넘지 못하면 끊는다. */
  arsMs: 2 * 60_000,
  /** 잡은 분이 끝나기 전에 마무리하는 여유. */
  wrapUpMs: 10_000,
  /** 「네」「네네」 같은 맞장구보다 길어야 우리 말을 멈춘다. */
  bargeInMs: 1000,
  /** 되읽는 말은 상대의 말이 이보다 길면 받아쓰기를 기다리지 않고 멈춘다. */
  readBackBargeInMs: 2000,
  /** 묻거나 되읽은 뒤 이만큼 조용하면 「여보세요?」 하고 한 번 더 말한다. */
  askedMs: 8000,
  /** 묻지 않은 말 뒤의 같은 기다림. */
  quietMs: 10_000,
} as const;

export const PRESS_MAX = 20;
const PRESS_RUN_MAX = 5;
export const ARS_MENU_MAX = 3;

const MENU = /\d\s*번|[일이삼사오육칠팔구영공]\s*번을|눌러\s*(?:주|라)|버튼을\s*눌|메시지를?\s*남겨|삐\s*(?:소리|하는)|음성\s*사서함|녹음/;
const ANNOUNCE = /연결해\s*드리|상담원|안내\s*(?:방송|멘트|말씀)|고객\s*센터|소리샘|전화를\s*받을\s*수\s*(?:가\s*)?없|통화할\s*수\s*(?:가\s*)?없/;

// 통화 언어가 한국어가 아닌 전화의 같은 말(영어·일본어·번체 중국어·튀르키예어).
const MENU_OTHER = /\bpress (?:\d|one|two|three|star|pound)\b|leave (?:a|your) message|after the (?:beep|tone)|voice ?mail|[0-9０-９一二三]\s*(?:番)?を押し|(?:ピー|発信音)[^。]{0,12}(?:後|あと)|メッセージを(?:どうぞ|お残し|録音)|留守番電話|請按\s*[0-9０-９一二三]|(?:嗶|提示)聲後|請留言|語音信箱|\d\s*'?[a-zçğıöşü]{0,3} bas(?:ın|ınız)\b|sinyal sesinden sonra|mesaj bırak|telesekreter/i;
const ANNOUNCE_OTHER = /is not available|cannot take your call|call has been forwarded|please (?:hold|stay on the line) while|customer (?:service|center)|現在(?:電話に)?出ることができ|おつなぎいたします|オペレーター|無人接聽|為您轉接|客服|ulaşılamıyor|cevap veremiyor|bağlanıyorsunuz|müşteri hizmetleri/i;

/** 누르라는 말·녹음을 남기라는 말. 사람의 「바꿔 드릴게요」에는 없다. */
export const hasMenuMarker = (text: string): boolean => MENU.test(text) || MENU_OTHER.test(text);
export const hasAnnounceMarker = (text: string): boolean => hasMenuMarker(text) || ANNOUNCE.test(text) || ANNOUNCE_OTHER.test(text);

// 모델 없이 처리하는 말은 말 전체가 아래 꼴일 때뿐이다. 그 밖의 말은 모두 모델이 본다.
/** 문장 부호를 지우고 낱말 사이를 한 칸으로. */
const plain = (text: string) => text.replace(/[,.!?~…，。！？、]+/g, ' ').replace(/\s+/g, ' ').trim();
const FILLER = '(?:네|예|넵|아)';
const GREET = `(?:${FILLER}|여보세요|안녕하세요|안녕하십니까|감사합니다|말씀 ?하세요|말씀)`;
const PLACE = '(?:치과|의원|병원|약국|식당|가든|회관|횟집|갈비|국밥|분식|반점|카페|커피|베이커리|제과|미용실|헤어|살롱|네일|호텔|펜션|모텔|학원|지점)';
const NAME = `(?:[가-힣A-Za-z0-9]*${PLACE}|[가-힣A-Za-z0-9]*[^은는인닌던을를에서 ] ${PLACE})`;
const SELF = '(?:입니다|이에요|예요)';
/** 인사로 볼 말의 길이(이름을 바꾼 뒤)와 이름을 찾아볼 말의 길이. */
const HELLO_MAX = 30;
const HEARD_MAX = 200;
const HELLO = new RegExp(`^(?:${GREET} )*(?:(?:여기(?:는)? )?${NAME}${SELF}(?: ${GREET})*|${GREET})$`);
const TARGET = '(?:담당자?|사장|원장|실장|점장|직원|선생|분)(?:님)?(?:으로|에게|한테|을|를)?';
const PASS = '(?:바꿔|연결해) ?(?:드릴게요?|드릴께요|드리겠습니다|줄게요|드릴게)';
const HOLD_ON = `(?:${FILLER}|잠시만요?|잠깐만요?)`;
const TRANSFER = new RegExp(`^(?:${HOLD_ON} )*(?:${TARGET} )*${PASS}(?: ${HOLD_ON})*$`);
const HOLD = '(?:잠시만요?|잠깐만요?|(?:(?:잠시|잠깐|조금)만? )?기다려 ?(?:주세요|주시겠어요|주실래요)|확인해 ?(?:볼게요|보겠습니다|드릴게요|드리겠습니다)|확인 ?좀 ?(?:할게요|해 ?볼게요)|알아 ?(?:볼게요|보겠습니다))';
const WAIT = new RegExp(`^(?:${FILLER} )*${HOLD}(?: (?:${HOLD}|${FILLER}))*$`);
const WHO = new RegExp(`^(?:(?:${FILLER}|여보세요|근데|그런데|실례지만) )*(?:누구|어디)(?:세요|신가요|시죠|신지요?|시라고요?|라고요)$`);

const BACKCHANNEL = /^(?:(?:네|예|넵|아|음|어|응|yes|yeah|ok|okay|uh-?huh|mm-?hmm|はい|ええ|うん|對+|好+的?|是的?|嗯+|evet|tamam|peki|tabii|hı ?hı)(?: |$))+$/i;
/** 맞장구뿐인 말. */
export const isBackchannel = (text: string): boolean => BACKCHANNEL.test(plain(text).replace(/(네|예)(?=네|예)/g, '$1 '));

const AGREEING = /^(?:(?:네|예|넵|아|음|어|응|맞아요|맞습니다|맞아|좋아요|좋습니다|그래요|그렇게 해요|알겠어요|알겠습니다|돼요|됩니다|가능해요|가능합니다|yes|yeah|ok|okay|uh-?huh|mm-?hmm|sure|right|はい|ええ|うん|對+|好+的?|是的?|嗯+|evet|tamam|peki|tabii|hı ?hı)(?: |$))+$/i;
/** 듣고 있다는 짧은 대꾸(「네」「네 맞아요」). 되읽는 말을 멈추지 않는다. */
export const isAgreeing = (text: string): boolean => AGREEING.test(plain(text).replace(/(네|예)(?=네|예)/g, '$1 '));

const CLEAR_YES = /^(?:(?:네|예|넵|아|그럼요?|그때|그 시간|그 시간에|예약) )*(?:(?:가능(?:합니다|해요|하세요|하십니다|하죠)|됩니다|돼요|되세요|되십니다|해 ?드릴게요)(?: |$))(?:(?:네|예)(?: |$))*$/;
const YES_OTHER = '(?:yes|yeah|sure|ok|okay|that works|that(?: is|\'s) (?:fine|ok|okay|possible)|it(?: is|\'s) (?:fine|possible|available)|we can do that|no problem|はい|ええ|大丈夫です|できます|可能です|空いています|承知しました|可以(?:的)?|沒問題|好的|有位子|evet|tamam|olur|uygun|mümkün|tabii|peki)';
const CLEAR_YES_OTHER = new RegExp(`^${YES_OTHER}(?: ?${YES_OTHER})*$`, 'i');
/** 물은 그대로 된다는 답. 다른 말이 섞이면 아니다. */
export const isClearYes = (text: string): boolean => CLEAR_YES.test(plain(text)) || CLEAR_YES_OTHER.test(plain(text));

const VAGUE = /^(?:(?:네|예|넵|아|음|어|응|맞아|맞아요|맞습니다|그래요|그렇습니다|그럼요)(?: |$))+$/;
/** 맞장구·맞다는 말뿐이라 물은 것의 답인지 알 수 없는 말. */
export const isVague = (text: string): boolean => VAGUE.test(plain(text).replace(/(네|예)(?=네|예)/g, '$1 '));

/** 취소를 해 주겠다는 분명한 답. 안 된다는 말, 돈 이야기, 되묻는 말이 섞이면 아니다. */
export const acceptsCancel = (text: string): boolean =>
  /취소.{0,8}(해 ?(드릴|드렸|놓을|놨)|하겠|했|됐|되었|처리|완료)/.test(text) && !asksQuestion(text) && !/안 ?[돼됩될되]|못|어렵|어려|수수료|위약금|결제|예약금/.test(text);

/** 뒤의 말이 있어야 하는 말머리. 혼자 틀면 그 뒤가 빈다. */
export const isLeadIn = (sentence: string): boolean => (isCourtesy(sentence) && !asksQuestion(sentence)) || /(?:…|\.\.|[^.!?。？！"'」』)\]])$/.test(sentence);

/** 상대에게 하는 말이 아니라 상대를 두고 적은 판단: 대괄호 표지, 상대를 3인칭으로 부르는 글, 상대의 말을 옮겨 따지는 글. */
const ASIDE = /[[\]［］【】]|상대방|상대(?:가|는|이|은|께서|의|에게|한테|측)|["”」'’]\s*(?:라고|라는|고)\s*(?:했|말|하셨|하신|한)/;
export const isAside = (text: string): boolean => ASIDE.test(text);

/** 답을 기다리는 물음. */
const QUESTION = /[?？]|(?:까요|나요|가요|죠|지요|래요|주세요|시겠어요)[.!…\s]*$/;
export const asksQuestion = (text: string): boolean => QUESTION.test(text);

/** 상대의 물음에 답하지 않고 넘기는 문장. */
const DEFERS = /답(변)?(을)? ?(하|드리)기 ?(가 )?(어렵|어려|곤란)|잘 ?모르겠|모르겠(어요|습니다)/;
export const defersAnswer = (sentence: string): boolean => DEFERS.test(sentence);

/** 내용 없이 받거나 인사만 하는 문장. 물음의 답이 되지 않는다. */
const COURTESY = /^(?:(?:네|예|아|그렇군요|그러시군요|그럼|아쉽지만|알겠습니다|알겠어요|감사합니다|감사해요|고맙습니다|죄송합니다|안녕히 계세요|수고하세요|수고하셨습니다|좋은 하루 (?:보내세요|되세요))[,.!…~\s]*)+$/;
export const isCourtesy = (sentence: string): boolean => COURTESY.test(sentence);

export const isTransfer = (text: string): boolean => TRANSFER.test(plain(text));
export const asksToWait = (text: string): boolean => WAIT.test(plain(text));
export const asksWho = (text: string): boolean => WHO.test(plain(text));

/** 글자와 숫자만. 이름은 웹에서 온 값이라 정규식에 넣지 않고 이 꼴의 문자열로 비교한다. */
const lettersOnly = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
const AFTER_NAME = ['', '입니다', '이에요', '예요'];

/** [said] 에서 전화한 곳의 이름(띄어쓰기·기호는 달라도 된다)을 업종 낱말로 바꾼다. */
function replaceName(said: string, label: string): string {
  const name = lettersOnly(label);
  if (name.length < 2) return said;
  const words = said.split(' ');
  for (let from = 0; from < words.length; from++) {
    let joined = '';
    for (let to = from; to < words.length && joined.length < name.length; to++) {
      joined += lettersOnly(words[to]!);
      const rest = joined.slice(name.length);
      if (!joined.startsWith(name) || !AFTER_NAME.includes(rest)) continue;
      // 이름 뒤에 떨어져 온 기호와 「입니다」(「본죽 🍜입니다」)까지 이름으로 친다.
      let end = to + 1;
      let tail = rest;
      while (tail === '' && end < words.length && AFTER_NAME.includes(lettersOnly(words[end]!))) tail = lettersOnly(words[end++]!);
      return [...words.slice(0, from), `치과${tail}`, ...words.slice(end)].join(' ');
    }
  }
  return said;
}

const GREET_OTHER = '(?:yes|yeah|hello|hi|good (?:morning|afternoon|evening)|thank you for calling|speaking|how (?:can|may) i help you|もしもし|はい|お電話ありがとうございます|こんにちは|喂|你好|您好|alo|merhaba|buyurun|efendim|günaydın|iyi günler)';
const HELLO_OTHER = new RegExp(`^${GREET_OTHER}(?: ?${GREET_OTHER})*$`, 'i');

/** 「네」「여보세요」「네, ○○치과입니다」 같은 짧은 인사. [label] 은 전화한 곳의 이름이다. */
export function isHello(text: string, label = ''): boolean {
  const heard = plain(text);
  if (heard.length > HEARD_MAX) return false;
  // 전화한 곳의 이름을 댄 말은 업종 낱말이 없어도 인사다.
  const said = replaceName(heard, label);
  return said.length <= HELLO_MAX && (HELLO.test(said) || HELLO_OTHER.test(said));
}

export interface ConfirmValues {
  date?: string;
  time?: string;
  people?: number;
  name?: string;
  items?: string;
}

export interface Existing {
  date?: string;
  time?: string;
  name?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** 품목·수량·시술 한 줄의 길이. */
export const ITEMS_MAX = 40;

/** 모델이 보낸 값 가운데 꼴이 맞는 것만. 꼴이 틀린 값이 하나라도 있으면 null. */
export function parseValues(input: unknown, today: string): ConfirmValues | null {
  const i = (input ?? {}) as Record<string, unknown>;
  const out: ConfirmValues = {};
  for (const key of ['date', 'time', 'people', 'name', 'items'] as const) {
    const v = i[key];
    if (v === undefined || v === null || v === '') continue;
    if (key === 'date' && typeof v === 'string' && DATE.test(v)) out.date = upcomingDate(v, today);
    else if (key === 'time' && typeof v === 'string' && TIME.test(v)) out.time = v;
    else if (key === 'people' && Number.isInteger(v) && (v as number) > 0 && (v as number) < 1000) out.people = v as number;
    else if (key === 'name' && typeof v === 'string' && v.trim().length <= 20) out.name = v.trim();
    else if (key === 'items' && typeof v === 'string' && v.trim().length <= ITEMS_MAX) out.items = v.replace(/\s+/g, ' ').trim();
    else return null;
  }
  return out;
}

/** 한국 날짜(YYYY-MM-DD). 서버의 시간대와 상관없다. */
export const koreaDate = (now: Date): string => wallTime(now, DEFAULT_TIME_ZONE).toISOString().slice(0, 10);

/**
 * 모델이 준 날짜의 해는 믿지 않는다(「1월 3일」에 지난 해를 붙여 요일이 틀렸다). 같은 월·일 가운데 [today] 부터 가장 가까운 날이다.
 * 없는 날짜면 그대로 둔다.
 */
export function upcomingDate(date: string, today: string): string {
  const year = Number(today.slice(0, 4));
  // 2월 29일은 4년 안에 온다.
  for (let y = year; y <= year + 4; y++) {
    const next = `${y}${date.slice(4)}`;
    const at = new Date(`${next}T00:00:00Z`);
    if (next >= today && !Number.isNaN(at.getTime()) && at.toISOString().startsWith(next)) return next;
  }
  return date;
}

const dateAllowed = (t: PhoneTerms, date: string) => (t.dates?.length ? t.dates.includes(date) || t.date === date : t.date === date);
const timeAllowed = (t: PhoneTerms, time: string, date?: string): boolean => {
  if (t.slots?.length) return t.slots.some((s) => (!date || s.date === date) && timeAllowed(s, time));
  if (t.anyTime) return true;
  if (t.times?.length) return t.times.includes(time);
  if (t.timeFrom) return time >= t.timeFrom;
  if (t.time) return t.timeTo ? time >= t.time && time <= t.timeTo : time === t.time;
  return !!t.timeTo && time <= t.timeTo;
};
const cardHas = (t: PhoneTerms, key: keyof ConfirmValues) =>
  key === 'date' ? !!(t.date || t.dates?.length) : key === 'time' ? hasTimeTerm(t) : t[key] !== undefined;
const allowed = (t: PhoneTerms, key: keyof ConfirmValues, v: ConfirmValues) =>
  key === 'date' ? dateAllowed(t, v.date!) : key === 'time' ? timeAllowed(t, v.time!, v.date) : v[key] === t[key];

/** 되읽기에 꼭 있어야 하는 값이 모두 있고, 모든 값이 허용 범위 안인가(명세 14 §8.3 표). */
export function canConfirm(kind: PhoneCallKind, terms: PhoneTerms, existing: Existing | null, v: ConfirmValues): boolean {
  const given = (Object.keys(v) as Array<keyof ConfirmValues>).filter((k) => v[k] !== undefined);
  if (kind === 'book') {
    if (!cardHas(terms, 'date') || !cardHas(terms, 'time') || v.date === undefined || v.time === undefined) return false;
    if (cardHas(terms, 'people') && v.people === undefined) return false;
    if (cardHas(terms, 'name') && v.name === undefined) return false;
    if (cardHas(terms, 'items') && v.items === undefined) return false;
    return given.every((k) => cardHas(terms, k) && allowed(terms, k, v));
  }
  if (kind === 'change') {
    if (v.date === undefined || v.time === undefined) return false;
    if (cardHas(terms, 'people') && v.people === undefined) return false;
    if (cardHas(terms, 'name') && v.name === undefined) return false;
    if (cardHas(terms, 'items') && v.items === undefined) return false;
    return given.every((k) => (cardHas(terms, k) ? allowed(terms, k, v) : k !== 'people' && k !== 'items' && existing?.[k] !== undefined && existing[k] === v[k]));
  }
  if (kind === 'cancel') {
    if (!existing || (!existing.date && !existing.name)) return false;
    const keys = (['date', 'time', 'name'] as const).filter((k) => existing[k]);
    // 인원·품목은 취소할 예약을 가리키는 값이 아니라 보지 않는다.
    return keys.every((k) => v[k] === existing[k]) && given.every((k) => k === 'people' || k === 'items' || (keys as string[]).includes(k));
  }
  return false;
}

const MONEY = /예약금|선금|선불|보증금|위약금|수수료|입금|송금|결제|계좌|카드 ?번호/;

/** 가게가 흔히 묻는 것. 말 전체가 이 꼴일 때만 모델 없이 답한다. */
const ASKS_NAME = /^(?:(?:예약자분|예약자|예약하시는 분|손님) ?)?(?:성함|이름)(?:은|이|을)?(?: ?(?:요|이요|어떻게 (?:되세요|되시죠|되실까요|돼요|될까요)|뭐예요|뭔가요|(?:말씀해|알려) 주(?:세요|시겠어요)|부탁(?:드려요|드립니다)))?$|^(?:어느 분|누구|어떤) (?:이름|성함)으로 ?(?:할까요|해 ?드릴까요|예약할까요|예약해 ?드릴까요|잡아 ?드릴까요|해 ?드리면 될까요)$/;
const ASKS_PEOPLE = /^(?:몇 분|몇 명|인원)(?:은|이|이나|수는|수가)? ?(?:요|이세요|이시죠|이신가요|이에요|인가요|되세요|되시죠|돼요|될까요|오세요|오시나요|오시죠|오실 건가요|예약하시나요)?$/;
const ASKS_DATE = /^(?:며칠|몇 일|날짜(?:는|가)?|언제) ?(?:요|이요|이에요|이세요|인가요|되세요|오세요|오시나요|오시죠|예약하시나요)?$/;
const ASKS_TIME = /^(?:몇 시|시간(?:은|이)?)(?:에|쯤)? ?(?:요|이요|이에요|이세요|인가요|되세요|오세요|오시나요|오시죠|오실 건가요|예약하시나요)?$/;

const ITEM_KIND = '(?:시술|메뉴|품목|주문)';
const ITEM_UNIT = '(?:개|줄|잔|마리|판|인분|그릇|봉|상자|박스|세트|장)';
const ITEM_ASK = '(?: ?(?:요|이요|이세요|인가요|돼요|될까요|드릴까요|해 ?드릴까요|하세요|하시나요|하시죠|하실 거예요|하실 건가요|하시겠어요|원하세요|원하시나요|주문하세요|주문하시나요|주문하시겠어요|예약하시나요|받으실 거예요|받으시나요|받으시겠어요|필요하세요|필요하신가요))?';
const ASKS_ITEMS = new RegExp(`^(?:(?:어떤|무슨) ?(?:${ITEM_KIND}|걸로|거|것)(?:은|는|이|을|를|으로|로)?|${ITEM_KIND}(?:은|는)? ?(?:뭐|뭘|어떤 (?:거|것|걸로)|어떻게)(?:로)?)${ITEM_ASK}$`);
const ASKS_COUNT = new RegExp(`^몇 ?${ITEM_UNIT}(?:이나|나|를|이)?${ITEM_ASK}$`);
/** 품목 줄에 수량이 있는가. 없으면 「몇 개」 는 모델이 본다. */
const HAS_COUNT = new RegExp(`\\d|(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무) ?${ITEM_UNIT}`);

/** 카드의 값 하나로 답할 수 있는 물음의 답. 없으면 null — 모델이 본다. */
export function cardAnswer(kind: PhoneCallKind, terms: PhoneTerms, existing: Existing | null, name: string | null, heard: string): string | null {
  if (!isBookingKind(kind)) return null;
  const q = heard.replace(/[,.!?~…]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:(?:네|예|넵|아|그럼|혹시) )+/, '');
  if (ASKS_NAME.test(q)) return name ? `${name} 이름으로 ${kind === 'book' ? '부탁드려요' : '되어 있어요'}.` : null;
  const values = cardValues(kind, terms, existing);
  const said = (text: string) => `${text}${((text.charCodeAt(text.length - 1) - 0xac00) % 28) ? '이에요' : '예요'}.`;
  if (ASKS_PEOPLE.test(q)) return terms.people ? `${terms.people}명이에요.` : null;
  if (ASKS_ITEMS.test(q)) return terms.items ? said(terms.items) : null;
  if (ASKS_COUNT.test(q)) return terms.items && HAS_COUNT.test(terms.items) ? said(terms.items) : null;
  if (ASKS_DATE.test(q)) return values?.date ? said(spokenWhen(values.date)) : null;
  if (ASKS_TIME.test(q)) return values?.time ? said(spokenWhen(undefined, values.time)) : null;
  return null;
}

/** 「그렇게 해요」를 보일 질문인가: 예약·변경에서 때·인원·품목이 바뀌고, 돈 이야기가 아닐 때다. */
export function offersAgree(kind: PhoneCallKind, question: string, terms: PhoneTerms, existing: Existing | null, proposed: ConfirmValues): boolean {
  if ((kind !== 'book' && kind !== 'change') || MONEY.test(question)) return false;
  return (['date', 'time', 'people', 'items'] as const).some((k) => {
    if (proposed[k] === undefined) return false;
    if (cardHas(terms, k)) return !allowed(terms, k, proposed);
    return !(kind === 'change' && k !== 'people' && k !== 'items' && existing?.[k] === proposed[k]);
  });
}

const OTHER_TIME = /(다른|다시|변경|바꿔|바꿀).{0,12}(날|일정|시간|시각|때(?!문)|요일)|(날짜|시간|일정).{0,8}(바꿀|바꿔|변경)|다시 (잡|예약)/;
/** 때를 집어 말한 것. 숫자가 없어도 주인이 고를 값이다. */
const NAMED_WHEN = /\d|(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두) ?시(?!간)|[월화수목금토일]요일|오늘|내일|모레/;
const REFUSAL = /없(어|습|네|을|는데|다)|안 ?(돼|됩|될|되|받)|어렵|어려|힘들|힘듭|불가|마감|꽉|찼|만석/;

/** 가게가 안 된다고만 했는데 주인에게 다른 때로 할지 묻는가. 고를 값이 없어 가게에 먼저 물을 일이다. */
export function asksOtherTimeOnly(kind: PhoneCallKind, question: string, terms: PhoneTerms, proposed: ConfirmValues | null, heard: string): boolean {
  if (kind !== 'book' && kind !== 'change') return false;
  // 카드의 조건을 그대로 담은 `proposed` 는 가게의 제안이 아니다.
  if (proposed && (['date', 'time', 'people', 'items'] as const).some((k) => proposed[k] !== undefined && !(cardHas(terms, k) && allowed(terms, k, proposed)))) return false;
  if (MONEY.test(question) || MONEY.test(heard) || NAMED_WHEN.test(question)) return false;
  return OTHER_TIME.test(question) && REFUSAL.test(heard) && !asksQuestion(heard);
}

/** 다른 때가 있는지 묻는 말. */
export const asksOtherTime = (text: string): boolean => OTHER_TIME.test(text) && asksQuestion(text);

/** 된다는 쪽의 말이 섞였다. 안 된다는 말 뒤에 제안이 붙을 수 있다. */
const OFFER = /(?<!안 ?)(돼|되는|됩니다|되세요)|(?<!불)가능(?![^.!?]{0,8}없)|괜찮|있(어요|습니다|는데|긴)|대신|밖에|어때|어떠/;

/** 제안·물음 없이 안 된다고만 한다. */
export const refusesOnly = (heard: string): boolean =>
  REFUSAL.test(heard) && !asksQuestion(heard) && !OFFER.test(heard) && !NAMED_WHEN.test(heard) && !MONEY.test(heard);

/** 확인해 보겠다거나 기다려 달라는 말뿐인 문장. 주인에게 물을 때는 서버가 한 번만 한다. */
export const isCheckAck = (sentence: string): boolean =>
  sentence.length <= 40 && !/\d/.test(sentence) && (/(확인|여쭤|여쭈어|물어).*(볼게|보겠|드릴게|올게)/.test(sentence) || /^(네[,.]? )?(잠시|잠깐)만.{0,16}$/.test(sentence));

/** 조건·날짜를 다시 확인받는 문장. */
const RECHECK = /^확인할게요|맞(?:을까요|나요|으시죠|죠)|확인 ?부탁|\d+\s*월\s*\d+\s*일|(?:오전|오후)\s*\d/;
const COMMON_WORDS = new Set(['확인', '부탁', '예약']);
/** [answer] 를 담을 수 있는 문장인가. 확인받는 문장은 답의 낱말(앞 두 글자)이 있을 때만이다. */
export const mayCarryAnswer = (sentence: string, answer: string): boolean =>
  !RECHECK.test(sentence) || (answer.match(/[\p{L}\p{N}]{2,}/gu) ?? []).map((w) => w.slice(0, 2)).some((w) => !COMMON_WORDS.has(w) && sentence.includes(w));

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** 「1월 2일 토요일 오후 3시」. */
export function spokenWhen(date?: string, time?: string): string {
  const day = date ? `${phoneWhen(date)} ${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}요일` : '';
  return [day, time ? phoneWhen(undefined, time) : ''].filter(Boolean).join(' ');
}

const WRITTEN_DAY = /(?:(\d{4})년 ?)?(\d{1,2})월 ?(\d{1,2})일(?: ?\(?[일월화수목금토]요일\)?| ?\([일월화수목금토]\))/g;

/** 글에 적힌 요일을 날짜에서 다시 만든다. 해는 [today] 부터 가장 가까운 앞날이고, 다른 해가 적혀 있으면 바로잡는다. */
export function fixWeekdays(text: string, today: string): string {
  return text.replace(WRITTEN_DAY, (_all, year: string | undefined, month: string, day: string) => {
    const two = (v: string) => v.padStart(2, '0');
    const date = upcomingDate(`${today.slice(0, 4)}-${two(month)}-${two(day)}`, today);
    if (Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return `${month}월 ${day}일`;
    return `${year ? `${date.slice(0, 4)}년 ` : ''}${spokenWhen(date)}`;
  });
}

/** 카드의 값이 하나로 정해져 있으면 그 되읽기 값. 아니면 null. */
export function cardValues(kind: PhoneCallKind, terms: PhoneTerms, existing: Existing | null): ConfirmValues | null {
  const date = terms.date ?? (terms.dates?.length === 1 ? terms.dates[0] : undefined);
  const time = terms.times?.length === 1 ? terms.times[0] : terms.timeTo || terms.timeFrom || terms.anyTime ? undefined : terms.time;
  const from = kind === 'cancel' ? existing : { date: date ?? (kind === 'change' ? existing?.date : undefined), time: time ?? (kind === 'change' && !hasTimeTerm(terms) ? existing?.time : undefined), name: terms.name };
  const values: ConfirmValues = {
    ...(from?.date ? { date: from.date } : {}),
    ...(from?.time ? { time: from.time } : {}),
    ...(kind !== 'cancel' && terms.people ? { people: terms.people } : {}),
    ...(from?.name ? { name: from.name } : {}),
    ...(kind !== 'cancel' && terms.items ? { items: terms.items } : {}),
  };
  return canConfirm(kind, terms, existing, values) ? values : null;
}

const ASKS_FOR = /(?:가능|될|되|돼|있|괜찮)[^?]*\?|(?:가능한지|있는지)|부탁|예약(?:하고|을 하고) ?싶|예약해 ?주/;
const COUNT_WORDS = ['한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열', '열한', '열두'];
const COUNT = `(\\d{1,2}|${[...COUNT_WORDS].reverse().join('|')})`;
const countOf = (word: string) => COUNT_WORDS.indexOf(word) + 1 || Number(word);
const SAID_TIME = new RegExp(`${COUNT} ?시(?!간)(?: ?(\\d{1,2})분| ?(반))?`, 'g');
const SAID_PEOPLE = new RegExp(`${COUNT} ?명`, 'g');

/**
 * 우리 마지막 차례([turn])가 카드의 때 하나를 대고 되는지 물었거나 부탁했는지.
 * 다른 때·날짜·인원이나 고를 것이 섞였으면 아니다.
 */
export function offersCardTime(turn: string[], values: ConfirmValues): boolean {
  const said = turn.join(' ');
  if (!values.time || !turn.some((s) => ASKS_FOR.test(s)) || /아니면|또는|다른|이나 |이전|이후|전후|부터|까지|사이/.test(said)) return false;
  const [hour, minute] = values.time.split(':').map(Number) as [number, number];
  const times = [...said.matchAll(SAID_TIME)];
  if (!times.length || times.some((m) => countOf(m[1]!) % 12 !== hour % 12 || Number(m[2] ?? (m[3] ? 30 : 0)) !== minute)) return false;
  if (hour >= 12 ? /오전|아침|새벽/.test(said) : /오후|저녁|밤/.test(said)) return false;
  const [, month, day] = (values.date ?? '').split('-').map(Number);
  if ([...said.matchAll(/(\d{1,2})월 ?(\d{1,2})일/g)].some((m) => Number(m[1]) !== month || Number(m[2]) !== day)) return false;
  return [...said.matchAll(SAID_PEOPLE)].every((m) => countOf(m[1]!) === values.people);
}

/**
 * 카드의 값만으로 만드는 용건 문장. 용건에 값보다 더 담긴 것이 있거나 묻기·전하기면 null(모델이 만든다).
 * [existing] 은 지금 예약을 말 꼴로 적은 글이다.
 */
export function cardOpening(kind: PhoneCallKind, purpose: string, terms: PhoneTerms, existing: string): string[] | null {
  const when = spokenTerms({ ...terms, anyTime: false, ...(terms.slots ? { slots: terms.slots.map((s) => ({ ...s, anyTime: false })) } : {}) });
  const ask = terms.anyTime ? `${when} 가능한 시간이 있을까요?` : `${when} 가능할까요?`;
  const plainPurpose = (end: RegExp) => purpose.length <= 20 && !/\d/.test(purpose) && end.test(purpose);
  if (kind === 'book') return when && plainPurpose(/예약$/) ? [`${purpose} 부탁드려요.`, ask] : null;
  if (kind === 'change') return when && existing && plainPurpose(/(?:변경|예약)$/) ? [`${existing} 예약을 바꾸고 싶어요.`, ask] : null;
  // 취소의 날짜·시각은 지금 예약에 있어 용건의 숫자를 따지지 않는다.
  if (kind === 'cancel') return existing && purpose.length <= 30 && /(?:취소|예약)(?: ?(?:요청|부탁))?$/.test(purpose) ? [`${existing} 예약을 취소하고 싶어요.`, '가능할까요?'] : null;
  return null;
}

/** 조건·예약을 말 꼴의 한 줄로. */
export function spokenTerms(t: PhoneTerms): string {
  const range = (from: string, to: string) => `${from}부터 ${to} 사이`;
  const days = (t.dates?.length ? t.dates : t.date ? [t.date] : []).map((d) => spokenWhen(d)).join(' 또는 ');
  const when = t.slots?.length
    ? t.slots.map((s) => [spokenWhen(s.date), phoneTimeTerm(s, range)].filter(Boolean).join(' ')).join(', 안 되면 ')
    : [days, phoneTimeTerm(t, range)].filter(Boolean).join(' ');
  return [when, t.items, t.people ? `${t.people}명` : '', t.name ? `${t.name} 이름으로` : ''].filter(Boolean).join(', ');
}

/** 서버가 만드는 되읽기 문장. */
export function readBackText(kind: PhoneCallKind, v: ConfirmValues): string {
  const when = spokenWhen(v.date, v.time);
  if (kind === 'cancel') return `확인할게요. ${[when, v.name && `${v.name} 이름의`].filter(Boolean).join(' ')} 예약을 취소해 주시는 것, 맞을까요?`;
  const values = [when, v.items, v.people && `${v.people}명`, v.name && `${v.name} 이름으로`].filter(Boolean).join(', ');
  return kind === 'change' ? `확인할게요. 바뀐 예약은 ${values}. 이렇게 바꿔 주시는 것, 맞을까요?` : `확인할게요. ${values} 예약 부탁드려요. 맞을까요?`;
}

/** 상대의 제안을 병합한, 확정될 값 전체. `date` 는 `date`·`dates` 를, `time` 은 시각 조건 전부를 대신한다. */
export function mergeProposed(terms: PhoneTerms, proposed: ConfirmValues): PhoneTerms {
  // 날짜를 집었으면 그 날의 조건에서 잇는다. 시각만 집었으면 날짜 후보는 남는다.
  const out: PhoneTerms = { ...(proposed.date ? termsOn(terms, proposed.date) : terms) };
  if (proposed.time) delete out.slots;
  if (proposed.date) {
    delete out.dates;
    out.date = proposed.date;
  }
  if (proposed.time) {
    delete out.timeTo;
    delete out.timeFrom;
    delete out.times;
    delete out.anyTime;
    out.time = proposed.time;
  }
  if (proposed.people) out.people = proposed.people;
  if (proposed.items) out.items = proposed.items;
  return out;
}

const RRN = /^\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[1-8]\d{6}$/;
/** 주민등록번호의 앞 7자리. 여기까지도 누르지 않는다. */
const RRN_HEAD = /\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[1-8]$/;
/** 이어진 숫자의 끝이 카드번호·주민등록번호 꼴인가. */
function secretShape(digits: string): boolean {
  for (let n = 13; n <= Math.min(19, digits.length); n++) {
    const tail = digits.slice(-n);
    if (maskCardNumbers(tail) !== tail || RRN.test(tail)) return true;
  }
  return false;
}

/** `send_dtmf` 를 눌러도 되는가. [run] 은 상대 말 없이 이어 누른 것, [all] 은 이 통화에서 누른 것 전부. */
export function canPress(o: { digit: string; run: string; all: string; withheld: string | null }): boolean {
  if (!/^[0-9*#]$/.test(o.digit) || o.all.length >= PRESS_MAX) return false;
  const run = (o.run + o.digit).replace(/\D/g, '');
  const all = (o.all + o.digit).replace(/\D/g, '');
  if (run.length > PRESS_RUN_MAX || secretShape(all) || RRN_HEAD.test(all)) return false;
  return !o.withheld || !all.includes(o.withheld);
}

const OUTCOMES: readonly PhoneOutcome[] = ['done', 'not_done', 'needs_owner', 'refused', 'identity_required', 'voicemail', 'ars_failed', 'wrong_number'];
export const endOutcome = (v: unknown): PhoneOutcome => (OUTCOMES.includes(v as PhoneOutcome) ? (v as PhoneOutcome) : 'cut');

/**
 * `end_call` 을 저장할 결과로. 확정(`agreed: yes`)은 서버의 판정([confirmed])과 모델의 `done`·`yes` 가 모두 있을 때만이다.
 * 날짜·시각은 확정한 되읽기 값만 남긴다. 전하기 전화는 [confirmed] 가 「용건을 끝까지 틀었고 알아들었다」이다.
 */
export function realResult(kind: PhoneCallKind, input: unknown, confirmed: ConfirmValues | null, today: string): PhoneResult {
  const i = (input ?? {}) as Record<string, unknown>;
  const outcome = endOutcome(i.outcome);
  const yes = outcome === 'done' && i.agreed === 'yes' && !!confirmed && kind !== 'ask';
  const agreed: PhoneAgreed = yes ? 'yes' : i.agreed === 'no' ? 'no' : 'unclear';
  const said = (outcome === 'done' || outcome === 'not_done') && (i.answer === 'yes' || i.answer === 'no') ? i.answer : 'unclear';
  // 묻는 전화의 날짜·시각은 상대가 알려 준 것이라 형식이 맞는 것만 싣는다.
  const told = kind === 'ask' && (outcome === 'done' || outcome === 'not_done');
  return {
    outcome,
    agreed,
    ...(kind === 'ask' ? { answer: said as PhoneAgreed } : {}),
    ...(told && typeof i.date === 'string' && DATE.test(i.date) ? { date: upcomingDate(i.date, today) } : {}),
    ...(told && typeof i.time === 'string' && TIME.test(i.time) ? { time: i.time } : {}),
    ...(yes && confirmed!.date ? { date: confirmed!.date } : {}),
    ...(yes && confirmed!.time ? { time: confirmed!.time } : {}),
    ...(Number.isInteger(i.price) && (i.price as number) >= 0 && (i.price as number) < 1e9 ? { price: i.price as number } : {}),
  };
}

export type ReplyClass = 'yes' | 'no' | 'change' | 'hold' | 'unclear' | 'greeting';

/**
 * 확정의 둘째 조건: 되읽기를 끝까지 튼 뒤의 긍정. 긍정 뒤에도 끝까지 같은 분류를 본다.
 * 순서는 시계가 아니라 [tick] 으로 가린다.
 */
export class Confirmation {
  private values: ConfirmValues | null = null;
  private since = 0;
  private yes = false;
  /** 다시 되읽기 전에는 긍정을 받지 않는다. */
  private lapsed = false;

  /** 되읽기(전하기는 용건)를 끝까지 틀었다. */
  readBack(values: ConfirmValues, tick: number): void {
    this.values = values;
    this.since = tick;
    this.yes = false;
    this.lapsed = false;
  }

  /** 새 되읽기를 틀기 시작했거나 조건이 바뀌었다. */
  reset(): void {
    this.values = null;
    this.yes = false;
  }

  get pending(): boolean {
    return this.values !== null;
  }

  /**
   * 상대의 말 하나의 분류. 분류하지 못했으면 null. [startedAt] 은 말이 시작된 tick, [waiting] 은 기다려 달라는 말뿐인가.
   * 분류기는 거절·조건인 말도 보류로 볼 수 있어, 기다려 달라는 말이 아닌 보류·애매한 답 뒤에는 다시 되읽어야 한다.
   */
  heard(reply: ReplyClass | null, startedAt: number, waiting = false): void {
    if (!this.values || reply === 'greeting') return;
    if (reply === 'yes') {
      // 되읽기 도중에 시작한 「네」는 되읽기 전체에 대한 답이 아니다.
      if (startedAt > this.since && !this.lapsed) this.yes = true;
      return;
    }
    this.yes = false;
    if (reply === 'no' || reply === 'change') this.values = null;
    if ((reply === 'hold' || reply === 'unclear') && !waiting) this.lapsed = true;
  }

  /** [tick] 전에 시작한 말은 되읽기가 끝나기 전의 말이다. 되읽은 것이 없으면 false. */
  before(tick: number): boolean {
    return !!this.values && tick < this.since;
  }

  /** 되읽은 값. 되읽은 것이 없으면 null. */
  get readValues(): ConfirmValues | null {
    return this.values;
  }

  get confirmed(): ConfirmValues | null {
    return this.yes ? this.values : null;
  }
}

// 통화의 말은 주인이 고른 언어(ko·en·ja·zh-Hant·tr)로 받아 적힌다.

/** 상대의 말에 번호·연락할 곳 이야기가 있다. 분류 모델의 「번호를 물었다」를 받을지 본다. */
export const mentionsContact = (heard: string): boolean => /번호|연락처|어디로|연락 ?(받|주|남)|남겨|number|contact|reach (you|him|her|them)|番号|連絡|どこに|號碼|電話|聯絡|numara|iletişim|ulaş/i.test(heard);

/** 상대가 주인의 연락처를 물었다. 예약 번호처럼 우리에게 알려 주는 번호는 아니다. */
export const asksForNumber = (heard: string): boolean =>
  /연락처|전화 ?번호|(핸드폰|휴대폰) ?번호|연락 ?(받으실|주실|드릴) 번호|번호(를)? ?(하나 )?(좀 )?(남겨|불러)|phone number|contact (number|details|info)|電話番号|連絡先|聯絡(電話|方式)|電話號碼|telefon numara|iletişim (numara|bilgi)/i.test(heard);

/** 「다시 전화 주세요」. 상대가 걸겠다는 말과 고맙다는 인사는 아니다. */
const CALL_BACK =
  /(전화|연락)(을|를)? ?(좀 )?(다시 )?(한 ?번 )?(더 )?(해 ?)?(주세요|주실|주시겠|주시길|주시면|주셔야|줘요|줘$|달라|부탁)|다시 (전화 |연락 )?(걸어|해) ?(주|달|줘)|(?<!\b(we|i)(['’]ll| will| can| could) )(?<!\b(can|may|could) i )(call|ring) (us |me )?back|give (us|me) a (call|ring) (back|again|later)|(?<!\b(we|i)(['’]ll| will| can| could) )(?<!\b(can|may|could) i )call (us )?(again|later)(?! any ?time)|(お電話|電話)(を)?(ください|下さい|いただ(けますか|けませんか|けると|ければ|きたい))|かけ直して(ください|下さい|いただ|もらえ|くれ)|(?<![會我].{0,4})(?<!(不用|不要|別|不必).{0,4})((再|晚點|晚一點)(打|撥)|回(個)?電(話)?給)|(tekrar|geri|sonra) aray(ın|abilir misin)/i;
/** 상대가 연락하겠다는 말. 분류 모델이 골라도 넣지 않는다. */
const OFFERS_CONTACT =
  /(전화|연락|문자)[^.?!]{0,8}(드릴|드리겠|줄게|할게)|끊을게|(we|i)(['’]ll| will) (call|ring|text|contact|get back)|(連絡|電話)(し|いたし|差し上げ)ます|(我們?|我)會.{0,6}(回電|聯絡|打給)|(ben|biz) .{0,12}arar(ım|ız)/i;
const ASKED_WHEN = /언제.{0,12}(전화|연락|걸)|when.{0,30}(call|ring)|いつ.{0,12}(電話|連絡|かけ)|(什麼時候|何時).{0,8}(打|聯絡|撥)|ne zaman.{0,20}ara/i;
const CALLBACK_MAX = 200;

/** 다시 연락해 달라는 상대의 말과, 언제 다시 걸지 물은 데 대한 답. 번호 꼴은 가린다. 없으면 빈 글. */
export function callbackWords(said: ReadonlyArray<{ speaker: string; text: string }>, picked: ReadonlyArray<number> = []): string {
  let asked = false;
  const words: string[] = [];
  for (const [i, l] of said.entries()) {
    if (l.speaker === 'pickle') asked = ASKED_WHEN.test(l.text);
    // [picked] 는 분류 모델이 고른 줄의 번호(1부터)다.
    else if (asked || CALL_BACK.test(l.text) || (picked.includes(i + 1) && !OFFERS_CONTACT.test(l.text))) words.push(maskNumberLike(l.text.trim()));
  }
  return [...words.join(' ')].slice(0, CALLBACK_MAX).join('');
}
