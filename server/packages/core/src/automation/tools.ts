// 대화의 자동화 도구(명세 11 §4). 모델이 낸 조건은 사용자의 말에 있는 것만 받는다.
import { createHash } from 'node:crypto';
import { AUTOMATION_GUIDE, automationToolSet, CREATE_AUTOMATION, DELETE_AUTOMATION, type AgentCall, type AutomationKind } from '@pickle/agent';
import {
  conditionText,
  listAutomations,
  missingConnection,
  optionsOf,
  postMessage,
  removeAutomation,
  ScheduleError,
  triggerOf,
  UNUSED_INSTRUCTION_TEXT,
  updateAutomation,
  type AutomationRecord,
  type AutomationUpdate,
  type ScheduleErrorCode,
  type TriggerEdit,
} from '@pickle/events';
import { addsOtherSchedule, endsText, saidPeriod, spokenTitle, checkEveryText, everyText, SEATS_FOR_MS, conditionWords, parsePeriod, parseSwitchAt, usesInstruction, type AutomationAction, type AutomationPeriod, type AutomationTrigger } from '@pickle/protocol';
import { CARD } from './link.js';
import { askedTopics } from '../connect/mask.js';
import { offerConnectCard } from '../connect/reconnect.js';
import type { ChatTools, ChatToolContext, ChatToolResult, FeatureDeps } from '../base/feature.js';
import { joinMarks, NO_MARKS } from '../base/marks.js';
import { saidQuotes, type Subject } from '../base/retried.js';
import { createAndAnnounce, PENDING_KEEP_MS, sameAutomation, withoutTopics, timeZoneOf } from './made.js';
import { callsLater, LATER_CALL_REFUSAL } from '../base/contactGate.js';
import { exceptDaysOf, requestText, saidAbove, saidEvery, saidExcept, saidExceptDays, saidInterval, saidOnce, saidSwitch, saidAll } from './said.js';
import { instructionOf, saidRecently } from '../schedule/tools.js';
import { QUOTE_MISMATCH_TEXT } from '../base/settings.js';
import { isSeatWatch, seatEveryMs } from './seats.js';

/** 좌석·취소표를 부탁한 말. */
const SEATS_SAID = /취소표|매진|빈\s?자리|좌석|예매|sold ?out|seats?\b|tickets?\b|キャンセル待ち|空席|満席/i;

const NIGHT = /밤|새벽|자는|잠|언제든|아무\s?때|몇\s?시든|시간\s?(상관|관계)/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** 온 메일의 글이 있어야 하는 일. 메일이 시작한 작업은 메일을 받지 않는다. */
const NEEDS_MAIL_TEXT = /(답장|답신|회신|초안)(을|를|도)?\s?(초안(을|를|도)?\s?)?(써|쓰|작성|만들|잡아|해|준비)|요약\s?(을|도)?\s?(해|좀)/;
const NEEDS_MAIL_ERROR = '메일이 시작한 일은 메일 내용을 받지 않아 답장 초안·요약은 할 수 없다. 못 한다고 말하고, 그 부분을 뺀 quotes 와 action=notify 로 다시 부른다.';
/** 금액을 넘거나 밑돌 때를 말한 것. */
const AMOUNT_BOUND = /\d[\d,.]*\s*(천|만|억)?\s*(원|달러|엔)?\s*(을|를|이|가)?\s*(넘|이상|초과|위로|아래|밑|이하|미만)/;
/** 메일이 아닌 부탁의 말(물건 값·지켜보기). */
const OTHER_THAN_MAIL = /https:|가격|값|재고|환율|시세|일정|떨어지|내려가/;
/** 켠 뒤의 호출: 말한 것 가운데 빠진 것만 말하게 한다. */
const MADE_TEXT = '만든 말풍선은 서버가 이미 냈다. 실제로 켠 것은 on·checks·repeat 이 전부이고, 거기 없는 조건(「~ 빼고」 등)은 켜지지 않았다. 사용자가 말한 것 가운데 거기 없는 것이 있으면 「…은 못 해요」라고 한 문장만 쓴다. 다른 부탁·질문이 있으면 그것에 답한다. 둘 다 없으면 아무 글도 쓰지 않는다. 켰다·알려 주겠다는 말은 하지 않는다.';
/** 본문까지 봐야 하는 조건. */
const BODY_BOUND = /본문|내용에/;
const PRIVATE_BOUND_TEXT = '자동화를 만들지 못했어요. 결제·병원 메일은 보낸이와 제목만 보고 알려서 금액이나 본문 조건은 걸 수 없어요.';
/** 주소 뒤에 붙여 쓴 조사. */
const PARTICLE = /(에서|이랑|랑|으로|로|을|를|이|가|은|는|에|의|도|만|좀)$/;

const ERRORS: Record<ScheduleErrorCode, string> = {
  invalid: '값이 맞지 않아 실행하지 않았다. 지어내지 말고 사용자에게 묻는다.',
  not_found: '그 자동화가 없다.',
  version: '그새 바뀌었다. 다시 한다.',
  limit: '자동화 한도를 넘어 하지 않았다(예약과 합쳐 켜진 것 10개, 주기 자동화는 하루 합쳐 20번). 사용자에게 알린다.',
  past: '지난 시각이라 하지 않았다.',
  revived: '사용자가 지운 것과 같아 만들지 않았다.',
  disconnected: '연결이 없어 켜지 않았다.',
};

/** 모델이 고쳐 다시 부를 수 없는 거절. 서버가 그대로 말한다. */
const HOURS_TEXT = '몇 시간마다는 2~12시간 간격만 돼요.';
const MINUTES_TEXT = '일정 알림은 5분 전부터 7일 전까지만 돼요.';
const KIND_TEXT = '지금은 그 종류의 자동화를 만들 수 없어요.';
const KNOWN_KINDS = ['cycle', 'mail', 'calendar', 'web'];
const badHours = (h: unknown): boolean => Number.isInteger(h) && ((h as number) < 2 || (h as number) > 12);

/** 사용자 말에 통째로 적힌 https 주소. */
export function saidUrls(said: readonly string[]): Set<string> {
  const urls = new Set<string>();
  for (const token of said.flatMap((s) => s.split(/[\s<>"'`「」『』()[\]{}]+/))) {
    if (!token.startsWith('https://')) continue;
    const bare = token.replace(/[.,;:!?…。、]+$/, '');
    urls.add(bare);
    const stem = bare.replace(PARTICLE, '');
    // 조사는 주소가 영문·숫자·기호로 끝날 때만 뗀다(한글 경로를 자르지 않는다).
    if (stem !== bare && /[\x21-\x7e]$/.test(stem)) urls.add(stem);
  }
  return urls;
}

const words = (value: unknown, quoted: string): string[] | null => {
  const list = value === undefined ? [] : Array.isArray(value) ? value.map((w) => (typeof w === 'string' ? w.trim() : '')) : null;
  return list && list.length <= 10 && list.every((w) => [...w].length >= 2 && quoted.includes(w)) ? list : null;
};

/** 모델이 낸 `trigger` 를 사용자의 말과 맞춘다. 틀리면 모델에 돌려줄 까닭. */
export function triggerFrom(input: unknown, kinds: readonly AutomationKind[], quoted: string, said: readonly string[]): { ok: true; trigger: AutomationTrigger } | { ok: false; error: string; say?: string } {
  const bad = (error: string, say?: string) => ({ ok: false as const, error, ...(say ? { say } : {}) });
  const t = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const type = kinds.find((k) => k === t.type);
  if (!type) return bad('그 종류의 자동화는 만들 수 없다.', KNOWN_KINDS.includes(t.type as string) ? KIND_TEXT : undefined);
  const about = typeof t.about === 'string' && t.about.trim() ? t.about.trim() : undefined;
  if (about && !quoted.includes(about)) return bad('about 은 quotes 안의 글이어야 한다.');
  const short = about ? conditionWords([about])[0] : undefined;
  const meaning = short ? { about: short } : {};

  if (type === 'cycle') {
    if (t.every === 'weekdays') return typeof t.time === 'string' && TIME.test(t.time) ? { ok: true, trigger: { type, every: 'weekdays', time: t.time } } : bad('time(HH:MM)이 필요하다. 말에 없으면 사용자에게 묻는다.');
    if (t.every === 'hours' && Number.isInteger(t.hours) && (t.hours as number) >= 2 && (t.hours as number) <= 12) {
      // 모델이 요일을 빠뜨려도 말에 「주말 빼고」가 있으면 담는다.
      const exceptDays = exceptDaysOf(t.exceptDays) ?? saidExceptDays(quoted);
      if (exceptDays.length >= 7) return bad('모든 요일을 뺄 수는 없다.');
      return { ok: true, trigger: { type, every: 'hours', hours: t.hours as number, ...(exceptDays.length ? { exceptDays } : {}) } };
    }
    return bad('cycle 은 every=weekdays(time) 또는 every=hours(hours 2~12)다.', t.every === 'hours' && badHours(t.hours) ? HOURS_TEXT : undefined);
  }
  if (type === 'mail') {
    const from = words(t.from, quoted);
    if (!from) return bad('from 의 낱말은 quotes 안의 2자 이상 글이어야 한다.');
    // 낱말과 같은 뜻 조건은 낱말 거르기로 충분하다.
    const names = conditionWords(from);
    const repeated = short && names.length > 0 && conditionWords([...names, short]).length === names.length;
    return { ok: true, trigger: { type, from: names, ...(repeated ? {} : meaning) } };
  }
  if (type === 'calendar') {
    const raw = words(t.words, quoted);
    if (!raw) return bad('words 는 quotes 안의 2자 이상 글이어야 한다.');
    const skip = words(t.except, quoted);
    if (!skip) return bad('except 는 quotes 안의 2자 이상 글이어야 한다.');
    // 「회식 빼고」의 회식을 words 에 넣었거나 빠뜨려도 말대로 뺀다.
    const except = skip.length > 0 ? conditionWords(skip) : saidExcept(quoted);
    const list = conditionWords(raw).filter((w) => !except.some((e) => e.includes(w) || w.includes(e)));
    const excluding = except.length ? { except } : {};
    if (t.when === 'changed') return { ok: true, trigger: { type, when: 'changed', words: list, ...excluding } };
    const minutes = t.minutes;
    return t.when === 'before' && Number.isInteger(minutes) && (minutes as number) >= 5 && (minutes as number) <= 10_080
      ? { ok: true, trigger: { type, when: 'before', minutes: minutes as number, words: list, ...excluding } }
      : bad('calendar 는 when=before(minutes 5~10080) 또는 when=changed 다.', t.when === 'before' && Number.isInteger(minutes) ? MINUTES_TEXT : undefined);
  }
  const url = typeof t.url === 'string' ? t.url.trim() : '';
  if (!url || !URL.canParse(url) || !saidUrls(said).has(url)) return bad('url 은 사용자가 직접 적은 https 주소 전체여야 한다. 없으면 사용자에게 주소를 묻는다.');
  const watch = (['price', 'stock', 'text', 'items'] as const).find((w) => w === t.watch);
  if (!watch) return bad('watch 는 price·stock·text·items 가운데 하나다.');
  const givenBelow = watch === 'price' ? t.below : undefined;
  if (givenBelow !== undefined && !(typeof givenBelow === 'number' && givenBelow > 0)) return bad('below 는 0보다 큰 수다.');
  let below = givenBelow as number | undefined;
  const givenAbove = watch === 'price' ? t.above : undefined;
  if (givenAbove !== undefined && !(typeof givenAbove === 'number' && givenAbove > 0)) return bad('above 는 0보다 큰 수다.');
  let above = givenAbove as number | undefined;
  if (below !== undefined && above !== undefined) return bad('below 와 above 는 함께 걸 수 없다. 둘 다 원하면 자동화를 둘로 따로 만든다.');
  // 「넘으면」을 아래 기준으로 옮기면 반대 때에 알린다.
  if (below !== undefined && saidAbove(quoted) === true) [above, below] = [below, undefined];
  const dropOnly = watch === 'price' && below === undefined && above === undefined && t.dropOnly === true;
  // 좌석·취소표를 말하지 않았으면 보통 재고 지켜보기다.
  const seats = watch === 'stock' && t.seats === true && SEATS_SAID.test(said.join(' '));
  return { ok: true, trigger: { type, url, watch, ...(seats ? { seats: true as const } : {}), ...(below !== undefined ? { below } : {}), ...(above !== undefined ? { above } : {}), ...(dropOnly ? { dropOnly } : {}), ...meaning } };
}

export const ALREADY_ON_FALLBACK = '이미 켜 둔 일이에요.';

const PERIOD_UNKNOWN_TEXT = '끝나는 때를 알아듣지 못했어요. 「2시간 동안」「금요일까지」처럼 말해 주세요.';

/**
 * 모델이 옮긴 끝나는 때. 사용자의 말에 없는 것은 거르고(없는 것), 말에 있는데 읽지 못하면 null.
 * 말에 있는 기한을 빼고 만들면 끝나지 않는 자동화가 된다.
 */
export function periodFrom(input: unknown, said: readonly string[], timeZone: string, now: Date): AutomationPeriod | undefined | null {
  const text = typeof input === 'string' ? input.trim() : '';
  return text && said.some((s) => s.includes(text)) ? parsePeriod(text, timeZone, now) : undefined;
}

/** 서버가 직접 말하고 차례를 끝낸다: 모델의 말이 만든 것·켠 것처럼 읽히지 않게. */
async function refuse(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall, text: string): Promise<ChatToolResult> {
  const clientId = `automation-refused:${ctx.messageId}:${createHash('sha256').update(text).digest('hex').slice(0, 8)}`;
  await postMessage(deps.db, deps.redis, { userId: ctx.userId, role: 'pickle', kind: 'text', body: { text }, clientId });
  return { call, ok: false, noticed: true, endsTurn: true, text };
}

async function make(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall, i: Record<string, unknown>, kinds: readonly AutomationKind[]): Promise<ChatToolResult> {
  const fail = (text: string): ChatToolResult => ({ call, ok: false, text, fallback: '자동화는 만들지 못했어요. 다시 말해 주세요.', partialFallback: '다른 하나는 자동화로 만들지 못했어요. 그것만 다시 말해 주세요.' });
  const said = await saidRecently(deps, ctx);
  const what = instructionOf(i.quotes, said);
  if (!what.ok) return fail(what.error);
  const found = triggerFrom(i.trigger, kinds, what.text, said);
  if (!found.ok) return found.say ? refuse(deps, ctx, call, `자동화를 만들지 못했어요. ${found.say}`) : fail(found.error);
  let trigger = found.trigger;
  const action: AutomationAction = i.action === 'task' ? 'task' : i.action === 'event_card' && trigger.type === 'mail' ? 'event_card' : 'notify';
  if (action === 'task' && callsLater(what.text)) return { call, ok: false, ...LATER_CALL_REFUSAL };
  const about = (mine: RegExp, others: RegExp) => requestText(said, i.quotes, mine, others);
  // 금액·본문·간격은 모델이 고른 quotes 가 아니라 그 부탁이 든 말에서 본다.
  const asked = trigger.type === 'mail' ? about(/메일/, OTHER_THAN_MAIL) : trigger.type === 'web' ? about(/https:/, /메일|일정/) : trigger.type === 'calendar' ? about(/일정/, /메일|https:/) : what.text;
  // 주제는 모델에게 받지 않고 사용자의 말에서 온 낱말로 정한다.
  if (trigger.type === 'mail' && action === 'notify') {
    const topics = askedTopics([...trigger.from, ...(trigger.about ? [trigger.about] : [])]);
    // 모델이 낱말을 빠뜨려도 말에 주제가 있으면 금액 조건을 말없이 버리지 않는다.
    if ((topics.length > 0 || askedTopics([asked]).length > 0) && (AMOUNT_BOUND.test(asked) || BODY_BOUND.test(asked))) return refuse(deps, ctx, call, PRIVATE_BOUND_TEXT);
    if (topics.length > 0) trigger = { ...trigger, topics };
  }
  const o = (i.options && typeof i.options === 'object' ? i.options : {}) as Record<string, unknown>;
  const onceByDefault = trigger.type === 'web' && (trigger.watch === 'stock' || (trigger.watch === 'price' && (trigger.below !== undefined || trigger.above !== undefined)));
  const options = {
    repeat: o.repeat === 'every' ? ('every' as const) : (o.repeat === 'once' && saidOnce(asked)) || onceByDefault ? ('once' as const) : ('every' as const),
    ringAtNight: o.ringAtNight === true && NIGHT.test(what.text),
  };
  const timeZone = await timeZoneOf(deps, ctx.userId);
  let period = periodFrom(o.period, said, timeZone, deps.now());
  // 모델이 끝나는 때를 빠뜨리거나 말을 바꿔 옮기면 말에서 읽는다. 끝나는 때인지 알 수 없으면 만들기 전에 묻게 한다.
  const until = period === undefined ? saidPeriod(asked) : null;
  if (until?.clear) period = parsePeriod(until.phrase, timeZone, deps.now());
  else if (until && ctx.userText.includes(until.phrase)) {
    return { call, ok: false, text: `「${until.phrase}」가 지켜보기를 끝내는 때인지 다른 뜻(받은 때 등)인지 알 수 없어 아직 만들지 않았다. 사용자에게 묻는다. 끝내는 때라고 하면 options.period 에 그 말을 옮긴다.`, fallback: `「${until.phrase}」가 그때까지만 켜 두라는 말인지 알려 주세요.` };
  }
  // 좌석·취소표는 나면 끝나고, 끝나는 때를 말하지 않았으면 정해 둔 기간만 본다.
  if (isSeatWatch(trigger)) {
    options.repeat = 'once';
    period ??= { forMs: SEATS_FOR_MS };
  }
  if (period === null) return refuse(deps, ctx, call, `자동화를 만들지 못했어요. ${PERIOD_UNKNOWN_TEXT}`);
  if (period && 'at' in period && Date.parse(period.at) <= deps.now().getTime()) return refuse(deps, ctx, call, `자동화를 만들지 못했어요. ${pastText(period.at, timeZone, deps.now())}`);
  if (trigger.type === 'mail' && action !== 'event_card' && NEEDS_MAIL_TEXT.test(what.text)) return fail(NEEDS_MAIL_ERROR);
  // 기준을 버린 「바뀌면」·글 지켜보기는 다른 때에 알린다.
  if (trigger.type === 'web' && trigger.below === undefined && trigger.above === undefined && !trigger.dropOnly && (trigger.watch === 'text' || trigger.watch === 'price') && AMOUNT_BOUND.test(asked)) {
    return fail('금액 기준은 watch=price 의 below(아래로 내려가면)나 above(위로 올라가면)에 넣는다. 글 지켜보기로 바꿔 만들지 않는다.');
  }
  const saidEveryMs = saidInterval(asked);
  // 메일·일정·페이지는 조건에서 짓는 이름이 읽기 좋다.
  const named = trigger.type === 'cycle' && !ctx.marks?.tainted ? spokenTitle(i.title, what.text, trigger) : undefined;
  const request = { instruction: what.text, ...(named ? { spokenTitle: named } : {}), trigger, action, options, ...(period ? { period } : {}), ...(saidEveryMs ? { saidEveryMs } : {}), ...ctx.marks };
  const provider = await missingConnection(deps.db, ctx.userId, trigger, action);
  if (provider) {
    await offerConnectCard(deps, { userId: ctx.userId, messageId: ctx.messageId, provider, automation: { ...request, until: new Date(deps.now().getTime() + PENDING_KEEP_MS).toISOString() }, card: CARD[provider] });
    return { call, ok: true, noticed: true, endsTurn: true, text: '연결이 없어 자동화를 아직 만들지 않고 연결 카드를 띄웠다. 연결하면 서버가 만든다.' };
  }
  if (await sameAutomation(deps, ctx.userId, request)) return { call, ok: true, text: `같은 자동화가 이미 있어 새로 만들지 않았다.${period ? ' 끝나는 때는 update_automation 의 period 로 바꾼다.' : ''}`, fallback: ALREADY_ON_FALLBACK };

  // 주제 없이 켜 둔 같은 부탁은 결제·병원 메일을 알리지 않는다. 둘이 함께 알리지 않게 새것으로 바꾼다.
  for (const old of await withoutTopics(deps, ctx.userId, request)) await removeAutomation(deps.db, deps.redis, { userId: ctx.userId, id: old.id }, deps.now());
  const made = await createAndAnnounce(deps, { userId: ctx.userId, ...request });
  const computer = trigger.type === 'cycle' && action === 'task' ? '\n컴퓨터 사용 횟수는 필요하면 말풍선이 말한다. 횟수 한도를 말하지 않는다.' : '';
  const every = isSeatWatch(trigger) ? `${everyText(seatEveryMs('fetch'))}마다 확인` : checkEveryText(trigger.type);
  // 「주말 빼고」를 담지 못했는데 담았다고 말하지 않게, 도는 날을 적어 준다.
  const everyDay = trigger.type === 'cycle' && trigger.every !== 'weekdays' && !trigger.exceptDays ? ' (매일, 주말에도)' : trigger.type === 'web' ? ' (주말에도 확인)' : '';
  return { call, ok: true, noticed: true, text: `${JSON.stringify({ ok: true, id: made.id, on: `${conditionText(made, await timeZoneOf(deps, ctx.userId), deps.now())}${everyDay}`, ...(every ? { checks: every } : {}), ...(options.repeat === 'once' ? { repeat: 'once' } : {}) })}\n${MADE_TEXT}${computer}` };
}

type Patch = Omit<AutomationUpdate, 'userId' | 'id' | 'version' | 'period'>;

const SWITCH_UNKNOWN_TEXT = '언제 켜거나 끌지 알아듣지 못했어요. 「내일 아침 9시에」「3일 동안」처럼 말해 주세요.';
const SWITCH_REPEAT_TEXT = '정한 때에 켜고 끄는 것은 한 번만 돼요. 날마다 되풀이해서는 못 해요.';
/** 「매일 밤」「밤마다」「밤에는 꺼」. 「오늘 밤에는」은 한 번이다. */
const SWITCH_REPEATED = /매일|매주|매달|날마다|(새벽|아침|저녁|밤|주말|요일)마다|(?<!(오늘|내일|모레) )(?<![가-힣])(새벽|아침|낮|저녁|밤)(에는|엔)/;

/** 다시 켜거나 멈출 때. 모델이 옮긴 말이 없으면 가장 최근 말에서 읽는다. */
function switchFrom(i: Record<string, unknown>, userText: string, timeZone: string, now: Date): { resumeAt?: Date; pauseAt?: Date } | { refused: string } {
  const given = (key: 'resumeAt' | 'pauseAt') => {
    const text = typeof i[key] === 'string' ? (i[key] as string).trim() : '';
    return text && userText.includes(text) ? text : undefined;
  };
  let phrases = { resumeAt: given('resumeAt'), pauseAt: given('pauseAt') };
  if (!phrases.resumeAt && !phrases.pauseAt) phrases = { resumeAt: undefined, pauseAt: undefined, ...saidSwitch(userText) };
  const out: { resumeAt?: Date; pauseAt?: Date } = {};
  for (const key of ['resumeAt', 'pauseAt'] as const) {
    const phrase = phrases[key];
    if (!phrase) continue;
    // 옮긴 조각에서 「매일」이 빠져도 말에 있으면 되풀이다.
    if (SWITCH_REPEATED.test(userText)) return { refused: SWITCH_REPEAT_TEXT };
    const at = parseSwitchAt(phrase, timeZone, now);
    if (!at) return { refused: SWITCH_UNKNOWN_TEXT };
    out[key] = at;
  }
  return out;
}

const NOT_SAID = (key: string) => `${key} 의 낱말은 사용자의 말에 있거나 지금 조건에 있는 2자 이상 글이어야 한다.`;

/** 대화에서만 고치는 조건. 새 낱말은 사용자의 말에 있어야 하고, 지금 있는 것은 그대로 남길 수 있다. */
async function editFrom(
  deps: FeatureDeps,
  ctx: ChatToolContext,
  row: AutomationRecord,
  i: Record<string, unknown>,
): Promise<{ edit?: TriggerEdit; repeat?: 'once' | 'every'; ringAtNight?: boolean } | { error: string } | { refused: string }> {
  const trigger = triggerOf(row);
  const options = optionsOf(row);
  const said = ['from', 'words', 'except'].some((k) => i[k] !== undefined) ? (await saidRecently(deps, ctx)).join('\n') : '';
  const edit: TriggerEdit = {};
  const list = (value: unknown, now: readonly string[]): string[] | null => {
    if (!Array.isArray(value) || value.length > 10) return null;
    const next = value.map((w) => (typeof w === 'string' ? w.trim() : ''));
    return next.every((w) => now.includes(w) || ([...w].length >= 2 && said.includes(w))) ? [...new Set(conditionWords(next))] : null;
  };
  const differs = (a: readonly unknown[], b: readonly unknown[]) => a.length !== b.length || a.some((x) => !b.includes(x));
  const take = (key: 'from' | 'words' | 'except', given: unknown, now: readonly string[]): { error: string } | { refused: string } | null => {
    if (given === undefined) return null;
    const next = list(given, now);
    if (!next) return { error: NOT_SAID(key) };
    // 모델이 빈 배열을 채워 보낸 것으로 조건을 지우지 않는다.
    if (next.length === 0 && now.length > 0 && !saidAll(ctx.userText) && !(key === 'except' && /빼지|포함|넣|다시|도 (알려|받|봐)/.test(ctx.userText))) return null;
    if (differs(next, now)) edit[key] = next;
    return null;
  };

  if (trigger.type === 'mail') {
    const bad = take('from', i.from ?? i.words, trigger.from);
    if (bad) return bad;
    if (edit.from && row.action === 'notify') {
      const topics = askedTopics([...edit.from, ...(trigger.about ? [trigger.about] : [])]);
      if ((topics.length > 0 || askedTopics([ctx.userText]).length > 0) && (AMOUNT_BOUND.test(ctx.userText) || BODY_BOUND.test(ctx.userText))) return { refused: '결제·병원 메일은 보낸이와 제목만 보고 알려서 금액이나 본문 조건은 걸 수 없어요.' };
      if (differs(topics, trigger.topics ?? [])) edit.topics = topics;
    }
  }
  if (trigger.type === 'calendar') {
    // 모델이 뺄 낱말을 새로 줬으면 그것을 따른다.
    const fresh = Array.isArray(i.except) && i.except.some((w) => typeof w === 'string' && !(trigger.except ?? []).includes(w) && ctx.userText.includes(w));
    const excluded = fresh ? [] : saidExcept(ctx.userText);
    let except = i.except;
    let wanted = i.words;
    // 「회식은 빼」를 words 에 넣었거나 except 를 빠뜨려도 말대로 뺀다.
    if (excluded.length > 0) {
      const given = Array.isArray(except) ? (except as unknown[]) : [];
      except = [...new Set([...(trigger.except ?? []), ...given, ...excluded])];
      if (Array.isArray(wanted)) wanted = wanted.filter((w) => !excluded.includes(w as string));
    }
    const bad = take('words', wanted, trigger.words) ?? take('except', except, trigger.except ?? []);
    if (bad) return bad;
    // 빼기로 한 낱말은 찾는 낱말에서도 뺀다.
    const words = edit.words ?? trigger.words;
    const kept = words.filter((w) => !(edit.except ?? []).includes(w));
    if (kept.length !== words.length) edit.words = kept;
    if (typeof i.minutes === 'number' && trigger.when === 'before' && i.minutes !== trigger.minutes) {
      if (!Number.isInteger(i.minutes) || i.minutes < 5 || i.minutes > 10_080) return { refused: MINUTES_TEXT };
      edit.minutes = i.minutes;
    }
  }
  if (trigger.type === 'cycle' && trigger.every === 'hours') {
    const given = exceptDaysOf(i.exceptDays) ?? (saidExceptDays(ctx.userText).length ? saidExceptDays(ctx.userText) : undefined);
    if (given) {
      if (given.length >= 7) return { error: '모든 요일을 뺄 수는 없다.' };
      const now = trigger.exceptDays ?? [];
      if (differs(given, now) && (given.length > 0 || /주말|요일|매일|날마다/.test(ctx.userText))) edit.exceptDays = given;
    }
  }
  // 말에 없는데 모델이 채워 보낸 밤 알림·반복은 바꾸지 않는다.
  const ringAtNight = typeof i.ringAtNight === 'boolean' && i.ringAtNight !== options.ringAtNight && NIGHT.test(ctx.userText) ? i.ringAtNight : undefined;
  const repeat = (i.repeat === 'once' && saidOnce(ctx.userText)) || (i.repeat === 'every' && saidEvery(ctx.userText)) ? (i.repeat as 'once' | 'every') : undefined;
  return { ...(Object.keys(edit).length ? { edit } : {}), ...(repeat && repeat !== options.repeat ? { repeat } : {}), ...(ringAtNight !== undefined ? { ringAtNight } : {}) };
}

const STOP_SAID = /꺼|끄|멈|중지|정지|쉬/;

async function runOne(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall, kinds: readonly AutomationKind[]): Promise<ChatToolResult> {
  const i = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
  const fail = (text: string): ChatToolResult => ({ call, ok: false, text, fallback: '자동화는 바꾸지 못했어요. 다시 말해 주세요.' });
  // 다시 켜기·고치기에서 거절되면 그 자동화의 것을 적어 둔다.
  let changing: { row: AutomationRecord; patch: Patch } | undefined;
  try {
    if (call.name === CREATE_AUTOMATION) return await make(deps, ctx, call, i, kinds);
    const quote = typeof i.quote === 'string' ? i.quote.trim() : '';
    if (!quote || !ctx.userText.includes(quote)) return fail(QUOTE_MISMATCH_TEXT);
    // 모델이 낸 id 는 내 자동화 가운데서만 고른다.
    const row = (await listAutomations(deps.db, ctx.userId)).find((a) => a.id === i.id);
    if (!row) return fail(ERRORS.not_found);
    const mine = { userId: ctx.userId, id: row.id };
    if (call.name === DELETE_AUTOMATION) {
      await removeAutomation(deps.db, deps.redis, mine, deps.now());
      return { call, ok: true, text: JSON.stringify({ ok: true, deleted: row.title }), fallback: '자동화를 지웠어요.' };
    }
    const patch: Patch = {};
    if (i.state === 'on' || i.state === 'paused') patch.state = i.state;
    if (i.quotes !== undefined) {
      const what = instructionOf(i.quotes, await saidRecently(deps, ctx));
      if (!what.ok) return fail(what.error);
      if (triggerOf(row).type === 'mail' && row.action === 'task' && NEEDS_MAIL_TEXT.test(what.text)) return fail(NEEDS_MAIL_ERROR);
      if (row.action === 'task' && callsLater(what.text)) return { call, ok: false, ...LATER_CALL_REFUSAL };
      patch.instruction = what.text;
    }
    if (typeof i.time === 'string') patch.cycle = { time: i.time };
    else if (typeof i.hours === 'number') patch.cycle = { hours: i.hours };
    if (typeof i.below === 'number') patch.below = i.below;
    if (typeof i.above === 'number') patch.above = i.above;
    if (patch.below !== undefined && patch.above !== undefined) return fail('below 와 above 는 함께 걸 수 없다. 둘 다 원하면 자동화를 둘로 따로 둔다.');
    if (patch.below !== undefined && saidAbove(ctx.userText) === true) [patch.above, patch.below] = [patch.below, undefined];
    const timeZone = await timeZoneOf(deps, ctx.userId);
    const switching = switchFrom(i, ctx.userText, timeZone, deps.now());
    if ('refused' in switching) return refuse(deps, ctx, call, `바꾸지 못했어요. ${switching.refused}`);
    // 기한은 가장 최근 말에 있는 것만 받는다.
    let period = i.noEnd === true ? null : periodFrom(i.period, [ctx.userText], timeZone, deps.now());
    // 「3일 동안 꺼 둬」의 기간은 끝나는 때가 아니다.
    if (switching.resumeAt && period !== null) period = undefined;
    if (i.noEnd !== true && period === null) return refuse(deps, ctx, call, `바꾸지 못했어요. ${PERIOD_UNKNOWN_TEXT}`);
    if (period && 'at' in period && Date.parse(period.at) <= deps.now().getTime()) return refuse(deps, ctx, call, `바꾸지 못했어요. ${pastText(period.at, timeZone, deps.now())}`);
    const trigger = triggerOf(row);
    let note = '';
    if (switching.resumeAt) {
      // 때를 정해 다시 켜는 것은 지금 켜지 않는다. 켜진 것은 지금 멈추라는 말이 있어야 한다.
      if (patch.state === 'on') delete patch.state;
      // 「6시에 끄고 내일 다시 켜」는 둘을 함께 정한다. 멈출 때는 앞에서 정해 둔 것일 수도 있다.
      const pauseAt = switching.pauseAt?.toISOString() ?? optionsOf(row).pauseAt;
      const pausesFirst = !!pauseAt && Date.parse(pauseAt) < switching.resumeAt.getTime();
      // 정해 둔 멈출 때가 있으면, 멈추라는 말이 없는 「다시 켜 줘」로 지금 멈추지 않는다.
      if (row.state === 'on' && pausesFirst && !STOP_SAID.test(ctx.userText)) delete patch.state;
      if (row.state === 'on' && patch.state !== 'paused' && !pausesFirst) return refuse(deps, ctx, call, '바꾸지 못했어요. 지금은 켜져 있어요. 멈췄다가 그때 다시 켤지 말해 주세요.');
      const ends = optionsOf(row).endsAt;
      if (ends && Date.parse(ends) <= switching.resumeAt.getTime()) note = '\n끝나는 때가 그보다 앞이라 다시 켜지 않아요.';
      else patch.resumeAt = switching.resumeAt;
    }
    if (switching.pauseAt) {
      if (patch.state === 'paused') delete patch.state;
      // 다시 켤 때가 정해져 있으면 그 뒤에 멈출 때를 더할 수 있다.
      const { resumeAt } = optionsOf(row);
      if (row.state !== 'on' && !(resumeAt && Date.parse(resumeAt) < switching.pauseAt.getTime())) return refuse(deps, ctx, call, '바꾸지 못했어요. 이미 멈춰 있어요.');
      patch.pauseAt = switching.pauseAt;
    }
    const edit = await editFrom(deps, ctx, row, i);
    if ('error' in edit) return fail(edit.error);
    if ('refused' in edit) return refuse(deps, ctx, call, `바꾸지 못했어요. ${edit.refused}`);
    if (edit.edit) patch.edit = edit.edit;
    if (edit.repeat) patch.repeat = edit.repeat;
    if (edit.ringAtNight !== undefined) patch.ringAtNight = edit.ringAtNight;
    // 쓰이지 않는 할 일 글은 바꾸지 않고, 함께 온 조건만 고친다.
    if (patch.instruction !== undefined && !usesInstruction(trigger.type, row.action)) {
      delete patch.instruction;
      if (Object.keys(patch).length === 0 && period === undefined) return refuse(deps, ctx, call, `바꾸지 못했어요. ${UNUSED_INSTRUCTION_TEXT}`);
    }
    // 「9시 말고 10시」처럼 주기를 고치는 말은 글로 넣지 않는다.
    if (patch.instruction !== undefined && patch.cycle && trigger.type === 'cycle' && addsOtherSchedule({ ...trigger, ...patch.cycle } as typeof trigger, row.instruction, patch.instruction)) delete patch.instruction;
    if (Object.keys(patch).length === 0 && period === undefined) {
      if (note) return refuse(deps, ctx, call, note.trim());
      return fail('바꿀 것이 없다. state·resumeAt·pauseAt·quotes·time·hours·exceptDays·from·words·except·minutes·ringAtNight·repeat·below·above·period·noEnd 가운데 하나를 준다.');
    }
    if (patch.cycle && 'hours' in patch.cycle && badHours(patch.cycle.hours)) return refuse(deps, ctx, call, `바꾸지 못했어요. ${HOURS_TEXT}`);
    changing = { row, patch };
    const saved = await updateAutomation(deps.db, deps.redis, { ...mine, ...patch, ...(period !== undefined ? { period } : {}), requireChange: true }, deps.now());
    const condition = conditionText(saved, timeZone, deps.now());
    if (note) return refuse(deps, ctx, call, `${patch.state === 'paused' ? '자동화를 멈췄어요.' : '자동화를 고쳤어요.'}${note}`);
    return {
      call,
      ok: true,
      text: JSON.stringify({ ok: true, title: saved.title, state: saved.state, condition, ringAtNight: optionsOf(saved).ringAtNight, repeat: optionsOf(saved).repeat }),
      fallback: patch.resumeAt || patch.pauseAt ? `알겠어요: ${condition}` : patch.state === 'paused' ? '자동화를 멈췄어요.' : '자동화를 고쳤어요.',
    };
  } catch (e) {
    if (!(e instanceof ScheduleError)) throw e;
    if (e.code !== 'limit' && e.code !== 'disconnected' && !e.said) return fail(ERRORS[e.code]);
    const what = !changing ? '자동화를 만들지 못했어요.' : changing.patch.state === 'on' ? '다시 켜지 못했어요.' : '바꾸지 못했어요.';
    const out = await refuse(deps, ctx, call, `${what} ${e.message}`);
    if (e.code === 'disconnected' && changing) {
      const provider = await missingConnection(deps.db, ctx.userId, triggerOf(changing.row), changing.row.action);
      if (provider) await offerConnectCard(deps, { userId: ctx.userId, messageId: ctx.messageId, provider, card: CARD[provider] });
    }
    return out;
  }
}

function subjectOf(call: AgentCall, userText: string): Subject {
  const i = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
  if (call.name !== CREATE_AUTOMATION) return { op: call.name, tool: 'automation', words: typeof i.id === 'string' ? [i.id] : [], quotes: null };
  const t = (i.trigger && typeof i.trigger === 'object' ? i.trigger : {}) as Record<string, unknown>;
  const words = [t.from, t.words, t.about, t.url].flat().filter((w): w is string => typeof w === 'string' && w.trim() !== '');
  return { op: 'create', tool: `automation:${String(t.type)}`, words, quotes: saidQuotes(i.quotes, userText) };
}

/** 어느 시각으로 봤는지 말한다. */
function pastText(at: string, timeZone: string, now: Date): string {
  const when = endsText(new Date(at), timeZone, now).replace(/까지$/, '');
  return `끝나는 때(${when.includes('일') ? when : `오늘 ${when}`})가 이미 지났어요. 언제까지 볼지 다시 말해 주세요.`;
}

const listedLine = (a: AutomationRecord, timeZone: string, now: Date): string => `[자동화 ${a.id}] 「${a.title}」 · ${conditionText(a, timeZone, now)}${a.state === 'paused' ? ' · 멈춤' : ''}`;

export async function automationChatTools(deps: FeatureDeps, ctx: ChatToolContext, kinds: readonly AutomationKind[]): Promise<ChatTools | null> {
  // 사용자의 말이 없는 차례(통화·둘러보기)에는 주지 않는다.
  if (!ctx.userText) return null;
  const rows = await listAutomations(deps.db, ctx.userId);
  const timeZone = rows.length > 0 ? await timeZoneOf(deps, ctx.userId) : '';
  return {
    tools: automationToolSet({ kinds, existing: rows.length > 0 }),
    plain: rows.length === 0,
    guides: [
      AUTOMATION_GUIDE,
      ...(rows.length > 0 ? ['- 지금 있는 자동화:', ...rows.map((a) => listedLine(a, timeZone, deps.now()))] : ['- 지금 있는 자동화: 없음']),
    ],
    marks: rows.reduce(joinMarks, NO_MARKS),
    async run(calls) {
      const out: ChatToolResult[] = [];
      for (const call of calls) out.push({ ...(await runOne(deps, ctx, call, kinds)), about: subjectOf(call, ctx.userText) });
      return out;
    },
  };
}
