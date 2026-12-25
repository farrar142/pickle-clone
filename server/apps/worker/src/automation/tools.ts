// 대화의 자동화 도구(명세 11 §4). 모델이 낸 조건은 사용자의 말에 있는 것만 받는다.
import { createHash } from 'node:crypto';
import { AUTOMATION_GUIDE, automationToolSet, CREATE_AUTOMATION, DELETE_AUTOMATION, type AgentCall, type AutomationKind } from '@pickle/agent';
import {
  conditionText,
  listAutomations,
  missingConnection,
  optionsOf,
  postMessage,
  publishEnvelope,
  removeAutomation,
  ScheduleError,
  triggerOf,
  UNUSED_INSTRUCTION_TEXT,
  PAST_PERIOD_TEXT,
  updateAutomation,
  type AutomationRecord,
  type ScheduleErrorCode,
} from '@pickle/events';
import { addsOtherSchedule, checkEveryText, parsePeriod, usesInstruction, type AutomationAction, type AutomationPatch, type AutomationPeriod, type AutomationTrigger, type ConnectProvider } from '@pickle/protocol';
import { CARD } from '../connect/link.js';
import { createConnectCardTx } from '../connect/reconnect.js';
import type { ChatTools, ChatToolContext, ChatToolResult, FeatureDeps } from '../feature.js';
import { joinMarks, NO_MARKS } from '../marks.js';
import { createAndAnnounce, PENDING_KEEP_MS, sameAutomation, timeZoneOf, type PendingAutomation } from './made.js';
import { instructionOf, saidRecently } from '../schedule/tools.js';
import { NOTICE_SENT_TEXT, QUOTE_MISMATCH_TEXT } from '../settings.js';

const NIGHT = /밤|새벽|자는|잠|언제든|아무\s?때|몇\s?시든|시간\s?(상관|관계)/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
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
  const meaning = about ? { about } : {};

  if (type === 'cycle') {
    if (t.every === 'weekdays') return typeof t.time === 'string' && TIME.test(t.time) ? { ok: true, trigger: { type, every: 'weekdays', time: t.time } } : bad('time(HH:MM)이 필요하다. 말에 없으면 사용자에게 묻는다.');
    if (t.every === 'hours' && Number.isInteger(t.hours) && (t.hours as number) >= 2 && (t.hours as number) <= 12) return { ok: true, trigger: { type, every: 'hours', hours: t.hours as number } };
    return bad('cycle 은 every=weekdays(time) 또는 every=hours(hours 2~12)다.', t.every === 'hours' && badHours(t.hours) ? HOURS_TEXT : undefined);
  }
  if (type === 'mail') {
    const from = words(t.from, quoted);
    return from ? { ok: true, trigger: { type, from, ...meaning } } : bad('from 의 낱말은 quotes 안의 2자 이상 글이어야 한다.');
  }
  if (type === 'calendar') {
    const list = words(t.words, quoted);
    if (!list) return bad('words 는 quotes 안의 2자 이상 글이어야 한다.');
    if (t.when === 'changed') return { ok: true, trigger: { type, when: 'changed', words: list } };
    const minutes = t.minutes;
    return t.when === 'before' && Number.isInteger(minutes) && (minutes as number) >= 5 && (minutes as number) <= 10_080
      ? { ok: true, trigger: { type, when: 'before', minutes: minutes as number, words: list } }
      : bad('calendar 는 when=before(minutes 5~10080) 또는 when=changed 다.', t.when === 'before' && Number.isInteger(minutes) ? MINUTES_TEXT : undefined);
  }
  const url = typeof t.url === 'string' ? t.url.trim() : '';
  if (!url || !URL.canParse(url) || !saidUrls(said).has(url)) return bad('url 은 사용자가 직접 적은 https 주소 전체여야 한다. 없으면 사용자에게 주소를 묻는다.');
  const watch = (['price', 'stock', 'text', 'items'] as const).find((w) => w === t.watch);
  if (!watch) return bad('watch 는 price·stock·text·items 가운데 하나다.');
  const below = watch === 'price' && t.below !== undefined ? t.below : undefined;
  if (below !== undefined && !(typeof below === 'number' && below > 0)) return bad('below 는 0보다 큰 수다.');
  const dropOnly = watch === 'price' && below === undefined && t.dropOnly === true;
  return { ok: true, trigger: { type, url, watch, ...(below !== undefined ? { below } : {}), ...(dropOnly ? { dropOnly } : {}), ...meaning } };
}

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

async function connectCard(deps: FeatureDeps, userId: string, provider: ConnectProvider, automation?: PendingAutomation): Promise<void> {
  const envs = await deps.db.transaction((tx) => createConnectCardTx(tx, { userId, payload: { provider, ...(automation ? { automation } : {}) }, ...CARD[provider] }));
  for (const env of envs) await publishEnvelope(deps.redis, userId, env);
}

async function make(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall, i: Record<string, unknown>, kinds: readonly AutomationKind[]): Promise<ChatToolResult> {
  const fail = (text: string): ChatToolResult => ({ call, ok: false, text, fallback: '자동화는 만들지 못했어요. 다시 말해 주세요.' });
  const said = await saidRecently(deps, ctx);
  const what = instructionOf(i.quotes, said);
  if (!what.ok) return fail(what.error);
  const found = triggerFrom(i.trigger, kinds, what.text, said);
  if (!found.ok) return found.say ? refuse(deps, ctx, call, `자동화를 만들지 못했어요. ${found.say}`) : fail(found.error);
  const trigger = found.trigger;
  const action: AutomationAction = i.action === 'task' ? 'task' : i.action === 'event_card' && trigger.type === 'mail' ? 'event_card' : 'notify';
  const o = (i.options && typeof i.options === 'object' ? i.options : {}) as Record<string, unknown>;
  const onceByDefault = trigger.type === 'web' && (trigger.watch === 'stock' || (trigger.watch === 'price' && trigger.below !== undefined));
  const options = {
    repeat: o.repeat === 'once' || o.repeat === 'every' ? (o.repeat as 'once' | 'every') : onceByDefault ? ('once' as const) : ('every' as const),
    ringAtNight: o.ringAtNight === true && NIGHT.test(what.text),
  };
  const period = periodFrom(o.period, said, await timeZoneOf(deps, ctx.userId), deps.now());
  if (period === null) return refuse(deps, ctx, call, `자동화를 만들지 못했어요. ${PERIOD_UNKNOWN_TEXT}`);
  if (period && 'at' in period && Date.parse(period.at) <= deps.now().getTime()) return refuse(deps, ctx, call, `자동화를 만들지 못했어요. ${PAST_PERIOD_TEXT}`);
  const request = { instruction: what.text, trigger, action, options, ...(period ? { period } : {}), ...ctx.marks };
  const provider = await missingConnection(deps.db, ctx.userId, trigger, action);
  if (provider) {
    await connectCard(deps, ctx.userId, provider, { ...request, until: new Date(deps.now().getTime() + PENDING_KEEP_MS).toISOString() });
    return { call, ok: true, noticed: true, endsTurn: true, text: '연결이 없어 자동화를 아직 만들지 않고 연결 카드를 띄웠다. 연결하면 서버가 만든다.' };
  }
  if (await sameAutomation(deps, ctx.userId, request)) return { call, ok: true, text: `같은 자동화가 이미 있어 새로 만들지 않았다.${period ? ' 끝나는 때는 update_automation 의 period 로 바꾼다.' : ''}`, fallback: '이미 켜 둔 일이에요.' };

  const made = await createAndAnnounce(deps, { userId: ctx.userId, ...request });
  const computer = trigger.type === 'cycle' && action === 'task' ? '\n컴퓨터를 쓰는 작업은 예약한 작업과 합쳐 하루 5번까지라는 것을 알린다.' : '';
  const every = checkEveryText(trigger.type);
  return { call, ok: true, noticed: true, text: `${JSON.stringify({ ok: true, id: made.id, ...(every ? { checks: every } : {}) })}\n${NOTICE_SENT_TEXT}${computer}` };
}

async function runOne(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall, kinds: readonly AutomationKind[]): Promise<ChatToolResult> {
  const i = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
  const fail = (text: string): ChatToolResult => ({ call, ok: false, text, fallback: '자동화는 바꾸지 못했어요. 다시 말해 주세요.' });
  // 다시 켜기·고치기에서 거절되면 그 자동화의 것을 적어 둔다.
  let changing: { row: AutomationRecord; patch: Omit<AutomationPatch, 'version'> } | undefined;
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
    const patch: Omit<AutomationPatch, 'version'> = {};
    if (i.state === 'on' || i.state === 'paused') patch.state = i.state;
    if (i.quotes !== undefined) {
      const what = instructionOf(i.quotes, await saidRecently(deps, ctx));
      if (!what.ok) return fail(what.error);
      patch.instruction = what.text;
    }
    if (typeof i.time === 'string') patch.cycle = { time: i.time };
    else if (typeof i.hours === 'number') patch.cycle = { hours: i.hours };
    if (typeof i.below === 'number') patch.below = i.below;
    const timeZone = await timeZoneOf(deps, ctx.userId);
    // 기한은 가장 최근 말에 있는 것만 받는다.
    const period = i.noEnd === true ? null : periodFrom(i.period, [ctx.userText], timeZone, deps.now());
    if (i.noEnd !== true && period === null) return refuse(deps, ctx, call, `바꾸지 못했어요. ${PERIOD_UNKNOWN_TEXT}`);
    const trigger = triggerOf(row);
    // 쓰이지 않는 할 일 글은 바꾸지 않고, 함께 온 조건만 고친다.
    if (patch.instruction !== undefined && !usesInstruction(trigger.type, row.action)) {
      delete patch.instruction;
      if (Object.keys(patch).length === 0 && period === undefined) return refuse(deps, ctx, call, `바꾸지 못했어요. ${UNUSED_INSTRUCTION_TEXT}`);
    }
    // 「9시 말고 10시」처럼 주기를 고치는 말은 글로 넣지 않는다.
    if (patch.instruction !== undefined && patch.cycle && trigger.type === 'cycle' && addsOtherSchedule({ ...trigger, ...patch.cycle } as typeof trigger, row.instruction, patch.instruction)) delete patch.instruction;
    if (Object.keys(patch).length === 0 && period === undefined) return fail('바꿀 것이 없다. state·quotes·time·hours·below·period·noEnd 가운데 하나를 준다.');
    if (patch.cycle && 'hours' in patch.cycle && badHours(patch.cycle.hours)) return refuse(deps, ctx, call, `바꾸지 못했어요. ${HOURS_TEXT}`);
    changing = { row, patch };
    const saved = await updateAutomation(deps.db, deps.redis, { ...mine, ...patch, ...(period !== undefined ? { period } : {}) }, deps.now());
    return {
      call,
      ok: true,
      text: JSON.stringify({ ok: true, title: saved.title, state: saved.state, condition: conditionText(saved, timeZone, deps.now()), ringAtNight: optionsOf(saved).ringAtNight }),
      fallback: patch.state === 'paused' ? '자동화를 멈췄어요.' : '자동화를 고쳤어요.',
    };
  } catch (e) {
    if (!(e instanceof ScheduleError)) throw e;
    if (e.code !== 'limit' && e.code !== 'disconnected' && !e.said) return fail(ERRORS[e.code]);
    const what = !changing ? '자동화를 만들지 못했어요.' : changing.patch.state === 'on' ? '다시 켜지 못했어요.' : '바꾸지 못했어요.';
    const out = await refuse(deps, ctx, call, `${what} ${e.message}`);
    if (e.code === 'disconnected' && changing) {
      const provider = await missingConnection(deps.db, ctx.userId, triggerOf(changing.row), changing.row.action);
      if (provider) await connectCard(deps, ctx.userId, provider);
    }
    return out;
  }
}

const listedLine = (a: AutomationRecord, timeZone: string, now: Date): string => `[자동화 ${a.id}] 「${a.title}」 · ${conditionText(a, timeZone, now)}${a.state === 'paused' ? ' · 멈춤' : ''}`;

export async function automationChatTools(deps: FeatureDeps, ctx: ChatToolContext, kinds: readonly AutomationKind[]): Promise<ChatTools | null> {
  // 사용자의 말이 없는 차례(통화·둘러보기)에는 주지 않는다.
  if (!ctx.userText) return null;
  const rows = await listAutomations(deps.db, ctx.userId);
  const timeZone = rows.length > 0 ? await timeZoneOf(deps, ctx.userId) : '';
  return {
    tools: automationToolSet({ kinds, existing: rows.length > 0 }),
    guides: [AUTOMATION_GUIDE, ...(rows.length > 0 ? ['- 지금 있는 자동화:', ...rows.map((a) => listedLine(a, timeZone, deps.now()))] : [])],
    marks: rows.reduce(joinMarks, NO_MARKS),
    async run(calls) {
      const out: ChatToolResult[] = [];
      for (const call of calls) out.push(await runOne(deps, ctx, call, kinds));
      return out;
    },
  };
}
