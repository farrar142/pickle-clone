/**
 * 채팅 말로 카드를 움직이는 것의 마지막 안전장치(명세 §6). 무엇을 할지는 대화 모델이 도구로 고르고,
 * 여기서는 말의 뜻을 읽지 않는다: 승인으로만 된 말인지, 무엇을 가리키는지만 본다. 틀리면 카드가 남는다.
 */
import { TRANSCRIPT_MARK } from '@pickle/protocol';
import type { OpenPermission, RunningTask } from './cards.js';

/** 말이 가리킬 수 있는 것 하나(열린 카드 또는 도는 작업). */
interface Target {
  id: string;
  /** 물건 이름. */
  items: string[];
}

const PUNCT = /[^0-9A-Za-z가-힣ㄱ-ㅎ]+/;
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

/** 카드의 낱말. 하지 않는 쪽 선택지의 글은 넣지 않는다. */
const cardWords = (r: OpenPermission): Set<string> => wordsOf([r.title, ...(r.rows ?? []).flatMap((x) => [x.label, x.value]), ...approvingLabels(r)]);
const approvingLabels = (r: OpenPermission): string[] => r.options.filter((o) => !o.declines).map((o) => o.label);

/** 감탄·승인·실행·감사의 말. */
const plain = (t: string): boolean => YES.test(t) || DO.test(t) || FILLER.test(t) || THANKS.test(t);

/** 글 전체가 승인으로만 읽힌다. 모르는 낱말이 하나라도 있으면 아니다. */
function approves(text: string, words: Set<string>, labels: string[]): boolean {
  if (text.includes('?')) return false;
  const squash = (s: string) => tokens(s).join('');
  if (labels.some((l) => squash(l) === squash(text))) return true;
  const all = ALL.test(text);
  let yes = false;
  for (const clause of text.split(/[.!,~…\n]+/).filter((c) => tokens(c).length > 0)) {
    if (RULE.test(clause)) continue;
    const ts = tokens(clause);
    if (!ts.every((t) => plain(t) || words.has(t) || words.has(stem(t)) || (all && ALL_WORD.test(t)))) return false;
    yes ||= ts.some((t) => YES.test(t) || DO.test(t));
  }
  return yes;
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
  const words = all ? new Set(open.flatMap((r) => [...cardWords(r)])) : cardWords(card);
  if (!approves(text, words, approvingLabels(card))) return false;
  const allOrder = all && tokens(text).some((t) => DO.test(t));
  const points = mentions(text, cardTarget(card));
  // 피클이 다른 말을 한 뒤의 「응」「맞아」는 그 말에 대한 답일 수 있다.
  if (repliedAfter && !points && !allOrder) return false;
  if (others.length === 0 || allOrder) return true;
  const content = tokens(text).filter((t) => !plain(t));
  const fits = (r: OpenPermission) => content.every((w) => cardWords(r).has(w) || cardWords(r).has(stem(w)));
  return points && !others.some((r) => mentions(text, cardTarget(r)) && fits(r));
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
  if (tokens(text).every(plain)) {
    if (!closing.every((id) => reply?.after.has(id))) return false;
    // 그만둘지 물은 적이 없는데 「맞아」로 그만두지 않는다: 바꾸자는 물음의 답일 수 있다.
    if (cancel && !STOP.test(reply!.text)) return false;
  }
  if (ALL.test(text)) return true;
  const named = targets.filter((t) => mentions(text, t));
  if (named.length > 0) return closing.every((id) => named.some((t) => t.id === id));
  if (targets.length === 1) return true;
  if (cancel && closing.length === targets.length && STOP.test(text)) return true;
  const asked = reply ? targets.filter((t) => reply.after.has(t.id) && mentions(reply.text, t)) : [];
  return closing.length === 1 && asked.length === 1 && asked[0]!.id === closing[0];
}

/** 감사·수고뿐인 말. 이런 말로는 새 작업을 만들지 않는다. */
export function isSmallTalk(text: string): boolean {
  const ts = tokens(text);
  return ts.some((t) => THANKS.test(t)) && ts.every((t) => THANKS.test(t) || YES.test(t) || FILLER.test(t));
}

const DELEGATION = /^(앞으로|이제|이제부터|다음부터|항상|그냥|다|전부|모두|알아서|좀|뭐든|뭐든지|웬만하면|웬만한|건|것|거|일은|일도)$/;
const NO_ASK = /^(묻지|물어보지|여쭤보지|확인하지|허락|허락받지|말고|않고|말아|마|마라|없이|받지)$/;
const JUST_DO = /^(해|해줘|해라|해요|해주세요|해도|돼|진행해|진행해줘|처리해|처리해줘|괜찮아)$/;

/** 대상 없이 「앞으로는 묻지 말고 해」처럼 두루 맡기는 말. 특정 일의 예외가 아니라 자율 수준이다. */
export function isBlanketDelegation(text: string): boolean {
  const ts = tokens(text);
  return ts.length > 0 && ts.every((t) => DELEGATION.test(t) || DELEGATION.test(t.replace(/(은|는|도)$/, '')) || NO_ASK.test(t) || JUST_DO.test(t)) && ts.some((t) => NO_ASK.test(t) || t === '알아서');
}
