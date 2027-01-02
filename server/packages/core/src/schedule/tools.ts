import { and, asc, desc, eq, isNull, lte, ne, notLike, or, sql } from 'drizzle-orm';
import { CREATE_SCHEDULE, DELETE_SCHEDULE, FOLLOW_UP, FOLLOW_UP_GUIDE, followUpToolSet, PAUSE_SCHEDULE, REMIND_LATER, SCHEDULE_GUIDE, scheduleToolSet, type AgentCall } from '@pickle/agent';
import { messages, schedules, tasks, notRewound } from '@pickle/db';
import { createSchedule, INSTRUCTION_MAX, postMessage, removeSchedule, ruleText, ScheduleError, shownOf, whenText, SCHEDULE_LIMITS, updateSchedule, type NewSchedule, type ScheduleErrorCode, type ScheduleRow } from '@pickle/events';
import { briefingLeadMs, DEFAULT_TIME_ZONE, firstNextAt, parseScheduleRule, quotableText, spokenTitle, wallTime, withoutWhen, type ScheduleRule } from '@pickle/protocol';
import type { ChatToolContext, ChatToolResult, FeatureDeps, TaskContext, TaskTools, WorkerFeature } from '../base/feature.js';
import { isOff, proactiveOf } from '../base/proactive.js';
import { saidQuotes, type Subject } from '../base/retried.js';
import { joinMarks, markColumns, markUpdate, NO_MARKS, type Marks } from '../base/marks.js';
import { callsLater, LATER_CALL_REFUSAL } from '../base/contactGate.js';
import { onlyOneRequest } from '../base/oneRequest.js';
import { storedCallOf } from './storedCall.js';
import { NOTICE_SENT_TEXT, QUOTE_MISMATCH_TEXT } from '../base/settings.js';
import { timeZoneOf } from '../base/timeZone.js';

// 대화의 예약 도구(#479, 명세 06 §4).

/** `quotes` 를 찾는 사용자 말의 수. 시각을 되묻고 받은 답에서 앞의 부탁을 옮길 수 있어야 한다. */
const RECENT_SAID = 5;
const QUOTE_MIN = 4;
const LISTED = 20;
/** 알려 달라는 말. 이 말 하나면 예약 안내가 답이다. */
const ASKS_NOTIFY = /(?:알려|깨워|말해)\s?(?:줘|줄래|주세요)|\b(?:remind|wake) me\b|教えて|知らせて|起こして|リマインド/i;

export { ruleText, whenText };

/** 다음에 사용자에게 닿는 때. 브리핑의 `next_at` 은 준비를 시작하는 때다. */
const arrivesAt = (s: ScheduleRow): Date | null => (s.nextAt && s.kind === 'briefing' ? new Date(s.nextAt.getTime() + briefingLeadMs(s.userId)) : s.nextAt);

/**
 * 조각마다 사용자 말 하나의 부분 문자열이어야 한다. 말한 순서대로 잇는다. 틀리면 모델에 돌려줄 까닭.
 */
export function instructionOf(input: unknown, said: readonly string[]): { ok: true; text: string } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  const list = Array.isArray(input) ? [...new Set(input.map((q) => (typeof q === 'string' ? q.trim() : '')))] : [];
  if (list.length < 1 || list.length > 3 || list.some((q) => [...q].length < QUOTE_MIN)) return bad(`quotes 는 1~3개, 조각마다 ${QUOTE_MIN}자 이상이다. 무엇을 할지 말에 없으면 사용자에게 묻는다.`);
  const found = list.map((q) => {
    const message = said.findIndex((s) => s.includes(q));
    return { q, message, at: message < 0 ? -1 : said[message]!.indexOf(q) };
  });
  if (found.some((f) => f.message < 0)) return bad('quotes 가 사용자의 최근 말에 없어 실행하지 않았다. 사용자의 말을 그대로 옮긴다.');
  const text = found.sort((a, b) => a.message - b.message || a.at - b.at).map((f) => f.q).join(' ').replace(/\s*[\r\n]+\s*/g, ' ');
  return text.length <= INSTRUCTION_MAX ? { ok: true, text } : bad(`quotes 는 합쳐 ${INSTRUCTION_MAX}자 이하다.`);
}

const RULE_ERROR = 'rule 이 맞지 않아 실행하지 않았다. 시각이 없으면 지어내지 말고 사용자에게 묻는다.';

const ERRORS: Record<ScheduleErrorCode, string> = {
  invalid: RULE_ERROR,
  not_found: '그 예약이 없다.',
  version: '그새 바뀌었다. 다시 한다.',
  limit: `예약 한도를 넘어 하지 않았다(켜진 것 ${SCHEDULE_LIMITS.on}개, 스스로 만드는 것은 동시에 ${SCHEDULE_LIMITS.pickleOn}개·하루 ${SCHEDULE_LIMITS.pickleNewPerDay}개). 사용자에게 알린다.`,
  past: '지난 시각이라 하지 않았다. 새 시각을 사용자에게 묻는다.',
  disconnected: '연결이 없어 하지 않았다.',
  revived: '사용자가 지웠거나 멈춘 것과 같아 만들지 않았다. 사용자가 다시 해 달라고 말했으면 create_schedule 로 사용자의 말을 옮겨 만든다.',
};

export async function saidRecently(deps: FeatureDeps, ctx: ChatToolContext): Promise<string[]> {
  const [mine] = await deps.db.select({ seq: messages.seq }).from(messages).where(and(notRewound, eq(messages.id, ctx.messageId), eq(messages.userId, ctx.userId)));
  if (!mine) return [];
  const rows = await deps.db
    .select({ body: messages.body })
    .from(messages)
    .where(and(notRewound, eq(messages.userId, ctx.userId), eq(messages.role, 'user'), eq(messages.kind, 'text'), lte(messages.seq, mine.seq!), or(isNull(messages.clientId), and(notLike(messages.clientId, 'choice:%'), notLike(messages.clientId, 'perm:%'), notLike(messages.clientId, 'call:%')))))
    .orderBy(desc(messages.seq))
    .limit(RECENT_SAID);
  return rows.reverse().map((r) => quotableText(r.body)).filter(Boolean);
}

export const listed = (deps: FeatureDeps, userId: string): Promise<ScheduleRow[]> =>
  deps.db.select().from(schedules).where(and(eq(schedules.userId, userId), isNull(schedules.deletedAt), ne(schedules.state, 'ended'))).orderBy(asc(schedules.createdAt)).limit(LISTED);

function guideLines(rows: ScheduleRow[], timeZone: string, now: Date): string[] {
  const zone = timeZone === DEFAULT_TIME_ZONE ? '' : `- 예약의 날짜·시각은 사용자 시간대(${timeZone}, 지금 ${whenText(now, timeZone)})로 적습니다.`;
  const lines = rows.map((s) => {
    const rule = parseScheduleRule(s.rule);
    const when = rule ? (rule.every === 'once' ? `한 번 ${rule.date} ${rule.time}` : ruleText(rule)) : '';
    return `[예약 ${s.id}] 「${s.title}」 · ${when}${s.state === 'paused' ? ' · 멈춤' : ''}${s.madeBy === 'pickle' ? ' · 스스로 만든 것' : ''}`;
  });
  const list = lines.length > 0 ? ['- 지금 있는 예약:', ...lines] : ['- 지금 있는 예약: 없음'];
  return [SCHEDULE_GUIDE, ...(zone ? [zone] : []), ...list];
}

/** 목록과 말풍선의 이름. 날짜·때를 넣지 않는다(만든 날의 「오늘」은 다음 날 틀린다). 모델이 지은 것을 못 쓰면 할 일의 말에서 뺀다. */
const titleOf = (input: { instruction: string }, named: unknown): string => spokenTitle(named, input.instruction) ?? withoutWhen(input.instruction);

/** 지금 답하는 말 뒤에 나간 「예약했어요」가 있으면 이 차례에 만든 것이다. */
async function madeForThisMessage(deps: FeatureDeps, ctx: ChatToolContext, scheduleId: string): Promise<boolean> {
  const rows = await deps.db.select({ id: messages.id, seq: messages.seq }).from(messages).where(and(notRewound, eq(messages.userId, ctx.userId), or(eq(messages.id, ctx.messageId), eq(messages.clientId, `schedule:${scheduleId}`))));
  const mine = rows.find((r) => r.id === ctx.messageId);
  return !!mine && rows.some((r) => r.id !== ctx.messageId && r.seq! > mine.seq!);
}

/** 만들고 「예약 지우기」가 붙는 말풍선을 낸다(`body.scheduleId`). 같은 것이 이미 켜져 있으면 새로 만들지 않는다. */
async function make(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall, input: Omit<NewSchedule, 'userId' | 'title'> & { instruction: string }, timeZone: string): Promise<ChatToolResult> {
  // 다시 꺼낼 글에 바깥 글이 들었으면 말풍선도 바깥 글이다(명세 22 §6).
  const outside = (input.target as { outside?: boolean } | undefined)?.outside ? { external: true, record: '[기록] 다시 꺼낼 일을 잡음' } : {};
  const rule = input.rule;
  const rows = await deps.db.select().from(schedules).where(and(eq(schedules.userId, ctx.userId), eq(schedules.kind, input.kind), eq(schedules.instruction, input.instruction), eq(schedules.state, 'on'), isNull(schedules.deletedAt)));
  const same = rows.find((s) => JSON.stringify(parseScheduleRule(s.rule)) === JSON.stringify(rule));
  // 다시 시킨 쪽의 표시는 있던 예약에도 남긴다.
  if (same && ctx.marks?.tainted) await deps.db.update(schedules).set(markUpdate(schedules.outsideAt, ctx.marks)).where(eq(schedules.id, same.id));
  if (same && (await madeForThisMessage(deps, ctx, same.id))) return { call, ok: true, text: '이 예약은 지금 말에 답하며 방금 만들었다. 알림 말풍선도 냈다. 이미 있었다거나 만들지 않았다고 말하지 않는다.' };
  if (same) return { call, ok: true, text: '같은 예약이 이미 있어 새로 만들지 않았다.', fallback: '이미 예약해 둔 일이에요.' };
  const { schedule } = await createSchedule(deps.db, deps.redis, { ...input, userId: ctx.userId, title: titleOf(input, ctx.marks?.tainted ? undefined : (call.input as { title?: unknown }).title), ...ctx.marks }, deps.now());
  await postMessage(deps.db, deps.redis, {
    userId: ctx.userId,
    role: 'pickle',
    kind: 'text',
    body: { text: `예약했어요: ${schedule.title} · ${ruleText(rule)} · 다음 ${whenText(schedule.nextAt!, timeZone)}`, scheduleId: schedule.id, shown: shownOf(schedule), ...outside },
    clientId: `schedule:${schedule.id}`,
    ...(call.name === FOLLOW_UP && ctx.marks?.tainted ? markColumns(ctx.marks) : {}),
  });
  // 시킨 것이 이것 하나면 다시 부르지 않는다: 이어 부른 답은 방금 만든 것을 「이미 있다」고 읽었다. 알려 달라는 말이 아닌데 부른 `remind_later` 는 말에 대한 답이 따로 있다.
  const answersAll = onlyOneRequest(ctx.userText) && (call.name === CREATE_SCHEDULE || ASKS_NOTIFY.test(ctx.userText));
  return { call, ok: true, noticed: true, answersAll, text: `${JSON.stringify({ ok: true, id: schedule.id })}\n${NOTICE_SENT_TEXT}` };
}

/** 다시 꺼내기(명세 22 §6): 14일 안에 한 번, 같은 말의 일은 다시 잡지 않는다. */
export const FOLLOW_UP_LIMITS = { on: 3, perDay: 2, lifeDays: 14 };

const FOLLOW_UP_ERRORS: Partial<Record<ScheduleErrorCode, string>> = {
  limit: `다시 꺼낼 일의 한도(동시 ${FOLLOW_UP_LIMITS.on}개·하루 ${FOLLOW_UP_LIMITS.perDay}개)를 넘어 잡지 않았다. 따로 알리지 않아도 된다.`,
  revived: '같은 말의 일은 이미 한 번 잡았다. 다시 잡지 않는다.',
};

/** 바깥 말풍선에서 옮긴 것으로 보는 이어진 글자 수(빈칸 제외). */
const COPIED_RUN = 6;

/** [text] 에 최근 바깥 말풍선의 글이 들었다. 사용자도 한 말은 옮긴 것으로 치지 않는다. */
async function copiesOutside(deps: FeatureDeps, userId: string, text: string, said: readonly string[]): Promise<boolean> {
  const squeeze = (s: string) => s.replace(/\s+/g, '');
  const rows = await deps.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), sql`${messages.body}->>'external' = 'true'`, notRewound)).orderBy(desc(messages.seq)).limit(30);
  const outside = rows.map((r) => squeeze(String((r.body as { text?: unknown }).text ?? '')));
  const own = said.map(squeeze);
  const chars = [...squeeze(text)];
  return chars.some((_, at) => {
    const run = chars.slice(at, at + COPIED_RUN).join('');
    return [...run].length === COPIED_RUN && outside.some((o) => o.includes(run)) && !own.some((s) => s.includes(run));
  });
}

/** 말한 날에서 며칠 뒤인지를 뜻하는 말. 긴 말을 먼저 본다. */
const DAYS_LATER: Array<[word: string, days: number]> = [['내일모레', 2], ['모레', 2], ['내일', 1]];
const NEAR_DAY: Record<number, string> = { [-1]: '어제', 0: '오늘', 1: '내일' };

/** 다시 꺼낼 글은 울리는 날에 읽는다: 사용자의 말에서 옮긴 「내일」「모레」를 그날 기준으로 적는다. */
function onRingDay(text: string, said: readonly string[], now: Date, ringDate: string, timeZone: string): string {
  const today = wallTime(now, timeZone);
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const copied = DAYS_LATER.filter(([word]) => said.some((s) => s.includes(word)));
  if (copied.length === 0) return text;
  return text.replace(new RegExp(copied.map(([word]) => word).join('|'), 'g'), (word) => {
    const day = new Date(start + copied.find(([w]) => w === word)![1] * 86_400_000);
    return NEAR_DAY[(day.getTime() - Date.parse(ringDate)) / 86_400_000] ?? `${day.getUTCMonth() + 1}월 ${day.getUTCDate()}일`;
  });
}

async function followUp(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall, said: readonly string[], timeZone: string): Promise<ChatToolResult> {
  const i = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
  const no = (text: string): ChatToolResult => ({ call, ok: false, text });
  if (isOff(await proactiveOf(deps.db, ctx.userId), 'followup')) return no('사용자가 다시 꺼내기를 껐다. 잡지 않았다.');
  const rule = parseScheduleRule(i.rule);
  if (!rule || rule.every !== 'once') return no('rule 은 14일 안의 once 만 된다. 때를 알 수 없으면 잡지 않는다.');
  const quote = typeof i.quote === 'string' ? i.quote.trim() : '';
  if ([...quote].length < QUOTE_MIN || !said.some((s) => s.includes(quote))) return no(QUOTE_MISMATCH_TEXT);
  const written = typeof i.text === 'string' ? i.text.replace(/\s+/g, ' ').trim() : '';
  const text = rule.date ? onRingDay(written, said.filter((s) => s.includes(quote)), deps.now(), rule.date, timeZone) : written;
  if (!text || text.length > INSTRUCTION_MAX) return no(`text 는 1~${INSTRUCTION_MAX}자 한 줄이다.`);
  const first = firstNextAt(rule, timeZone, deps.now());
  if (!first || first.getTime() - deps.now().getTime() > FOLLOW_UP_LIMITS.lifeDays * 24 * 60 * 60_000) return no(`지난 때이거나 ${FOLLOW_UP_LIMITS.lifeDays}일보다 뒤라 잡지 않았다.`);
  // 사용자의 말이 아니라 메일·일정에서 옮긴 글인가. 이번 차례에 읽었거나, 바깥 말풍선의 글을 옮겼다.
  const outside = !!ctx.latest?.read || (!!ctx.marks?.tainted && (await copiesOutside(deps, ctx.userId, text, said)));
  try {
    const made = await make(deps, ctx, call, { kind: 'reminder', madeBy: 'pickle', instruction: text, rule, key: quote, target: { origin: 'follow_up', ...(i.weather === true ? { weather: true } : {}), ...(outside ? { outside: true } : {}) }, own: FOLLOW_UP_LIMITS }, timeZone);
    return { ...made, answersAll: false };
  } catch (e) {
    if (e instanceof ScheduleError) return no(FOLLOW_UP_ERRORS[e.code] ?? ERRORS[e.code]);
    throw e;
  }
}

async function runOne(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall): Promise<ChatToolResult> {
  const i = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
  const fail = (text: string): ChatToolResult => ({ call, ok: false, text, fallback: '예약은 하지 못했어요. 다시 말해 주세요.', partialFallback: '다른 하나는 예약하지 못했어요. 그것만 다시 말해 주세요.' });
  const done = (text: string, s: ScheduleRow, timeZone: string): ChatToolResult => {
    const next = arrivesAt(s);
    return { call, ok: true, text: JSON.stringify({ ok: true, title: s.title, state: s.state, next: next ? whenText(next, timeZone) : null }), fallback: text };
  };
  try {
    const timeZone = await timeZoneOf(deps, ctx.userId);

    if (call.name === FOLLOW_UP) return await followUp(deps, ctx, call, [ctx.userText, ...(await saidRecently(deps, ctx))], timeZone);

    if (call.name === CREATE_SCHEDULE || call.name === REMIND_LATER) {
      const rule = parseScheduleRule(i.rule);
      if (!rule) return fail(RULE_ERROR);
      if (rule.every === 'daily' || rule.every === 'weekly') delete rule.include;
      if (call.name === CREATE_SCHEDULE) {
        // 이번 말이 사용자의 말이 아니면(둘러보기 「제안」) 앞의 말을 모아 만들지 않는다.
        if (!ctx.userText) return fail(QUOTE_MISMATCH_TEXT);
        const what = instructionOf(i.quotes, await saidRecently(deps, ctx));
        if (!what.ok) return fail(what.error);
        // 모델이 「전화해」를 빼고 옮겨도, 부탁이 하나뿐인 말은 그 말로 본다.
        if (callsLater(what.text) || (onlyOneRequest(ctx.userText) && callsLater(ctx.userText))) return { call, ok: false, ...LATER_CALL_REFUSAL };
        return await make(deps, ctx, call, { kind: 'task', madeBy: 'user', instruction: what.text, rule }, timeZone);
      }
      const said = typeof i.quote === 'string' ? i.quote.trim() : '';
      if (!said || !ctx.userText.includes(said)) return fail(QUOTE_MISMATCH_TEXT);
      const text = typeof i.text === 'string' ? i.text.replace(/\s+/g, ' ').trim() : '';
      if (!text || text.length > INSTRUCTION_MAX) return fail(`text 는 1~${INSTRUCTION_MAX}자 한 줄이다.`);
      const first = firstNextAt(rule, timeZone, deps.now());
      if ((rule.every !== 'once' && rule.every !== 'daily') || (first && first.getTime() - deps.now().getTime() > SCHEDULE_LIMITS.pickleLifeDays * 24 * 60 * 60_000)) {
        return fail(`remind_later 는 ${SCHEDULE_LIMITS.pickleLifeDays}일 안의 once 나 daily 만 된다. 그 밖은 create_schedule 을 쓴다.`);
      }
      return await make(deps, ctx, call, { kind: 'reminder', madeBy: 'pickle', instruction: text, rule, key: text }, timeZone);
    }

    const quote = typeof i.quote === 'string' ? i.quote.trim() : '';
    if (!quote || !ctx.userText.includes(quote)) return fail(QUOTE_MISMATCH_TEXT);
    // 모델이 낸 id 는 내 예약 가운데서만 고른다.
    const row = (await listed(deps, ctx.userId)).find((s) => s.id === i.id);
    if (!row) return fail(ERRORS.not_found);
    const mine = { userId: ctx.userId, id: row.id };

    if (call.name === DELETE_SCHEDULE) {
      await removeSchedule(deps.db, deps.redis, mine, deps.now());
      return { call, ok: true, text: JSON.stringify({ ok: true, deleted: row.title }), fallback: '예약을 지웠어요.' };
    }
    if (call.name === PAUSE_SCHEDULE) return done('예약을 멈췄어요.', await updateSchedule(deps.db, deps.redis, { ...mine, state: 'paused' }, deps.now()), timeZone);

    const patch: { instruction?: string; rule?: ScheduleRule; state?: 'on' } = {};
    if (i.quotes !== undefined) {
      if (storedCallOf(row)) return fail('전화 예약은 시각·주기만 바꾼다. 할 말을 바꾸려면 지우고 phone_call 의 when 으로 다시 만든다.');
      const what = instructionOf(i.quotes, await saidRecently(deps, ctx));
      if (!what.ok) return fail(what.error);
      if (row.kind === 'task' && callsLater(what.text)) return { call, ok: false, ...LATER_CALL_REFUSAL };
      patch.instruction = what.text;
    }
    const current = parseScheduleRule(row.rule)!;
    if (i.rule !== undefined || i.include !== undefined) {
      const next = parseScheduleRule(i.rule ?? current);
      if (!next) return fail(RULE_ERROR);
      // 담을 것은 브리핑에만 있다. 말하지 않은 항목은 그대로 둔다.
      if (next.every === 'daily' || next.every === 'weekly') {
        delete next.include;
        if (row.kind === 'briefing') {
          const before = current.every === 'daily' || current.every === 'weekly' ? current.include : {};
          const include = parseScheduleRule({ ...next, include: { ...before, ...(i.include as object | undefined) } });
          if (include?.every === 'daily' || include?.every === 'weekly') next.include = include.include;
        }
      }
      patch.rule = next;
    }
    if (i.resume === true) patch.state = 'on';
    if (Object.keys(patch).length === 0) return fail('바꿀 것이 없다. quotes·rule·include·resume 가운데 하나를 준다.');
    return done('예약을 고쳤어요.', await updateSchedule(deps.db, deps.redis, { ...mine, ...patch, ...ctx.marks }, deps.now()), timeZone);
  } catch (e) {
    if (e instanceof ScheduleError) return fail(ERRORS[e.code]);
    throw e;
  }
}

function subjectOf(call: AgentCall, userText: string): Subject {
  const i = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
  if (call.name !== CREATE_SCHEDULE && call.name !== REMIND_LATER && call.name !== FOLLOW_UP) return { op: call.name, tool: 'schedule', words: typeof i.id === 'string' ? [i.id] : [], quotes: null };
  const rule = parseScheduleRule(i.rule);
  return { op: 'create', tool: 'schedule', words: rule ? [JSON.stringify(rule)] : [], quotes: saidQuotes(i.quotes, userText) };
}

/** 직접 맡긴 작업의 다시 꺼내기. 예약 실행·자동화·바깥 신호가 낳은 작업에는 주지 않는다. */
async function followUpTask(deps: FeatureDeps, ctx: TaskContext): Promise<TaskTools | null> {
  if (ctx.outside) return null;
  const [task] = await deps.db.select({ messageId: tasks.messageId, scheduleRunId: tasks.scheduleRunId }).from(tasks).where(and(eq(tasks.id, ctx.taskId), eq(tasks.userId, ctx.userId)));
  if (!task?.messageId || task.scheduleRunId || isOff(await proactiveOf(deps.db, ctx.userId), 'followup')) return null;
  const messageId = task.messageId;
  const timeZone = await timeZoneOf(deps, ctx.userId);
  return {
    tools: followUpToolSet(),
    guides: [FOLLOW_UP_GUIDE, `- 지금 ${whenText(deps.now(), timeZone)}.`], plain: true,
    async run(call) {
      const [mine] = await deps.db.select({ tainted: tasks.tainted, outsideAt: tasks.outsideAt }).from(tasks).where(eq(tasks.id, ctx.taskId));
      const marks: Marks = mine ?? NO_MARKS;
      const said = await saidRecently(deps, { userId: ctx.userId, messageId, userText: '' });
      const made = await followUp(deps, { userId: ctx.userId, messageId, userText: said.join('\n'), marks }, call, said, timeZone);
      return { ok: made.ok, label: '다시 꺼낼 일', text: made.text };
    },
  };
}

export const scheduleToolsFeature: WorkerFeature = {
  name: 'schedule-tools',
  taskTools: followUpTask,
  async chatTools(deps, ctx) {
    const rows = await listed(deps, ctx.userId);
    const following = !isOff(await proactiveOf(deps.db, ctx.userId), 'followup');
    return {
      tools: { ...scheduleToolSet({ existing: rows.length > 0 }), ...(following ? followUpToolSet() : {}) },
      guides: [...guideLines(rows, await timeZoneOf(deps, ctx.userId), deps.now()), ...(following ? [FOLLOW_UP_GUIDE] : [])], plain: rows.length === 0,
      connected: { reminder: true },
      marks: rows.reduce(joinMarks, NO_MARKS),
      async run(calls) {
        const out: ChatToolResult[] = [];
        for (const call of calls) out.push({ ...(await runOne(deps, ctx, call)), about: subjectOf(call, ctx.userText) });
        return out;
      },
    };
  },
};
