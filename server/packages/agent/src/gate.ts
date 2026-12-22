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
  /** 카드의 수량 줄·제목에 적힌 수. */
  counts: number[];
}

/** 되물은 말풍선에 남기는 것(`body.followUp`). 바로 다음 말만 이것을 본다. */
export interface FollowUp {
  /** 앞의 부탁(사용자의 글). */
  asked: string;
  /** 후보 카드의 requestId·도는 작업의 taskId. */
  ids: string[];
  /** 후보 하나를 두고 「바꿀까요?」라고 물었다: 「응」이 바꾸라는 답이다. */
  confirm?: true;
}

/** 어느 것인지(`which`)·바꿀지(`unchanged`) 되묻는다. */
export interface AskBack {
  reason: 'which' | 'unchanged';
  titles: string[];
  ids: string[];
}

const gatedAsk = (reason: AskBack['reason'], targets: Target[]): Pick<Gated, 'ask' | 'askIds'> => ({ ask: { reason, titles: targets.map((t) => t.title) }, askIds: targets.map((t) => t.id) });
const askOf = (reason: AskBack['reason'], targets: Target[]): AskBack => ({ reason, titles: targets.map((t) => t.title), ids: targets.map((t) => t.id) });

export interface Gated {
  judged: AnswerJudgement;
  /** 판정을 버린 까닭. */
  blocked?: 'approval' | 'decline' | 'change' | 'target';
  /** 어느 것인지 되물어야 할 카드·작업 제목. */
  ask?: Omit<AskBack, 'ids'>;
  /** `ask` 의 `titles` 와 같은 순서의 후보. */
  askIds?: string[];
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
    counts: countsOf([r.title, ...rows.filter((x) => /수량/.test(x.label)).map((x) => (/^\s*\d+\s*$/.test(x.value) ? `${x.value.trim()}개` : x.value))]),
  };
}

const taskTarget = (t: RunningTask): Target => ({ id: t.taskId, title: t.title, items: itemsOf([t.title, t.asked]), words: wordsOf([t.title, t.asked]), counts: countsOf([t.title]) });

const NUMBER_WORDS: Record<string, number> = { 하나: 1, 한: 1, 둘: 2, 두: 2, 셋: 3, 세: 3, 넷: 4, 네: 4, 다섯: 5 };
const COUNT = /(\d+|하나|둘|셋|넷|다섯|한|두|세|네)\s*(개|잔|장|병|명)/g;
const countOf = (word: string): number => NUMBER_WORDS[word] ?? Number(word);
const countsOf = (texts: string[]): number[] => [...new Set(texts.flatMap((t) => [...t.matchAll(COUNT)].map((m) => countOf(m[1]!))))];
const targetsOf = (open: OpenPermission[], running: RunningTask[]): Target[] => [...open.map(cardTarget), ...running.map(taskTarget)];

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
  const targets = targetsOf(open, running);
  const other: AnswerJudgement = { kind: 'other', requestId: null, optionId: null };
  if (targets.length === 0) return { judged };

  if (judged.all) return NEGATIVE.test(text) && (targets.length === 1 || ALL.test(text)) ? { judged } : { judged: other, blocked: 'decline' };

  // 「쿠키 말고 …」인데 쿠키가 둘 이상이면 고르지 않고 되묻는다.
  const replaced = /(\S+?)\s*(말고|대신)/.exec(text)?.[1];
  if (replaced && !ALL.test(text)) {
    const word = stem(tokens(replaced).at(-1) ?? '');
    const same = targets.filter((t) => t.items.some((i) => sameItem(word, i)));
    if (same.length > 1) return { judged: other, blocked: 'target', ...gatedAsk('which', same) };
  }

  const id = judged.taskId ?? judged.requestId;
  const target = targets.find((t) => t.id === id);
  if (judged.kind === 'other' || !target) {
    const named = targets.filter((t) => mentions(text, t));
    if (named.length > 0 && CHANGE_ORDER.test(text) && !QUESTION.test(text) && !APART.test(text)) return { judged: other, ...gatedAsk('unchanged', named) };
    return { judged };
  }

  // 말은 다른 것의 물건을 부르는데 고른 것의 물건은 없다.
  if (!mentions(text, target) && targets.some((t) => t !== target && mentions(text, t))) return { judged: other, blocked: 'target', ...gatedAsk('which', targets) };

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
    if (!mentions(text, target) || others.some((t) => mentions(text, t) && fits(t))) return { judged: other, blocked: 'approval', ...gatedAsk('which', [target, ...others]) };
  }
  return { judged };
}

/** 그만두라는 말. 「아니」만으로는 아니다. */
const STOP = /취소|그만|하지\s*(마|말)|됐어|필요\s*없|멈춰|관둬|패스|나중에/;
const CHANGE_TALK = /말고|대신|바꿔|바꾸|바꿀|변경|아니|로\s*(해|줘|할|부탁|가|주문)/;
/** 되물음에 답하는 말에서 무엇을 가리키는지와 상관없는 낱말. */
const POINTER_FILLER = /^(거|것|건|걸|걸로|거로|거요|거야|거예요|꺼|쪽|쪽이|말이야|말야|말이에요|말|말한|그|저|이|해|해줘|해주세요|해요|부탁|부탁해|부탁해요|아니)$/;
const ORDINALS: ReadonlyArray<[RegExp, (n: number) => number]> = [
  [/^(첫|첫번째|첫째|먼저|위|위에|앞|앞에|처음)$/, () => 0],
  [/^(두번째|둘째)$/, () => 1],
  [/^(세번째|셋째)$/, () => 2],
  [/^(마지막|나중|아래|아래에|뒤|뒤에|방금|최근)$/, (n) => n - 1],
];
const NOT_A_PICK = (text: string): boolean => QUESTION.test(text) || APART.test(text) || RULE.test(text) || STOP.test(text) || /말고|대신|바꿔|바꾸|바꿀|변경|로\s*(해|줘|할|부탁|가|주문)/.test(text.replace(/(걸|거|것|쪽)으?로\s*(해\s*줘|해|줘|부탁해?)?/g, ''));

/**
 * 되물음의 답이 후보 가운데 무엇을 가리키는지(글만 본다). `one`: 그 하나에 앞의 부탁을 전한다.
 * `ask`: 답이긴 한데 하나로 못 정해 다시 묻는다. `keep`: 바꾸지 말라는 답. `null`: 고르는 말이 아니다.
 */
export function pickFollowUp(text: string, followUp: FollowUp, open: OpenPermission[], running: RunningTask[] = []): { kind: 'one'; id: string } | { kind: 'ask'; ask: AskBack } | { kind: 'keep'; title: string } | null {
  const pool = targetsOf(open, running).filter((t) => followUp.ids.includes(t.id));
  if (pool.length === 0) return null;
  if (followUp.confirm && /^\s*(아니|아니요|아니오|아뇨)[.!~\s]*$/.test(text)) return { kind: 'keep', title: pool.map((t) => t.title).join('」, 「') };
  if (NOT_A_PICK(text) || isSmallTalk(text)) return null;
  const counts = countsOf([text]);
  // 수량과 「짜리」를 뗀 나머지가 후보의 물건·순서·군말이어야 고르는 말이다.
  const rest = tokens(text.replace(COUNT, ' ').replace(/(?<=\s|^)짜리\S*/g, ' ').replace(/\s*번\s*째/g, '번째'));
  let matched = pool;
  let pointed = counts.length > 0;
  let yes = false;
  for (const word of rest) {
    if (YES.test(word)) {
      yes = true;
      continue;
    }
    if (POINTER_FILLER.test(word) || FILLER.test(word)) continue;
    const ordinal = ORDINALS.find(([re]) => re.test(word));
    if (ordinal) {
      const at = pool[ordinal[1](pool.length)];
      matched = matched.filter((t) => t === at);
    } else {
      const w = stem(word);
      const same = matched.filter((t) => t.items.some((i) => sameItem(w, i)));
      if (same.length === 0 && !pool.some((t) => t.items.some((i) => sameItem(w, i)))) return null;
      matched = same;
    }
    pointed = true;
  }
  if (counts.length > 0) matched = matched.filter((t) => counts.every((c) => t.counts.includes(c)));
  if (!pointed) {
    if (!yes) return null;
    return followUp.confirm && pool.length === 1 ? { kind: 'one', id: pool[0]!.id } : { kind: 'ask', ask: askOf(pool.length === 1 ? 'unchanged' : 'which', pool) };
  }
  if (matched.length === 1) return { kind: 'one', id: matched[0]!.id };
  return matched.length > 1 ? { kind: 'ask', ask: askOf('which', matched) } : null;
}

/** 판정 모델이 후보를 골랐을 때, 글에도 가리키는 말이 있다. */
export function pointsAt(text: string, id: string, open: OpenPermission[], running: RunningTask[] = []): boolean {
  const target = targetsOf(open, running).find((t) => t.id === id);
  if (!target || NOT_A_PICK(text)) return false;
  return mentions(text, target) || countsOf([text]).some((c) => target.counts.includes(c)) || tokens(text).some((t) => /^(거|것|건|걸|걸로|쪽|그거|저거|이거)/.test(t) || /(짜리|번째)/.test(t) || ORDINALS.some(([re]) => re.test(t)));
}

/**
 * 새 작업을 열려는 말이 열린 카드·작업을 대신하는가. `one`: 그 카드의 바꾸는 말이다. `ask`: 대신하는 말인데 어느 것인지 모른다.
 * `null`: 대신한다는 근거가 글에 없다(새 일).
 */
export function replacedBy(text: string, open: OpenPermission[], running: RunningTask[] = []): { kind: 'one'; id: string } | { kind: 'ask'; ask: AskBack } | null {
  const targets = targetsOf(open, running);
  if (targets.length === 0 || QUESTION.test(text) || APART.test(text) || RULE.test(text) || STOP.test(text)) return null;
  const among = (pool: Target[]) => (pool.length === 1 ? { kind: 'one' as const, id: pool[0]!.id } : { kind: 'ask' as const, ask: askOf('which', pool) });
  const before = /(\S+?)\s*(말고|대신)/.exec(text)?.[1];
  const word = before ? stem(tokens(before).at(-1) ?? '') : '';
  if (word && !FILLER.test(word) && !POINTER_FILLER.test(word)) {
    const same = targets.filter((t) => t.items.some((i) => sameItem(word, i)));
    return same.length > 0 ? among(same) : null;
  }
  const order = /바꿔|바꾸|바꿀|변경/.test(text);
  const named = targets.filter((t) => mentions(text, t));
  if (order && named.length > 0) return among(named);
  const generic = /말고|(^|\s)대신\s|로\s*(바꿔|바꾸|바꿀|변경)|^\s*아니[,.\s].*로\s*(해|줘|할|부탁|가|주문)/.test(text);
  return generic ? among(targets) : null;
}

/** 대화 모델이 되물었을 때 남길 것. 바꾸는 말에 대한 물음이 아니면 없다. */
export function followUpOfReply(said: string, reply: string, open: OpenPermission[], running: RunningTask[] = [], asked?: string): FollowUp | null {
  if (!/\?|까요/.test(reply)) return null;
  if (asked === undefined && (!CHANGE_TALK.test(said) || QUESTION.test(said) || APART.test(said) || RULE.test(said) || STOP.test(said))) return null;
  const targets = targetsOf(open, running);
  if (targets.length === 0) return null;
  const request = asked ?? said;
  const before = replacedBy(request, open, running);
  const pool = before ? targets.filter((t) => (before.kind === 'one' ? t.id === before.id : before.ask.ids.includes(t.id))) : targets;
  const named = pool.filter((t) => mentions(reply, t));
  const ids = (named.length === 1 ? named : pool).map((t) => t.id);
  const confirm = ids.length === 1 && /바꿀|바꿔|변경|대신/.test(reply) && !APART.test(reply);
  return { asked: request, ids, ...(confirm ? { confirm: true as const } : {}) };
}

/** 「따로·별도로·새로」 하나 더 시키는 말. */
export const isApartOrder = (text: string): boolean => APART.test(text) && !QUESTION.test(text) && !STOP.test(text) && /주문|시켜|사\s*줘|담아|결제|신청|보내|예약|해\s*줘|넣어/.test(text);

const DELEGATION = /^(앞으로|이제|이제부터|다음부터|항상|그냥|다|전부|모두|알아서|좀|뭐든|뭐든지|웬만하면|웬만한|건|것|거|일은|일도)$/;
const NO_ASK = /^(묻지|물어보지|여쭤보지|확인하지|허락|허락받지|말고|않고|말아|마|마라|없이|받지)$/;
const JUST_DO = /^(해|해줘|해라|해요|해주세요|해도|돼|진행해|진행해줘|처리해|처리해줘|괜찮아)$/;

/** 대상 없이 「앞으로는 묻지 말고 해」처럼 두루 맡기는 말. 특정 일의 예외가 아니라 자율 수준이다. */
export function isBlanketDelegation(text: string): boolean {
  const ts = tokens(text);
  return ts.length > 0 && ts.every((t) => DELEGATION.test(t) || DELEGATION.test(t.replace(/(은|는|도)$/, '')) || NO_ASK.test(t) || JUST_DO.test(t)) && ts.some((t) => NO_ASK.test(t) || t === '알아서');
}
