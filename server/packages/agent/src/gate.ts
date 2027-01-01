/**
 * 채팅 말로 카드를 움직이는 것의 마지막 안전장치(명세 §6). 무엇을 할지는 대화 모델이 도구로 고르고,
 * 여기서는 말의 뜻을 읽지 않는다: 승인으로만 된 말인지, 무엇을 가리키는지만 본다. 틀리면 카드가 남는다.
 */
import { foldI, TRANSCRIPT_MARK, walletName } from '@pickle/protocol';
import type { OpenPermission, RunningTask } from './cards.js';

/** 말이 가리킬 수 있는 것 하나(열린 카드 또는 도는 작업). */
interface Target {
  id: string;
  /** 물건 이름. */
  items: string[];
}

const PUNCT = /[^\p{L}\p{M}\p{N}]+/u;
const PARTICLE = /(은|는|이|가|을|를|도|만|로|으로|랑|하고|에|의|요)$/;

const tokens = (s: string): string[] => s.split(PUNCT).filter(Boolean).map((t) => t.toLowerCase());
function stem(t: string): string {
  let out = t;
  while (out.length > 1 && PARTICLE.test(out)) out = out.replace(PARTICLE, '');
  return out;
}

const YES = /^(응+|어|엉|웅|네|넵|넹|예|옙|그래|그래요|좋아|좋아요|좋지|오케이|ㅇㅋ|ㅇㅇ|ok|okay|콜|맞아|맞아요|괜찮아|괜찮아요)$/;
const DO = /^(해|해요|해라|해줘|해줘요|해주세요|해주라|해주렴|해주겠어|해줄래|하자|주문|주문해|주문해줘|주문해주세요|주문해줘요|주문할게|진행|진행해|진행해줘|진행해주세요|부탁|부탁해|부탁해요|부탁드려|부탁드려요|결제|결제해|결제해줘|결제해주세요|사|사줘|사주세요|보내|보내줘|보내주세요|신청|신청해|신청해줘|담아|담아줘|담아주세요|시켜|시켜줘|시켜주세요|줘|줘요|줄래|주세요|돼|돼요|된다|해도|눌러|눌러줘)$/;
const FILLER = /^(그걸로|그거|그거로|이거|이거로|그대로|그렇게|이대로|바로|얼른|빨리|좀|그럼|자|한번|피클|야|아|오|ㅎ+|ㅋ+|정말|너무)$/;
const THANKS = /^(고마워|고마워요|고맙다|고맙습니다|감사|감사해|감사해요|감사합니다|수고|수고해|수고했어|수고했어요|땡큐|thanks|ㄱㅅ|잘했어|잘했어요)$/;
/** 「둘 다 해 줘」처럼 모두를 가리키는 말에 섞이는 낱말. */
const ALL_WORD = /^(둘|다|전부|모두|모든|싹|전체|죄다|몽땅)$/;
const ALL = /(^|\s)(다|전부|모두|모든|싹|전체|죄다|몽땅)($|\s)|전부|모두/;
const RULE = /앞으로|항상|다음부터|이제부터/;
/** 그만두라는 말. 「아니」만으로는 아니다. */
const STOP = /취소|그만|하지\s*(마|말)|됐어|필요\s*없|멈춰|중지|관둬|패스|나중에/;

/**
 * 영어·일본어·번체 중국어·튀르키예어의 같은 말. 일본어와 중국어는 띄어 쓰지 않아 [tokens] 로 나누지 않고 말 전체에서 본다.
 * 튀르키예어는 [foldI] 를 거친 말에 대어 `ı` 를 `i` 로 적는다.
 */
const ALL_FOREIGN = /\b(?:all(?! right\b)|everything|both)\b|全部|すべて|全て|両方|どちらも|どっちも|兩個都|所有的?|通通|(?<!\p{L})(?:hepsi(?:ni)?|ikisi(?:ni)? de|tümü(?:nü)?)(?!\p{L})/iu;
const STOP_FOREIGN = /\b(?:cancel|stop|never ?mind|forget (?:it|that)|don['’]t (?:need|bother)|no need|drop it|quit|skip|later)\b|キャンセル|取り?消|やめ|止め|中止|いらない|要らない|不要|もういい|あとで|後で|取消|不用|算了|停止|停下|別(?:做|訂|買|送|付|打)|不必|晚點再說|之後再說|(?<!\p{L})(?:iptal|vazgeç(?:tim)?|boş ?ver|durdur|dur|istemiyorum|gerek yok|daha sonra|yapma|gönderme|ödeme yapma|sipariş verme)(?!\p{L})/iu;
const PLAIN_ZH_TR = String.raw`好(?:的|啊|喔|哦)?|可以|沒問題|沒錯|對|是的|嗯+|就這樣|麻煩你了?|謝謝(?:你)?|感謝|evet(?!\p{L})|tamam(?:dir)?(?!\p{L})|olur(?!\p{L})|peki(?!\p{L})|aynen(?!\p{L})|lütfen(?!\p{L})|teşekkür(?:ler| ederim)(?!\p{L})|sağ ?ol(?!\p{L})|harika(?!\p{L})|güzel(?!\p{L})`;
const PLAIN_FOREIGN = new RegExp(String.raw`^(?:(?:yes|yeah|yep|sure|ok(?:ay)?|right|correct|please|thanks?(?: you)?|great|good|fine|cool|got it|sounds good|go ahead|do it|はい|うん|ええ|そう(?:です)?|そうして(?:ください)?|お願い(?:します|いたします)?|いいよ|いいです|大丈夫(?:です)?|了解(?:です)?|わかりました|ありがとう(?:ございます)?|どうも|${PLAIN_ZH_TR})[\s,.!、。！，]*)+$`, 'iu');
const foreign = (text: string): boolean => /[A-Za-z\u3041-\u30ff\u4e00-\u9fff]/.test(text) && !/[가-힣ㄱ-ㅎ]/.test(text);
/** 한글이 없는 승인의 말. */
const AGREE_FOREIGN = [
  String.raw`(?:yes|yeah|yep|yup|sure|ok(?:ay)?|right|correct|sounds good|that works|go ahead(?: and (?:send|do|order|book|call)(?: (?:it|that))?)?|do (?:it|that)|(?:send|order|book|buy|call) (?:it|that|them)|send (?:the|that) message|place the order|proceed|confirm(?:ed)?|approved?)(?![a-z])`,
  'はい|うん|ええ|お願い(?:します|いたします|ね)?|いいよ|いいですよ|いいですね|そうして(?:ください|下さい|ね)?|そうしましょう|どうぞ|オッケー|オーケー|(?:送って|送信して|進めて|注文して|予約して|やって)(?:ください|下さい|ね|よ)?',
  // 번체 중국어. 「可以嗎」「不行」처럼 남는 글자가 있으면 승인이 아니다.
  '好(?:的|啊|喔|哦)?|可以|沒問題|沒錯|對|是的|行|嗯+|確認|同意|核准|就這樣(?:做)?|照做|(?:請|就)?(?:送出|下單|付款|傳送|進行|執行|預訂|訂購)(?:吧)?|麻煩你了?',
  // 튀르키예어. `gönderme`·`ödeme` 처럼 뒤에 글자가 붙으면 다른 말이다.
  String.raw`(?:evet|tamam(?:dir)?|olur|peki|aynen|onayliyorum|onay veriyorum|kabul|gönder(?:ebilirsin|in)?|öde(?:yebilirsin|yin)?|sipariş ver(?:ebilirsin|in)?|devam et(?:in)?|yap(?:abilirsin|in)?|satin al(?:abilirsin)?|rezervasyon yap(?:abilirsin)?|arayabilirsin)(?!\p{L})`,
].join('|');
/** 승인하는 말에 붙는 말. */
const AROUND_FOREIGN = String.raw`(?:please|thanks?(?: you)?|great|good|fine|cool|got it|now|for me|that(?:['’]s| is) (?:fine|good|great))(?![a-z])|ありがとう(?:ございます)?|どうも|それで|それを|それ|じゃあ|では|すぐ|大丈夫(?:です)?|いいです|了解(?:です)?|わかりました|謝謝(?:你)?|感謝|那就|現在|幫我|請|吧|(?:lütfen|teşekkür(?:ler| ederim)|sağ ?ol|harika|güzel|hadi|şimdi|onu|bunu|o zaman)(?!\p{L})`;
const GAP = String.raw`[\s,.!、。！，〜~…-]*`;
const ONLY_FOREIGN = new RegExp(`^(?:(?:${AGREE_FOREIGN}|${AROUND_FOREIGN})${GAP})+$`, 'iu');
const SOME_AGREE = new RegExp(`(?<![a-z])(?:${AGREE_FOREIGN})`, 'iu');
const agreesForeign = (text: string): boolean => {
  const said = foldI(text.normalize('NFKC'));
  return ONLY_FOREIGN.test(said.trim()) && SOME_AGREE.test(said);
};
const asks = (text: string): boolean => /[?？]/.test(text);
const saysAll = (text: string): boolean => ALL.test(text) || ALL_FOREIGN.test(foldI(text));
const saysStop = (text: string): boolean => STOP.test(text) || STOP_FOREIGN.test(foldI(text));
/** 무엇을 가리키는지 없는 「응」「고마워」뿐인 말. */
const onlyPlain = (text: string): boolean => (foreign(text) ? PLAIN_FOREIGN.test(foldI(text.normalize('NFKC')).trim()) : tokens(text).every(plain));

const NOT_ITEM_ROW = /가게|사이트|쇼핑|합계|금액|가격|배송|참고|결제|주소|받는|시각|시간|수량|방법/;
const GENERIC = /^(주문|세트|결제|신청|예약|담기|장바구니|구매|개|원|상품|하기|작업|해|줘|주세요|해줘|주문해|주문해줘|부탁|부탁해|바꿔|바꿔서|하나|한|두|세|네)$/;

function itemsOf(texts: string[]): string[] {
  return [...new Set(texts.flatMap(tokens).map(stem).filter((t) => !GENERIC.test(t) && !/^\d/.test(t)))];
}

const wordsOf = (texts: string[]): Set<string> => new Set(texts.flatMap(tokens).flatMap((t) => [t, stem(t)]));

const cardTarget = (r: OpenPermission): Target => ({
  id: r.requestId,
  items: itemsOf([r.title, ...(r.rows ?? []).filter((x) => !NOT_ITEM_ROW.test(x.label)).map((x) => x.value)]),
});
const taskTarget = (t: RunningTask): Target => ({ id: t.taskId, items: itemsOf([t.title, t.asked.replace(TRANSCRIPT_MARK, '')]) });

const sameItem = (word: string, item: string): boolean => word === item || (item.length > 1 && word.startsWith(item)) || (word.length > 1 && item.startsWith(word));
const mentions = (text: string, t: Target): boolean => tokens(text).map(stem).some((w) => t.items.some((i) => sameItem(w, i)));

const approvingLabels = (r: OpenPermission): string[] => r.options.filter((o) => !o.declines).map((o) => o.label);

/**
 * 승인하는 말에 카드의 어느 칸 낱말이 들 수 있는가. 칸 이름으로 가르며 앞의 것이 이긴다.
 * `content` 는 그대로 말해도 된다. 나머지는 물건이 아니라서 `markers` 를 붙여 짚거나(「네이버에서」), `whole` 이면 이름을 다 불러야 한다.
 */
interface RowKind {
  label: RegExp;
  use: 'content' | 'marked' | 'amount' | 'never';
  markers?: RegExp;
  whole?: boolean;
}
const ROW_KINDS: RowKind[] = [
  { label: /시각|시간|일시|날짜|수량|인원|조건/, use: 'content' },
  { label: /금액|합계|가격|요금|비$/, use: 'amount' },
  { label: /가게|사이트|쇼핑/, use: 'marked', markers: /(에서|에)$/ },
  { label: /장소|상대|^PC$/, use: 'marked', markers: /(에서|에게|한테|에)$/, whole: true },
  { label: /주소|받는|배송/, use: 'marked', markers: /(에서|에게|한테|으로|로|에|께)$/ },
  { label: /결제|방법/, use: 'marked', markers: /(으로|로)$/ },
  { label: /참고|메모|알려 줄/, use: 'never' },
];
const rowKind = (label: string): RowKind => ROW_KINDS.find((k) => k.label.test(label)) ?? { label: /(?:)/, use: 'content' };

/** 표시를 붙여야 말할 수 있는 칸 하나. */
interface Marked {
  words: Set<string>;
  name: string[];
  markers: RegExp;
  whole: boolean;
}

/** 카드 한 장(「둘 다」면 여러 장)에 대고 말할 수 있는 것. */
interface Vocab {
  words: Set<string>;
  marked: Marked[];
  counts: Set<number>;
  amounts: Set<string>;
}

const NUMERALS: Record<string, number> = { 한: 1, 하나: 1, 두: 2, 둘: 2, 세: 3, 셋: 3, 네: 4, 넷: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 };
const UNIT = '(?:개|잔|병|장|마리|박스|세트|팩|판|권|벌|켤레|인분|명|봉지|봉|통|줄|매|쌍)';
const TAIL = '(?:은|는|이|가|을|를|만|으로|로|요)?(?![가-힣])';
const COUNT = new RegExp(`(?:(\\d+)|(?<![가-힣])(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열))\\s*${UNIT}${TAIL}`, 'g');
/** 단위 없이 센 말. 「둘 다」의 「둘」은 수량이 아니다. */
const BARE_COUNT = /(?<![가-힣])(하나|둘(?!\s*다)|셋|넷)(?:만|요)?(?![가-힣])/g;
const AMOUNT = /(\d[\d,]*)\s*원(?:으로|에|을|은|이)?(?![가-힣])/g;

const countsIn = (s: string): number[] => [...s.matchAll(COUNT), ...s.matchAll(BARE_COUNT)].map((m) => NUMERALS[m[2] ?? m[1]!] ?? Number(m[1]));
const amountsIn = (s: string): string[] => [...s.matchAll(AMOUNT)].map((m) => m[1]!.replaceAll(',', ''));
const has = (words: Set<string>, t: string): boolean => words.has(t) || words.has(stem(t));

function vocabOf(cards: OpenPermission[]): Vocab {
  const v: Vocab = { words: new Set(), marked: [], counts: new Set(), amounts: new Set() };
  for (const r of cards) {
    const rows = (r.rows ?? []).map((x) => ({ ...x, kind: rowKind(x.label) }));
    const content = rows.filter((x) => x.kind.use === 'content');
    // 가게·상대의 이름은 제목에 들어 있어도 물건의 낱말이 아니다.
    const names = wordsOf(rows.filter((x) => x.kind.use === 'marked' && x.kind.markers!.test('에')).map((x) => x.value));
    const title = tokens(r.title).filter((t) => !has(names, t) && !has(names, t.replace(/(에서|에게|한테)$/, '')));
    for (const w of wordsOf([...title, ...content.map((x) => x.value), ...rows.map((x) => x.label), ...approvingLabels(r)])) v.words.add(w);
    for (const x of rows) {
      if (x.kind.use === 'marked') v.marked.push({ words: wordsOf([x.label, x.value]), name: tokens(x.value), markers: x.kind.markers!, whole: x.kind.whole ?? false });
      if (x.kind.use === 'amount' && /^[\d,]+$/.test(x.value.trim())) v.amounts.add(x.value.trim().replaceAll(',', ''));
      if (/수량|인원/.test(x.label) && /^\d+$/.test(x.value.trim())) v.counts.add(Number(x.value.trim()));
    }
    const said = [r.title, ...content.map((x) => x.value)];
    for (const n of said.flatMap(countsIn)) v.counts.add(n);
    for (const a of [...said, ...rows.filter((x) => x.kind.use === 'amount').map((x) => x.value)].flatMap(amountsIn)) v.amounts.add(a);
  }
  return v;
}

/** 마디의 낱말 가운데, 표시를 붙여 짚었거나 이름을 다 부른 칸의 것. */
function pointed(ts: string[], marked: Marked[]): Set<number> {
  const out = new Set<number>();
  for (const m of marked) {
    ts.forEach((t, end) => {
      const base = t.replace(m.markers, '');
      if (base === t || !has(m.words, base)) return;
      out.add(end);
      for (let i = end - 1; i >= 0 && has(m.words, ts[i]!); i--) out.add(i);
    });
    if (!m.whole || m.name.length === 0) continue;
    for (let at = 0; at + m.name.length <= ts.length; at++) {
      if (m.name.every((n, i) => ts[at + i] === n || stem(ts[at + i]!) === n)) m.name.forEach((_, i) => out.add(at + i));
    }
  }
  return out;
}

/** 말의 낱말이 모두 설명되면 마디별 낱말을, 하나라도 모르면 null. 수량과 금액은 카드의 것과 같아야 한다. */
function covered(text: string, v: Vocab): string[][] | null {
  const counts = countsIn(text);
  if (counts.length > 0 && (v.counts.size !== 1 || !counts.every((n) => v.counts.has(n)))) return null;
  if (!amountsIn(text).every((a) => v.amounts.has(a))) return null;
  const all = ALL.test(text);
  const rest = text.replace(AMOUNT, ' ').replace(COUNT, ' ').replace(BARE_COUNT, ' ');
  const out: string[][] = [];
  for (const clause of rest.split(/[.!,~…\n]+/)) {
    const ts = tokens(clause);
    if (ts.length === 0 || RULE.test(clause)) continue;
    const at = pointed(ts, v.marked);
    const known = (t: string, i: number) => plain(t) || at.has(i) || has(v.words, t) || (all && ALL_WORD.test(t)) || (/^\d+$/.test(t) && v.counts.has(Number(t)));
    if (!ts.every(known)) return null;
    out.push(ts);
  }
  return out;
}

/** 감탄·승인·실행·감사의 말. */
const plain = (t: string): boolean => YES.test(t) || DO.test(t) || FILLER.test(t) || THANKS.test(t);

/** 글 전체가 승인으로만 읽힌다. 모르는 낱말이 하나라도 있으면 아니다. */
function approves(text: string, v: Vocab, labels: string[]): boolean {
  if (asks(text)) return false;
  const squash = (s: string) => tokens(s).join('');
  const said = squash(text);
  if (said && labels.some((l) => squash(l) === said)) return true;
  if (foreign(text)) return agreesForeign(text);
  const clauses = covered(text, v);
  // 수량만 말한 마디도 실행의 말은 따로 있어야 한다.
  return clauses !== null && clauses.some((ts) => ts.some((t) => YES.test(t) || DO.test(t)));
}

/** 물은 제안을 그대로 받아들이기만 하는 말. */
export function isPlainAgreement(text: string): boolean {
  if (asks(text)) return false;
  if (foreign(text)) return agreesForeign(text);
  const ts = tokens(text);
  return ts.length > 0 && ts.every(plain);
}

/** 앞으로의 규칙을 정하는 말이 섞였다. 그런 말은 `set_*` 도 살펴야 해서 모델 없이 처리하지 않는다. */
export const hasRuleTalk = (text: string): boolean => RULE.test(text);

/**
 * 이번 말 [text] 로 [card] 를 승인해도 되는가. [open] 은 열린 카드 전부, [repliedAfter] 는 카드가 뜬 뒤 피클이 말풍선을 냈는지.
 * 말한 뒤에 뜬 카드는 부르는 쪽에서 거른다.
 */
export function canApprove(text: string, card: OpenPermission, open: OpenPermission[], repliedAfter: boolean): boolean {
  const all = ALL.test(text);
  const others = open.filter((r) => r.requestId !== card.requestId);
  if (!approves(text, vocabOf(all ? open.filter((r) => !r.choice || r.requestId === card.requestId) : [card]), approvingLabels(card))) return false;
  const allOrder = all && tokens(text).some((t) => DO.test(t));
  const points = mentions(text, cardTarget(card));
  // 피클이 다른 말을 한 뒤의 「응」「맞아」는 그 말에 대한 답일 수 있다.
  if (repliedAfter && !points && !allOrder) return false;
  if (others.length === 0 || allOrder) return true;
  const fits = (r: OpenPermission) => covered(text, vocabOf([r])) !== null;
  return points && !others.some((r) => mentions(text, cardTarget(r)) && fits(r));
}

/** 「두 번째」「더 싼 거」처럼 선택지를 가리키는 말. 딸린 조사까지 함께 지운다. */
const PICK_KO = /(?:(?:첫|두|세|네|다섯|여섯)\s*번\s*째|(?<!\d)\d\s*번(?!호)(?:\s*째)?|첫째|둘째|셋째|넷째|다섯째|마지막|맨\s*끝|(?:처음|끝)(?=\s*(?:거|것|걸|꺼|쪽))|(?:위|아래)(?:에)?(?=\s*(?:거|것|걸|꺼|쪽))|(?:더|제일|가장)\s*(?:싼|저렴한|비싼|빠른|이른|늦은|가까운|큰|작은)|(?:싼|저렴한|비싼|빠른)(?=\s*(?:거|것|걸|꺼|쪽)))(?:\s*(?:거|것|걸|꺼|쪽|옵션|선택지))?(?:으로|로|을|를|은|는|요)?/g;
const PICK_EN_WORD = '(?:first|second|third|fourth|fifth|sixth|last|top|bottom|1st|2nd|3rd|4th|5th|6th|cheaper|cheapest|pricier|more expensive|faster|fastest|quicker|earlier|later|latter|former|bigger|smaller)';
const PICK_FOREIGN = new RegExp(
  [
    String.raw`\b(?:the ${PICK_EN_WORD}(?: (?:one|option|choice))?|${PICK_EN_WORD} (?:one|option|choice)|(?:option|number|no\.) ?[1-6])(?![a-z])`,
    String.raw`(?:(?:[1-6一二三四五六]\s*(?:番目|番(?![号安高早速])|つ目)|(?:より)?(?:安い|高い|早い|速い))(?:の(?:方|ほう|やつ|もの)?|方|ほう)?|(?:最初|最後|上|下)の(?:方|ほう|やつ|もの)?)(?:で|を|に)?`,
    String.raw`第[一二三四五六1-6](?:個|項|種)?|最後(?:一)?(?:個|項)|最後那(?:個|項)|(?:上|下)面(?:那|的)(?:個)?|(?:那個)?(?:比較)?(?:便宜|貴|快|早)(?:一點)?的(?:那個|那項)?`,
    String.raw`(?<!\p{L})(?:(?:ilk|son|birinci|ikinci|üçüncü|dördüncü|beşinci|altinci|(?:daha )?(?:ucuz|pahali|hizli|erken)) (?:olan|seçenek)(?:i|ini)?|(?:birinci|ikinci|üçüncü|dördüncü|beşinci|altinci|sonuncu)(?:si(?:ni)?|sü(?:nü)?)?)(?!\p{L})`,
  ].join('|'),
  'giu',
);
/** 가리키는 말을 덜어 낸 나머지에 남아도 되는 낱말. */
const PICK_TAIL = /^(거|것|걸|걸로|거로|꺼|쪽|쪽으로|옵션|선택지|로|으로|就)$/;
const EDGE_PUNCT = /^[^\p{L}\p{N}]+/u;
const CJK_RUN = /[\u30a0-\u30ff\u4e00-\u9fff]{2,}/g;

/** 라틴 낱말 뒤나 앞에 붙여 쓴 일본어·중국어는 띄어 놓는다. */
const LATIN_CJK = /(?<=[a-z])(?=[\u3040-\u30ff\u4e00-\u9fff])|(?<=[\u3040-\u30ff\u4e00-\u9fff])(?=[a-z])/gi;
const fold = (text: string): string => foldI(text.normalize('NFKC')).replace(LATIN_CJK, ' ');
const squash = (text: string): string => tokens(fold(text)).join('');

/** 결제·주문을 뜻하는 일반어. 튀르키예어는 [foldI] 를 거친 꼴이다. */
const PAY_KO = /^(?:결제|주문|구매|지불|계산)(?:하기|해|해요|해라|해줘|해줘요|해주세요|할게|할게요|하자)?$/;
const PAY_LATIN = String.raw`(?<!\p{L})(?:pay(?:ing|ment)?|order(?:ing)?|buy|purchase|check ?out|öde(?:me(?:yi)?|yin|yebilirsin)?|sipariş(?:i)?|satin al)(?!\p{L})`;
const PAY_CJK = 'お?支払(?:い|う|って|え)?|払(?:う|って|い)|(?:注文|決済|購入)(?:する|して)?|付款|付錢|下單|支付|結帳|訂購|購買';
/** 이름과 말에 붙는 기능어. */
const FUNCTION_WORDS = String.raw`(?<!\p{L})(?:with|by|via|using|use|the|an?|to|it|this|that|for|me|now|just|please|place|ver(?:in)?|yap|ile|lütfen|şimdi)(?!\p{L})|で|して(?:ください|下さい)?|ください|用|吧|請|立即|幫我`;
const PAY_WORD = new RegExp(`${PAY_LATIN}|${PAY_CJK}`, 'giu');
const FUNCTION_WORD = new RegExp(FUNCTION_WORDS, 'giu');
const withoutPayWords = (said: string): string => said.replace(PAY_WORD, ' ').replace(FUNCTION_WORD, ' ');
const isPayWord = (w: string): boolean => PAY_KO.test(w) || withoutPayWords(w).trim() === '';

/** 말이 결제·주문의 일반어와 승낙·기능어로만 되어 있다: 어느 단추인지는 말하지 않았다. */
export function onlyPayTalk(text: string): boolean {
  if (!foreign(text)) {
    const ts = tokens(text);
    return ts.some((t) => PAY_KO.test(t)) && ts.every((t) => plain(t) || PAY_KO.test(t));
  }
  const said = fold(text);
  if (said.search(PAY_WORD) < 0) return false;
  const rest = withoutPayWords(said).replace(EDGE_PUNCT, '');
  return tokens(rest).length === 0 || ONLY_FOREIGN.test(rest) || PLAIN_FOREIGN.test(rest.trim());
}

/** 선택지마다 그 이름에만 있는 낱말. 띄어 쓰지 않는 말은 두 글자 조각으로 본다. 「주문」처럼 동의에도 쓰는 말과 결제의 일반어는 넣지 않는다. 간편결제는 지갑 이름의 낱말만 본다. */
function ownWords(card: OpenPermission): Map<string, string[]> {
  const per = card.options.map((o) => {
    const label = fold(o.wallet ? walletName(o.label) : o.label).replace(new RegExp(PAY_CJK, 'g'), ' ');
    const runs = label.match(CJK_RUN) ?? [];
    const words = [...tokens(label).flatMap((t) => [t, stem(t)]), ...runs.flatMap((r) => Array.from({ length: r.length - 1 }, (_, i) => r.slice(i, i + 2)))];
    return { o, words: new Set(words.filter((w) => w.length > 1 && !plain(w) && !isPayWord(w))) };
  });
  return new Map(per.filter((p) => !p.o.declines).map((p) => [p.o.id, [...p.words].filter((w) => per.filter((other) => other.words.has(w)).length === 1)]));
}

const says = (said: string, word: string): boolean => (word.match(CJK_RUN) !== null && said.includes(word)) || tokens(said).some((t) => t === word || stem(t) === word);

/** 말에서 선택지를 가리키는 부분을 덜어 낸 나머지. 가리키는 것이 없으면 null. */
function restOfPick(text: string, card: OpenPermission): string | null {
  const said = fold(text);
  let rest = said.replace(PICK_KO, ' ').replace(PICK_FOREIGN, ' ');
  const named = [...ownWords(card).values()].flat().filter((w) => says(said, w));
  if (rest === said && named.length === 0) return null;
  if (named.length > 0) {
    const all = new Set([...named, ...approvingLabels(card).flatMap((l) => tokens(fold(l))).flatMap((t) => [t, stem(t)])]);
    rest = rest.split(PUNCT).filter((t) => !all.has(t.toLowerCase()) && !all.has(stem(t.toLowerCase()))).join(' ');
    for (const w of named) rest = rest.replaceAll(new RegExp(`${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:で|を|に)?`, 'g'), ' ');
  }
  return rest;
}

const isLabel = (text: string, card: OpenPermission): boolean => approvingLabels(card).some((l) => squash(l) === squash(text));

/** 가리키는 말을 덜어 내면 고르는 말만 남는다. */
function nothingElse(text: string, card: OpenPermission): boolean {
  const picked = restOfPick(text, card);
  if (picked === null) return false;
  // 간편결제가 있는 카드에서는 이름에 붙여 말한 결제의 말도 고르는 말이다.
  const rest = card.options.some((o) => o.wallet) ? withoutPayWords(picked) : picked;
  return tokens(rest).every((t) => plain(t) || PICK_TAIL.test(t)) || (foreign(rest) && ONLY_FOREIGN.test(rest.replace(EDGE_PUNCT, '')));
}

/** 말이 선택지 가운데 하나를 가리키는가. 「응」「좋아」「진행해」처럼 동의뿐이면 아니다. */
export function pointsAtOption(text: string, card: OpenPermission): boolean {
  if (isLabel(text, card)) return true;
  return !isPlainAgreement(text) && restOfPick(text, card) !== null;
}

/** 열린 카드가 이 한 장이고 말이 고르는 것뿐이다: 「두 번째」「더 싼 걸로 해」. */
export function picksOnly(text: string, card: OpenPermission, open: OpenPermission[]): boolean {
  if (open.length !== 1 || asks(text) || !pointsAtOption(text, card)) return false;
  return isLabel(text, card) || nothingElse(text, card);
}

const NOT_THAT = /말고|빼고|아니(?:라|고|야)|\bnot\b|\binstead of\b|じゃなく|ではなく|じゃない|不是|不要|別|değil/i;

type Compare = { value: (s: string) => number | null; most: boolean };

const MONEY_VALUE = /[₩¥$€₺]\s*(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:원|円|元|엔|달러|dollars?|yen|won|tl|lira)/giu;
/** 하나뿐인 값. 「1만 2,000원」처럼 말로 섞어 쓴 수는 견주지 않는다. */
const only = (values: number[]): number | null => (values.length === 1 ? values[0]! : null);
const money = (s: string): number | null => (/\d\s*[십백천만억]/.test(s) ? null : only([...s.matchAll(MONEY_VALUE)].map((m) => Number((m[1] ?? m[2]!).replaceAll(',', '')))));
const DAY_WORD = /오늘|내일|모레|요일|\d\s*월|tomorrow|today|明日|今日|明天|今天|yarin|bugün/i;
const clock = (s: string): number | null => {
  if (DAY_WORD.test(s)) return null;
  const found = [...s.matchAll(/(오전|오후)?\s*(?<!\d)(\d{1,2})(?::(\d{2})|\s*시(?!간)(?:\s*(\d{1,2})\s*분)?)/g)];
  return only(found.map((m) => ((Number(m[2]) % (m[1] ? 12 : 24)) + (m[1] === '오후' ? 12 : 0)) * 60 + Number(m[3] ?? m[4] ?? 0)));
};
const UNIT_MINUTES: Array<[RegExp, number]> = [[/^(?:분|min|分|分鐘|dk|dakika)/i, 1], [/^(?:시간|hour|hr|時間|小時|saat)/i, 60], [/^(?:일|day|日|天|gün)/i, 1440]];
const duration = (s: string): number | null => {
  if (clock(s) !== null) return null;
  const found = [...s.matchAll(/(\d+)\s*(시간|분鐘|分鐘|分|분|일|日|天|時間|小時|mins?|minutes?|hours?|hrs?|days?|dk|dakika|saat|gün)/giu)];
  return only(found.map((m) => Number(m[1]) * UNIT_MINUTES.find(([unit]) => unit.test(m[2]!))![1]));
};

/** 가리킨 조각이 견주는 말이면 무엇을 견주는지. `null` 은 서버가 견줄 줄 모르는 것. */
function compareOf(word: string): Compare[] | null | undefined {
  if (/비싼|pricier|expensive|高い|貴|pahali/.test(word)) return [{ value: money, most: true }];
  if (/싼|저렴|cheap|安い|便宜|ucuz/.test(word)) return [{ value: money, most: false }];
  if (/빠른|faster|fastest|quicker|速い|早い|快|hizli/.test(word)) return [{ value: duration, most: false }, { value: clock, most: false }];
  if (/이른|earlier|早|erken/.test(word)) return [{ value: clock, most: false }];
  if (/늦은|\blater\b/.test(word)) return [{ value: clock, most: true }];
  return /가까운|큰|작은|bigger|smaller/.test(word) ? null : undefined;
}

/** 모든 선택지에 견줄 값이 있고 하나가 홀로 앞설 때만 그 선택지다. 값은 이름에, 없으면 그 이름의 줄에 있다. */
function compared(card: OpenPermission, { value, most }: Compare): string | null {
  const options = card.options.filter((o) => !o.declines && !o.wallet);
  const found = options.map((o) => {
    const rows = (card.rows ?? []).filter((r) => r.label === o.label || r.value.includes(o.label));
    return { id: o.id, n: value(fold(o.label)) ?? (rows.length === 1 ? value(fold(rows[0]!.value)) : null) };
  });
  if (found.length < 2 || found.some((f) => f.n === null)) return null;
  const best = (most ? Math.max : Math.min)(...found.map((f) => f.n!));
  const ids = found.filter((f) => f.n === best);
  return ids.length === 1 ? ids[0]!.id : null;
}

const ORDINALS: Array<[RegExp, number]> = [
  [/두|둘|second|2|二|ikinci/, 2],
  [/세|셋|third|3|三|üçüncü/, 3],
  [/네|넷|fourth|4|四|dördüncü/, 4],
  [/다섯|fifth|5|五|beşinci/, 5],
  [/여섯|sixth|6|六|altinci/, 6],
  [/첫|처음|first|former|top|1|一|最初|ilk|birinci/, 1],
];

/** 가리키는 조각 하나가 뜻하는 선택지. 차례는 화면의 단추 차례(거절 단추 포함)다. */
function optionOf(word: string, card: OpenPermission): string | null {
  const compare = compareOf(word);
  if (compare !== undefined) return compare?.map((c) => compared(card, c)).find((id) => id !== null) ?? null;
  const n = card.options.length;
  // 「위」「아래」「the latter」는 단추가 둘일 때만 분명하다.
  if (/위|아래|上|下|latter|former/.test(word) && n !== 2) return null;
  if (/마지막|끝|아래|last|latter|bottom|最後|下|\bson/.test(word)) return card.options[n - 1]!.id;
  if (/위|上/.test(word)) return card.options[0]!.id;
  const at = ORDINALS.find(([pattern]) => pattern.test(word))?.[1];
  return (at === undefined ? undefined : card.options[at - 1]?.id) ?? null;
}

/** 말이 가리키는 선택지. `unclear` 는 가리키기는 하는데 하나로 정할 수 없는 것. */
export type Picked = { kind: 'none' } | { kind: 'unclear' } | { kind: 'one'; optionId: string };

/** 사용자의 말 [text] 가 [card] 의 어느 단추를 가리키는지 서버가 정한다: 이름 그대로, 순번, 그 선택지에만 있는 낱말. */
export function pickOption(text: string, card: OpenPermission): Picked {
  const label = card.options.find((o) => squash(o.label) === squash(text));
  if (label) return { kind: 'one', optionId: label.id };
  const said = fold(text);
  const ids = new Set<string | null>([...said.matchAll(PICK_KO), ...said.matchAll(PICK_FOREIGN)].map((m) => optionOf(m[0].toLowerCase(), card)));
  for (const [id, words] of ownWords(card)) if (words.some((w) => says(said, w))) ids.add(id);
  if (ids.size === 0) return { kind: 'none' };
  const [first] = ids;
  if (ids.size > 1 || !first || NOT_THAT.test(said)) return { kind: 'unclear' };
  // 거절은 고르는 말뿐일 때만 분명하다.
  if (card.options.find((o) => o.id === first)!.declines && (asks(text) || !nothingElse(text, card))) return { kind: 'unclear' };
  return { kind: 'one', optionId: first };
}

/** 피클의 마지막 말풍선과, 그보다 먼저 떠 있던 카드·작업의 id. */
export interface Reply {
  text: string;
  after: ReadonlySet<string>;
}

/**
 * 이번 말 [text] 로 [closing] 의 카드·작업을 닫거나 바꿔도 되는가. `cancel` 은 그만두는 도구로 온 것.
 */
export function canClose(text: string, closing: string[], open: OpenPermission[], running: RunningTask[], reply: Reply | null, cancel: boolean): boolean {
  const targets = [...open.map(cardTarget), ...running.map(taskTarget)];
  // 물은 적 없는 「응」「고마워」로는 닫지 않는다.
  if (onlyPlain(text)) {
    if (!closing.every((id) => reply?.after.has(id))) return false;
    // 그만둘지 물은 적이 없는데 「맞아」로 그만두지 않는다: 바꾸자는 물음의 답일 수 있다.
    if (cancel && !saysStop(reply!.text)) return false;
  }
  if (saysAll(text)) return true;
  const named = targets.filter((t) => mentions(text, t));
  if (named.length > 0) return closing.every((id) => named.some((t) => t.id === id));
  if (targets.length === 1) return true;
  if (cancel && closing.length === targets.length && saysStop(text)) return true;
  const asked = reply ? targets.filter((t) => reply.after.has(t.id) && mentions(reply.text, t)) : [];
  return closing.length === 1 && asked.length === 1 && asked[0]!.id === closing[0];
}

const THANKS_FOREIGN = /thank|thx|great job|good job|well done|nice work|appreciate|ありがとう|お疲れ|助かった|助かりました|謝謝|感謝|辛苦了|幫了大忙|teşekkür|sağ ?ol|eline sağlik|harikasin/i;
const SMALL_FOREIGN = /^(?:(?:thanks|thank you|thx|great job|good job|well done|nice work|i appreciate it|appreciate it|ok(?:ay)?|yes|great|cool|so much|very much|a lot|ありがとう(?:ございます|ございました)?|お疲れ(?:様|さま)?(?:です|でした)?|助かった(?:よ)?|助かりました|本当に|どうも|謝謝(?:你)?(?:啦|喔)?|感謝|辛苦了|幫了大忙|太好了|好的?|teşekkür(?:ler| ederim)|çok|sağ ?ol|eline sağlik|harikasin|harika|tamam|evet)[\s,.!、。！，〜~]*)+$/i;

/** 감사·수고뿐인 말. 이런 말로는 새 작업을 만들지 않는다. */
export function isSmallTalk(text: string): boolean {
  if (foreign(text)) {
    const said = foldI(text.normalize('NFKC'));
    return THANKS_FOREIGN.test(said) && SMALL_FOREIGN.test(said.trim());
  }
  const ts = tokens(text);
  return ts.some((t) => THANKS.test(t)) && ts.every((t) => THANKS.test(t) || YES.test(t) || FILLER.test(t));
}

const DELEGATION = /^(앞으로|이제|이제부터|다음부터|항상|그냥|다|전부|모두|알아서|좀|뭐든|뭐든지|웬만하면|웬만한|건|것|거|일은|일도)$/;
const NO_ASK = /^(묻지|물어보지|여쭤보지|확인하지|허락|허락받지|말고|않고|말아|마|마라|없이|받지)$/;
const JUST_DO = /^(해|해줘|해라|해요|해주세요|해도|돼|진행해|진행해줘|처리해|처리해줘|괜찮아)$/;

const DELEGATION_FOREIGN = [
  /^(?:from now on,? )?(?:just )?(?:(?:don['’]t|do not|no need to) (?:ask|check)(?: (?:me|with me|first|beforehand|for (?:permission|confirmation)|anymore))*,? (?:and )?(?:just )?(?:do it|go ahead|proceed)|do (?:it|everything|anything|whatever) without (?:asking|checking)(?: me)?)[.!]?$/i,
  /^(?:これから(?:は)?|今後(?:は)?)?(?:もう)?(?:いちいち)?(?:聞かず|確認せず|確認なし|許可なし|聞かないで|確認しないで)(?:に|で)?(?:全部)?(?:やって|して|進めて|実行して)(?:いいよ|いい|ください|ね|よ)?[。!！]?$/,
  /^(?:以後|之後|今後|從現在起)?(?:都)?(?:不用|不必|無須)(?:再)?(?:先)?(?:問|詢問|確認)(?:過)?(?:我)?(?:了)?(?:[，,]?\s*(?:都)?(?:直接)?(?:做|處理|進行|執行)(?:就好|就行|吧)?)?[。!！]?$/,
  /^(?:bundan sonra |artik )?(?:bana )?sormadan(?: direkt)? (?:yap(?:abilirsin)?|hallet)[.!]?$/i,
];

/** 대상 없이 「앞으로는 묻지 말고 해」처럼 두루 맡기는 말. 특정 일의 예외가 아니라 자율 수준이다. */
export function isBlanketDelegation(text: string): boolean {
  if (foreign(text)) return DELEGATION_FOREIGN.some((p) => p.test(foldI(text.normalize('NFKC')).trim()));
  const ts = tokens(text);
  return ts.length > 0 && ts.every((t) => DELEGATION.test(t) || DELEGATION.test(t.replace(/(은|는|도)$/, '')) || NO_ASK.test(t) || JUST_DO.test(t)) && ts.some((t) => NO_ASK.test(t) || t === '알아서');
}

/** 지금 있는 것을 찾아 달라는 말. 없으면 메일 지켜보기를 만들며 함께 부른 찾기는 하지 않는다. */
const LOOK_NOW = /지금|이미|찾아|검색|왔(?:어|나|니|는지|던)|있었|있(?:어|나|니)\s*(?:\?|$)|있는지 (?:봐|확인)|최근|어제|지난|보여/;
const LOOK_NOW_FOREIGN = /(?<!from )\bnow\b|\b(?:already|find|search|look (?:for|up)|check (?:if|whether|my)|did\b.*\b(?:arrive|come)|any(?:thing)? (?:new|from)|any new|recent|latest|yesterday|last|show me|is there|are there|do i have)\b|今(?![後度日週月年回])|すでに|探して|検索|調べて|届いた|来てた|ある[？?]|ありますか|最近|昨日|この前|見せて|確認して|現在|已經|幫我找|找一下|搜尋|查一下|收到了嗎|昨天|上次|給我看|有沒有|(?<!\p{L})(?:şimdi|zaten|bul(?:ur musun)?|geldi mi|son gelen|dün|göster|var mi|kontrol et)(?!\p{L})/iu;

export const asksLookNow = (text: string): boolean => LOOK_NOW.test(text) || LOOK_NOW_FOREIGN.test(foldI(text));
