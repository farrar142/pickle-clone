/**
 * 가벼운 모델의 판정을 말의 글과 카드 내용으로 다시 본다(#299). 판정 하나가 곧바로 승인·닫기가 되지 않게,
 * 글에 근거가 없으면 카드를 남긴다. 틀리면 남기거나 되묻는 쪽으로 넘어진다.
 */
import type { AnswerJudgement, OpenPermission, RunningTask } from './judge.js';

/** 말이 가리킬 수 있는 것 하나(열린 카드 또는 도는 작업). */
interface Target {
  id: string;
  title: string;
  /** 물건 이름. */
  items: string[];
  /** 승인하는 말에 섞여도 되는 카드의 낱말. */
  words: Set<string>;
}

export interface Gated {
  judged: AnswerJudgement;
  /** 판정을 버린 까닭. */
  blocked?: 'approval' | 'decline' | 'change' | 'target';
  /** 어느 것인지 되물어야 할 카드·작업 제목. */
  ask?: { reason: 'which' | 'unchanged'; titles: string[] };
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
const QUANTITY = /^(\d+(개|잔|장|병|명|시|분|원|천|만)?|하나|둘|셋|넷|다섯|한|두|세|네|개|잔|장|병|수량|내일|오늘|모레|오전|오후)$/;

/** 하지 말라는 뜻이 글에 있다. */
const NEGATIVE = /(^|\s)안\s*(해|할|돼|살|사|시|주|보|함)|않|지\s*(마|말)|마세요|마라|말아|말자|말어|취소|그만|됐어|됐습|됐고|아니|아뇨|싫|필요\s*없|멈춰|중지|관둬|관두|빼|패스|나중에|(^|\s)no($|\s)/i;
const ALL = /(^|\s)(다|전부|모두|모든|싹|전체|죄다|몽땅)($|\s)|전부|모두/;
/** 대신하거나 얹는 말. */
const REPLACE = /말고|대신|바꿔|바꾸|바꿀|바꿨|변경|아니|빼고|같이|함께|추가|합쳐|합해|더해|늘려|줄여|하나\s*더|개\s*더|로\s*(해|줘|할|부탁|가|주문)/;
const APART = /따로|별도|새로/;
/** 바꾸라고 분명히 말한 것. 판정이 놓치면 되묻는다. */
const CHANGE_ORDER = /바꿔|바꾸|바꿀|변경|말고|대신|로\s*해/;
const QUESTION = /\?|얼마|알려|뭐야|언제|왜/;
const RULE = /앞으로|항상|다음부터|이제부터/;
/** 「5천 원 넘으면 하지 마」처럼 값의 조건을 단 답. */
const CONDITION = /(\d|원|천|만)[^.!?]*(넘으면|넘거든|이상이면|이하면|이하로|까지만|아니면)|비싸면/;

const NOT_ITEM_ROW = /가게|사이트|쇼핑|합계|금액|가격|배송|참고|결제|주소|받는|시각|시간|수량|방법/;
const GENERIC = /^(주문|세트|결제|신청|예약|담기|장바구니|구매|개|원|상품|하기|작업|해|줘|주세요|해줘|주문해|주문해줘|부탁|부탁해|바꿔|바꿔서|하나|한|두|세|네)$/;

function itemsOf(texts: string[]): string[] {
  return [...new Set(texts.flatMap(tokens).map(stem).filter((t) => !GENERIC.test(t) && !/^\d/.test(t)))];
}

const wordsOf = (texts: string[]): Set<string> => new Set(texts.flatMap(tokens).flatMap((t) => [t, stem(t)]));

function cardTarget(r: OpenPermission): Target {
  const rows = r.rows ?? [];
  return {
    id: r.requestId,
    title: r.title,
    items: itemsOf([r.title, ...rows.filter((x) => !NOT_ITEM_ROW.test(x.label)).map((x) => x.value)]),
    words: wordsOf([r.title, ...rows.flatMap((x) => [x.label, x.value]), ...r.options.map((o) => o.label)]),
  };
}

const taskTarget = (t: RunningTask): Target => ({ id: t.taskId, title: t.title, items: itemsOf([t.title, t.asked]), words: wordsOf([t.title, t.asked]) });

const sameItem = (word: string, item: string): boolean => word === item || (item.length > 1 && word.startsWith(item)) || (word.length > 1 && item.startsWith(word));
const mentions = (text: string, t: Target): boolean => tokens(text).map(stem).some((w) => t.items.some((i) => sameItem(w, i)));

const known = (t: string, words: Set<string>): boolean => YES.test(t) || DO.test(t) || FILLER.test(t) || THANKS.test(t) || words.has(t) || words.has(stem(t));

/** 글 전체가 승인으로만 읽힌다. 모르는 낱말이 하나라도 있으면 아니다. */
function approves(text: string, card: Target, labels: string[]): boolean {
  if (text.includes('?')) return false;
  const squash = (s: string) => tokens(s).join('');
  if (labels.some((l) => squash(l) === squash(text))) return true;
  let yes = false;
  for (const clause of text.split(/[.!,~…\n]+/).filter((c) => tokens(c).length > 0)) {
    const ts = tokens(clause);
    if (RULE.test(clause)) continue;
    if (!ts.every((t) => known(t, card.words))) return false;
    yes ||= ts.some((t) => YES.test(t) || DO.test(t));
  }
  return yes;
}

function changes(text: string, target: Target): boolean {
  if (APART.test(text) && !/말고|대신|바꿔|바꾸/.test(text)) return false;
  if (REPLACE.test(text) || mentions(text, target)) return true;
  // 물건 없이 수량·시각만 다시 말했다(「2개 해 줘」).
  const ts = tokens(text);
  return ts.some((t) => QUANTITY.test(stem(t)) || QUANTITY.test(t)) && ts.every((t) => QUANTITY.test(t) || QUANTITY.test(stem(t)) || YES.test(t) || DO.test(t) || FILLER.test(t));
}

/** 감사·수고뿐인 말. 이런 말로는 새 작업을 만들지 않는다. */
export function isSmallTalk(text: string): boolean {
  const ts = tokens(text);
  return ts.some((t) => THANKS.test(t)) && ts.every((t) => THANKS.test(t) || YES.test(t) || FILLER.test(t));
}

export function gateJudgement(judged: AnswerJudgement, text: string, open: OpenPermission[], running: RunningTask[] = []): Gated {
  const targets = [...open.map(cardTarget), ...running.map(taskTarget)];
  const other: AnswerJudgement = { kind: 'other', requestId: null, optionId: null };
  if (targets.length === 0) return { judged };

  if (judged.all) return NEGATIVE.test(text) && (targets.length === 1 || ALL.test(text)) ? { judged } : { judged: other, blocked: 'decline' };

  // 「쿠키 말고 …」인데 쿠키가 둘 이상이면 고르지 않고 되묻는다.
  const replaced = /(\S+?)\s*(말고|대신)/.exec(text)?.[1];
  if (replaced && !ALL.test(text)) {
    const word = stem(tokens(replaced).at(-1) ?? '');
    const same = targets.filter((t) => t.items.some((i) => sameItem(word, i)));
    if (same.length > 1) return { judged: other, blocked: 'target', ask: { reason: 'which', titles: same.map((t) => t.title) } };
  }

  const id = judged.taskId ?? judged.requestId;
  const target = targets.find((t) => t.id === id);
  if (judged.kind === 'other' || !target) {
    const named = targets.filter((t) => mentions(text, t));
    if (named.length > 0 && CHANGE_ORDER.test(text) && !QUESTION.test(text) && !APART.test(text)) return { judged: other, ask: { reason: 'unchanged', titles: named.map((t) => t.title) } };
    return { judged };
  }

  // 말은 다른 것의 물건을 부르는데 고른 것의 물건은 없다.
  if (!mentions(text, target) && targets.some((t) => t !== target && mentions(text, t))) return { judged: other, blocked: 'target', ask: { reason: 'which', titles: targets.map((t) => t.title) } };

  if (judged.kind === 'change') return changes(text, target) ? { judged } : { judged: other, blocked: 'change' };
  if (judged.kind === 'cancel') return NEGATIVE.test(text) ? { judged } : { judged: other, blocked: 'decline' };

  const card = open.find((r) => r.requestId === id)!;
  const label = card.options.find((o) => o.id === judged.optionId)?.label;
  if (judged.declines || (label && NEGATIVE.test(label))) return NEGATIVE.test(text) ? { judged } : { judged: other, blocked: 'decline' };
  if (judged.optionId === null && CONDITION.test(text)) return { judged };
  if (!approves(text, target, card.options.map((o) => o.label))) return { judged: other, blocked: 'approval' };
  // 카드가 여럿이면 말만으로 그 카드 하나가 정해져야 한다.
  const others = targets.filter((t) => t !== target && open.some((r) => r.requestId === t.id));
  if (others.length > 0) {
    const words = tokens(text).filter((t) => !YES.test(t) && !DO.test(t) && !FILLER.test(t) && !THANKS.test(t));
    const fits = (t: Target) => words.every((w) => t.words.has(w) || t.words.has(stem(w)));
    if (!mentions(text, target) || others.some((t) => mentions(text, t) && fits(t))) return { judged: other, blocked: 'approval', ask: { reason: 'which', titles: [target, ...others].map((t) => t.title) } };
  }
  return { judged };
}
