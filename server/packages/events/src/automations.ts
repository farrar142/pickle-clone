// 자동화를 만들고 고치고 지우는 곳(명세 11 §4·§6·§14). api(`/v1/automations`)와 worker(대화의 도구)가 함께 쓴다.
import { isDeepStrictEqual } from 'node:util';
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { automationEvents, automations, connections, scheduleRuns, schedules, type Db, type DbExecutor, loginBlocks, vaultItems } from '@pickle/db';
import {
  automationCondition,
  addsOtherSchedule,
  automationTitle,
  endsText,
  cycleRunsPerDay,
  nextCycleAt,
  pageLabel,
  switchText,
  usesInstruction,
  withoutStaleSchedule,
  type AutomationAction,
  type AutomationOptions,
  type AutomationPeriod,
  type AutomationPatch,
  type AutomationTrigger,
  type ConnectProvider,
  type MailTopic,
  type WireAutomation,
  type WireAutomationRun,
} from '@pickle/protocol';
import { publishEvent } from './bus.js';
import { CYCLE_DAILY_MAX, CYCLE_LIMIT_TEXT, INSTRUCTION_MAX, lockScheduleOwner, notOwnOrigin, ON_LIMIT_TEXT, ScheduleError, SCHEDULE_LIMITS, UNFINISHED_RUNS } from './scheduleLimits.js';

export type AutomationRecord = typeof automations.$inferSelect;

export const AUTOMATION_RUNS_MAX = 30;
const CYCLE_HOURS = { min: 2, max: 12 };
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY = 24 * 60 * 60_000;

export const triggerOf = (a: Pick<AutomationRecord, 'trigger'>): AutomationTrigger => a.trigger as AutomationTrigger;
export const optionsOf = (a: Pick<AutomationRecord, 'options'>): AutomationOptions => a.options as AutomationOptions;

/** 첫 확인에서 읽어 둔 페이지 이름. 가리고 자른 것이다. */
export const pageNameOf = (a: Pick<AutomationRecord, 'watchState'>): string | undefined => (a.watchState as { pageName?: string } | null)?.pageName;

/** 지켜보기를 가려 보는 한 줄. 지켜보기가 아니면 없다. */
export function watchedPage(a: Pick<AutomationRecord, 'trigger' | 'watchState'>): string | undefined {
  const t = triggerOf(a);
  return t.type === 'web' ? pageLabel(t.url, pageNameOf(a)) : undefined;
}

/** 조건 한 줄. 끝나는 때와 다시 켜거나 멈출 때가 있으면 덧붙인다(앞 앱도 그대로 보인다). */
export function conditionText(a: Pick<AutomationRecord, 'trigger' | 'options'>, timeZone: string, now: Date): string {
  const { endsAt, resumeAt, pauseAt } = optionsOf(a);
  const at = (iso: string) => switchText(new Date(iso), timeZone, now);
  // 이른 것부터 적는다.
  const switches = [...(resumeAt ? [[resumeAt, '에 다시 켜요']] : []), ...(pauseAt ? [[pauseAt, '에 멈춰요']] : [])].sort((x, y) => x[0]!.localeCompare(y[0]!)).map(([iso, what]) => `${at(iso!)}${what}`);
  return [automationCondition(triggerOf(a)), ...switches, ...(endsAt ? [endsText(new Date(endsAt), timeZone, now)] : [])].join(' · ');
}

export function toWireAutomation(a: AutomationRecord, timeZone: string, now: Date): WireAutomation {
  const t = triggerOf(a);
  const on = a.state === 'on';
  const page = watchedPage(a);
  return {
    id: a.id,
    ...(page ? { page } : {}),
    title: a.title,
    triggerType: t.type,
    condition: conditionText(a, timeZone, now),
    action: a.action,
    instruction: a.instruction,
    state: a.state,
    ...(a.state === 'paused' && a.pausedReason ? { pausedReason: a.pausedReason } : {}),
    ...(on && a.waiting ? { waiting: a.waiting } : {}),
    // 주기는 바깥을 보지 않아 확인할 것이 없다.
    ...(on && !a.baselineAt && t.type !== 'cycle' ? { checking: true as const } : {}),
    nextCheckAt: on && a.nextCheckAt ? a.nextCheckAt.toISOString() : null,
    version: a.version,
    ringAtNight: optionsOf(a).ringAtNight,
    ...(t.type === 'cycle' ? { cycle: t.every === 'weekdays' ? { every: t.every, time: t.time } : { every: t.every, hours: t.hours } } : {}),
    ...(t.type === 'web' ? { url: t.url, ...(t.below !== undefined ? { below: t.below } : {}), ...(t.above !== undefined ? { above: t.above } : {}) } : {}),
  };
}

/** 메일·일정을 볼 연결이 없으면 필요한 연결. 일정은 구글에만 있다. 끊는 중인 것은 없는 것이다. */
export async function missingConnection(tx: DbExecutor, userId: string, trigger: AutomationTrigger, action: AutomationAction): Promise<ConnectProvider | null> {
  const needsCalendar = trigger.type === 'calendar' || action === 'event_card';
  if (trigger.type !== 'mail' && !needsCalendar) return null;
  const rows = await tx.select({ provider: connections.provider }).from(connections).where(and(eq(connections.userId, userId), ne(connections.status, 'disconnecting')));
  if (needsCalendar && !rows.some((r) => r.provider === 'google' || r.provider === 'microsoft')) return 'google';
  return rows.length === 0 ? 'google' : null;
}

/** 켠 것(예약 + 자동화, 브리핑 제외)과 주기의 하루 합을 본다. 같은 사용자 잠금 안에서 부른다. `adding` 은 새로 켜는 것의 하루 횟수. */
export async function assertOnRoom(tx: DbExecutor, userId: string, adding: { cyclePerDay: number; schedule: boolean }, except?: string): Promise<void> {
  const [plain] = await tx
    .select({ n: count() })
    .from(schedules)
    .where(and(eq(schedules.userId, userId), eq(schedules.state, 'on'), isNull(schedules.deletedAt), ne(schedules.kind, 'briefing'), notOwnOrigin, ...(except ? [ne(schedules.id, except)] : [])));
  const own = await tx
    .select({ trigger: automations.trigger })
    .from(automations)
    .where(and(eq(automations.userId, userId), eq(automations.state, 'on'), isNull(automations.deletedAt), ...(except ? [ne(automations.id, except)] : [])));
  if (plain!.n + own.length >= SCHEDULE_LIMITS.on) throw new ScheduleError('limit', ON_LIMIT_TEXT);
  const cycles = own.reduce((n, a) => n + cycleRunsPerDay(a.trigger as AutomationTrigger), adding.cyclePerDay);
  // 주기가 없으면 예약은 지금처럼 켠 개수만 본다.
  if (cycles > 0 && cycles + plain!.n + (adding.schedule ? 1 : 0) > CYCLE_DAILY_MAX) throw new ScheduleError('limit', CYCLE_LIMIT_TEXT);
}

/** 그날(`slot` 의 날짜) 돌았거나 도는 실행의 수. 예약과 자동화를 합친다. */
export async function runsOfDay(tx: DbExecutor, userId: string, slot: Date): Promise<number> {
  const day = new Date(Math.floor(slot.getTime() / DAY) * DAY);
  const [row] = await tx
    .select({ n: count() })
    .from(scheduleRuns)
    .leftJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .leftJoin(automations, eq(automations.id, scheduleRuns.automationId))
    .where(and(or(eq(schedules.userId, userId), eq(automations.userId, userId)), or(isNull(schedules.id), notOwnOrigin), gte(scheduleRuns.slot, day), lt(scheduleRuns.slot, new Date(day.getTime() + DAY)), notInArray(scheduleRuns.status, ['skipped', 'missed', 'cancelled'])));
  return row!.n;
}

/** 안 끝난 실행을 취소한다. `running` 은 지울 때와 기능을 끌 때만. 작업을 닫는 것은 실행 쪽이 한다. */
export async function cancelAutomationRunsTx(tx: DbExecutor, automationId: string, now: Date, o: { running: boolean }): Promise<void> {
  await tx
    .update(scheduleRuns)
    .set({ status: 'cancelled', summary: null, finishedAt: now })
    .where(and(eq(scheduleRuns.automationId, automationId), inArray(scheduleRuns.status, o.running ? UNFINISHED_RUNS : ['queued', 'delivering', 'waiting'])));
}

/** 아직 잇지 않은 신호를 버린다. */
const skipNewEventsTx = (tx: DbExecutor, automationId: string) => tx.update(automationEvents).set({ status: 'skipped' }).where(and(eq(automationEvents.automationId, automationId), eq(automationEvents.status, 'new')));

export const UNUSED_INSTRUCTION_TEXT = '이 자동화는 알리기만 해서 할 일 글을 바꿔도 달라지지 않아요. 조건은 조건 칸에서 고치고, 주소나 보낸이를 바꾸려면 지우고 다시 부탁해 주세요.';
export const SCHEDULE_IN_TEXT = '글에 적은 시각·간격으로는 주기가 바뀌지 않아요. 시각·간격 칸에서 고쳐 주세요.';

export interface NewAutomation {
  userId: string;
  /** 안 주면 신호와 지시에서 짧은 이름을 짓는다. */
  title?: string;
  /** 모델이 지은 짧은 이름(걸러진 것). 겹치면 번호를 붙인다. */
  spokenTitle?: string;
  instruction: string;
  trigger: AutomationTrigger;
  action: AutomationAction;
  options: AutomationOptions;
  tainted?: boolean;
  outsideAt?: number | null;
  /** 끝나는 때. 기간은 만드는 때부터 센다. */
  period?: AutomationPeriod;
  /** 이 자동화로 바꾸며 지우는 것. 지우기와 만들기는 함께 되거나 함께 안 된다. */
  replaces?: string[];
}

export const PAST_PERIOD_TEXT = '끝나는 때가 이미 지났어요. 언제까지 볼지 다시 말해 주세요.';

/** 끝나는 때를 시각으로. 지난 시각이면 거절한다. */
function endsAtOf(period: AutomationPeriod, now: Date): string {
  const at = 'forMs' in period ? now.getTime() + period.forMs : Date.parse(period.at);
  if (!(at > now.getTime())) throw new ScheduleError('past', PAST_PERIOD_TEXT);
  return new Date(at).toISOString();
}

/** 말로 가리킬 수 있게 같은 이름에는 번호를 붙인다. 같은 사용자 잠금 안에서 부른다. */
async function freeTitle(tx: DbExecutor, userId: string, base: string, except?: string): Promise<string> {
  const rows = await tx
    .select({ title: automations.title })
    .from(automations)
    .where(and(eq(automations.userId, userId), isNull(automations.deletedAt), ...(except ? [ne(automations.id, except)] : [])));
  const taken = new Set(rows.map((r) => r.title));
  let title = base;
  for (let n = 2; taken.has(title); n++) title = `${base} ${n}`;
  return title;
}

/** 첫 확인·회차의 때. 바깥을 보는 것은 바로 확인한다. */
const firstCheckAt = (trigger: AutomationTrigger, timeZone: string, now: Date): Date => (trigger.type === 'cycle' ? nextCycleAt(trigger, timeZone, now) : now);

export async function createAutomation(db: Db, redis: Redis, input: NewAutomation, now: Date): Promise<AutomationRecord> {
  const instruction = input.instruction.trim();
  const given = input.title?.trim().slice(0, INSTRUCTION_MAX);
  if (given === '' || !instruction || instruction.length > INSTRUCTION_MAX) throw new ScheduleError('invalid');
  const row = await db.transaction(async (tx) => {
    const user = await lockScheduleOwner(tx, input.userId);
    if (!user) throw new ScheduleError('not_found');
    // 바꿔 만들기: 만들지 못하면 옛것도 지우지 않는다.
    for (const id of input.replaces ?? []) await removeTx(tx, input.userId, id, now);
    await assertOnRoom(tx, input.userId, { cyclePerDay: cycleRunsPerDay(input.trigger), schedule: false });
    const [made] = await tx
      .insert(automations)
      .values({
        userId: input.userId,
        title: given ?? (await freeTitle(tx, input.userId, input.spokenTitle ?? automationTitle(input.trigger, instruction))),
        instruction,
        trigger: input.trigger,
        action: input.action,
        options: { ...input.options, ...(input.period ? { endsAt: endsAtOf(input.period, now) } : {}) },
        tainted: input.tainted ?? false,
        outsideAt: input.tainted ? (input.outsideAt ?? null) : null,
        nextCheckAt: firstCheckAt(input.trigger, user.timezone, now),
        createdAt: now,
      })
      .returning();
    return made!;
  });
  for (const id of [...(input.replaces ?? []), row.id]) await publishEvent(db, redis, input.userId, 'schedule.updated', { scheduleId: id });
  return row;
}

async function lockMine(tx: DbExecutor, userId: string, id: string): Promise<{ row: AutomationRecord; timezone: string }> {
  const user = await lockScheduleOwner(tx, userId);
  const [row] = await tx
    .select()
    .from(automations)
    .where(and(eq(automations.id, id), eq(automations.userId, userId), isNull(automations.deletedAt)))
    .for('update');
  if (!user || !row) throw new ScheduleError('not_found');
  return { row, timezone: user.timezone };
}

/** 대화에서만 고치는 조건(명세 11 §4). 준 것만 바꾸고 `topics: []` 은 지운다. */
export interface TriggerEdit {
  from?: string[];
  topics?: MailTopic[];
  words?: string[];
  except?: string[];
  minutes?: number;
  exceptDays?: number[];
}

function edited(trigger: AutomationTrigger, edit: TriggerEdit): AutomationTrigger {
  const set = <T extends object>(t: T, key: string, list: unknown[] | undefined): T => {
    if (list === undefined) return t;
    const next: Record<string, unknown> = { ...(t as Record<string, unknown>), [key]: list };
    if (list.length === 0) delete next[key];
    return next as T;
  };
  switch (trigger.type) {
    case 'mail':
      return set({ ...trigger, ...(edit.from ? { from: edit.from } : {}) }, 'topics', edit.topics);
    case 'calendar':
      return set({ ...trigger, ...(edit.words ? { words: edit.words } : {}), ...(edit.minutes !== undefined && trigger.when === 'before' ? { minutes: edit.minutes } : {}) }, 'except', edit.except);
    case 'cycle':
      return trigger.every === 'hours' ? set(trigger, 'exceptDays', edit.exceptDays) : trigger;
    default:
      return trigger;
  }
}

/** 고치기·멈추기·다시 켜기. 다시 켜면 기준을 새로 잡는다. 멈추면 아직 돌지 않는 실행을 취소한다. */
/** 그 주소를 덮는 저장 로그인의 「한 번 실패하면 멈춤」 표시를 지운다. */
async function unblockLoginsTx(tx: DbExecutor, userId: string, url: string): Promise<void> {
  const host = new URL(url).hostname;
  const items = await tx.select({ id: vaultItems.id, site: vaultItems.site }).from(vaultItems).where(and(eq(vaultItems.userId, userId), eq(vaultItems.kind, 'login')));
  const ids = items.filter((i) => i.site && (host === i.site || host.endsWith(`.${i.site}`))).map((i) => i.id);
  if (ids.length > 0) await tx.delete(loginBlocks).where(and(eq(loginBlocks.userId, userId), inArray(loginBlocks.itemId, ids)));
}

export type AutomationUpdate = Omit<AutomationPatch, 'version'> & {
  userId: string;
  id: string;
  version?: number;
  period?: AutomationPeriod | null;
  edit?: TriggerEdit;
  repeat?: AutomationOptions['repeat'];
  /** 다시 켜거나 멈출 때. `state` 를 함께 주면 앞서 정한 때는 지우고 이것만 남긴다. */
  resumeAt?: Date;
  pauseAt?: Date;
  /** 바뀌는 것이 없으면 거절한다. 말로 고칠 때 바꾸지 않고 바꿨다고 답하지 않게. */
  requireChange?: boolean;
};

export const UNCHANGED_TEXT = '지금과 같아서 바꾼 것이 없어요.';
export const PAST_SWITCH_TEXT = '그 시각은 이미 지났어요. 언제로 할지 다시 말해 주세요.';

/** 사용자에게 보이는 것이 달라지는가. 마감 중이라는 안쪽 표시는 세지 않는다. */
function differs(row: AutomationRecord, next: { trigger: AutomationTrigger; instruction: string; state: string; options: AutomationOptions }): boolean {
  const seen = (options: AutomationOptions) => {
    const rest = { ...options };
    delete rest.closing;
    delete rest.checkedLast;
    return rest;
  };
  return !isDeepStrictEqual(
    { trigger: triggerOf(row), instruction: row.instruction, state: row.state, options: seen(optionsOf(row)) },
    { ...next, options: seen(next.options) },
  );
}

export async function updateAutomation(db: Db, redis: Redis, o: AutomationUpdate, now: Date): Promise<AutomationRecord> {
  const saved = await db.transaction(async (tx) => {
    const { row, timezone } = await lockMine(tx, o.userId, o.id);
    if (o.version !== undefined && o.version !== row.version) throw new ScheduleError('version');
    const set: Partial<typeof automations.$inferInsert> = { version: row.version + 1 };
    let trigger = triggerOf(row);
    if (o.cycle !== undefined) {
      if (trigger.type !== 'cycle') throw new ScheduleError('invalid');
      if (trigger.every === 'weekdays') {
        if (!('time' in o.cycle) || !TIME.test(o.cycle.time)) throw new ScheduleError('invalid');
        trigger = { ...trigger, time: o.cycle.time };
      } else {
        if (!('hours' in o.cycle) || !Number.isInteger(o.cycle.hours) || o.cycle.hours < CYCLE_HOURS.min || o.cycle.hours > CYCLE_HOURS.max) throw new ScheduleError('invalid');
        trigger = { ...trigger, hours: o.cycle.hours };
      }
      set.trigger = trigger;
    }
    if (o.below !== undefined) {
      if (trigger.type !== 'web' || trigger.watch !== 'price' || !(o.below > 0)) throw new ScheduleError('invalid');
      trigger = { ...trigger, below: o.below };
      delete trigger.above;
      set.trigger = trigger;
    }
    if (o.above !== undefined) {
      if (trigger.type !== 'web' || trigger.watch !== 'price' || !(o.above > 0)) throw new ScheduleError('invalid');
      trigger = { ...trigger, above: o.above };
      delete trigger.below;
      delete trigger.dropOnly;
      set.trigger = trigger;
    }
    if (o.edit) {
      trigger = edited(trigger, o.edit);
      set.trigger = trigger;
    }
    const before = triggerOf(row);
    let instruction = row.instruction;
    if (o.instruction !== undefined) {
      const text = o.instruction.trim();
      if (!text || text.length > INSTRUCTION_MAX) throw new ScheduleError('invalid');
      if (text !== row.instruction) {
        if (!usesInstruction(trigger.type, row.action)) throw new ScheduleError('invalid', UNUSED_INSTRUCTION_TEXT);
        if (trigger.type === 'cycle' && addsOtherSchedule(trigger, row.instruction, text)) throw new ScheduleError('invalid', SCHEDULE_IN_TEXT);
      }
      instruction = text;
    }
    // 앞 시각이 남은 글이 말풍선과 작업에 그대로 나가지 않게 한다.
    if (before.type === 'cycle' && trigger.type === 'cycle') instruction = withoutStaleSchedule(instruction, before, trigger);
    if (instruction !== row.instruction) set.instruction = instruction;
    // 할 일을 새로 말한 것이 아니면 지어 둔 이름은 남긴다. 조건에서 지은 이름은 조건을 따라간다.
    const renamed = o.edit && automationTitle(trigger, instruction) !== automationTitle(before, row.instruction);
    if ((instruction !== row.instruction || renamed) && (o.instruction !== undefined || row.title.startsWith(automationTitle(before, row.instruction)))) set.title = await freeTitle(tx, o.userId, automationTitle(trigger, instruction), row.id);
    const options: AutomationOptions = { ...optionsOf(row), ...(o.ringAtNight !== undefined ? { ringAtNight: o.ringAtNight } : {}), ...(o.repeat ? { repeat: o.repeat } : {}) };
    if (o.state !== undefined) {
      delete options.resumeAt;
      delete options.pauseAt;
    }
    for (const key of ['resumeAt', 'pauseAt'] as const) {
      const at = o[key];
      if (!at) continue;
      if (!(at.getTime() > now.getTime())) throw new ScheduleError('past', PAST_SWITCH_TEXT);
      options[key] = at.toISOString();
    }
    // 기한을 고치거나 다시 켜면 마감 중이던 것을 처음부터 다시 본다.
    if (o.period !== undefined || o.state !== undefined) {
      delete options.closing;
      delete options.checkedLast;
    }
    if (o.period === null) delete options.endsAt;
    else if (o.period) options.endsAt = endsAtOf(o.period, now);
    set.options = options;
    const state = o.state ?? row.state;
    const resumed = state === 'on' && row.state !== 'on';
    if (resumed && options.endsAt && Date.parse(options.endsAt) <= now.getTime()) throw new ScheduleError('past', PAST_PERIOD_TEXT);
    // 연결이 없으면 켜도 다음 확인에서 다시 멈춘다.
    if (resumed && (await missingConnection(tx, o.userId, trigger, row.action))) throw new ScheduleError('disconnected');
    const recycled = o.cycle !== undefined || o.edit?.exceptDays !== undefined;
    if (state === 'on' && (resumed || recycled)) {
      await assertOnRoom(tx, o.userId, { cyclePerDay: cycleRunsPerDay(trigger), schedule: false }, row.id);
      set.nextCheckAt = firstCheckAt(trigger, timezone, now);
    }
    if (o.requireChange && !differs(row, { trigger, instruction, state, options })) throw new ScheduleError('invalid', UNCHANGED_TEXT);
    // 기준을 새로 잡아도 읽어 둔 페이지 이름은 둔다.
    const kept = pageNameOf(row) ? { pageName: pageNameOf(row) } : null;
    if (resumed) Object.assign(set, { state: 'on', pausedReason: null, waiting: null, failures: 0, baselineAt: null, watchState: kept });
    if (o.state === 'paused') {
      if (row.state === 'ended') throw new ScheduleError('invalid');
      Object.assign(set, { state: 'paused', pausedReason: 'user', nextCheckAt: null });
      await cancelAutomationRunsTx(tx, row.id, now, { running: false });
      await skipNewEventsTx(tx, row.id);
    }
    // 값을 새로 정하면 지금 조건부터 다시 본다. 켜져 있으면 다음 확인을 기다리지 않는다.
    if (o.below !== undefined || o.above !== undefined) Object.assign(set, { baselineAt: null, watchState: kept, ...(state === 'on' ? { nextCheckAt: now } : {}) });
    // 일정의 조건을 고치면 다음 간격을 기다리지 않고 본다.
    if (o.edit && trigger.type === 'calendar' && state === 'on' && !resumed) set.nextCheckAt = now;
    // 로그인 때문에 멈춘 지켜보기를 사용자가 다시 켜면 한 번 더 로그인해 볼 수 있다.
    if (resumed && trigger.type === 'web' && (row.pausedReason === 'login' || row.pausedReason === 'code')) await unblockLoginsTx(tx, o.userId, trigger.url);
    const [updated] = await tx.update(automations).set(set).where(eq(automations.id, row.id)).returning();
    return updated!;
  });
  await publishEvent(db, redis, o.userId, 'schedule.updated', { scheduleId: saved.id });
  return saved;
}

async function removeTx(tx: DbExecutor, userId: string, id: string, now: Date): Promise<void> {
  const { row } = await lockMine(tx, userId, id);
  await tx
    .update(automations)
    .set({ deletedAt: now, instruction: '', trigger: { type: triggerOf(row).type }, watchState: null, nextCheckAt: null, version: row.version + 1 })
    .where(eq(automations.id, row.id));
  await cancelAutomationRunsTx(tx, row.id, now, { running: true });
  await tx.delete(automationEvents).where(eq(automationEvents.automationId, row.id));
}

/** 지운다. 신호와 값은 바로 지우고, 도는 실행까지 취소한다. */
export async function removeAutomation(db: Db, redis: Redis, o: { userId: string; id: string }, now: Date): Promise<void> {
  await db.transaction((tx) => removeTx(tx, o.userId, o.id, now));
  await publishEvent(db, redis, o.userId, 'schedule.updated', { scheduleId: o.id });
}

export async function listAutomations(db: DbExecutor, userId: string): Promise<AutomationRecord[]> {
  return db
    .select()
    .from(automations)
    .where(and(eq(automations.userId, userId), isNull(automations.deletedAt), ne(automations.state, 'ended')))
    .orderBy(sql`${automations.nextCheckAt} ASC NULLS LAST`, asc(automations.createdAt), asc(automations.id));
}

/** 내 자동화의 신호·실행 이력(새것부터). 남의 것이면 null. */
export async function automationHistory(db: DbExecutor, userId: string, id: string): Promise<WireAutomationRun[] | null> {
  const [mine] = await db.select({ id: automations.id }).from(automations).where(and(eq(automations.id, id), eq(automations.userId, userId), isNull(automations.deletedAt)));
  if (!mine) return null;
  const rows = await db
    .select({ event: automationEvents, run: scheduleRuns })
    .from(automationEvents)
    .leftJoin(scheduleRuns, eq(scheduleRuns.id, automationEvents.runId))
    .where(eq(automationEvents.automationId, id))
    .orderBy(desc(automationEvents.createdAt), desc(automationEvents.id))
    .limit(AUTOMATION_RUNS_MAX);
  return rows.map(({ event, run }) => ({
    id: event.id,
    at: event.createdAt.toISOString(),
    status: run?.status ?? event.status,
    startedAt: run?.startedAt?.toISOString() ?? null,
    finishedAt: run?.finishedAt?.toISOString() ?? null,
  }));
}

/** 시험용: 다음 확인을 지금으로 당긴다. 도는 확인의 임대는 두어, 끝난 뒤에 돈다. `end` 는 끝나는 때가 있는 것의 그 때도 당긴다. */
export async function pullAutomation(db: DbExecutor, userId: string, id: string, now: Date, o: { end?: boolean } = {}): Promise<void> {
  const ended = sql`CASE WHEN ${automations.options} ? 'endsAt' THEN jsonb_set(${automations.options}, '{endsAt}', to_jsonb(${now.toISOString()}::text)) ELSE ${automations.options} END`;
  const rows = await db
    .update(automations)
    .set({ nextCheckAt: now, ...(o.end ? { options: ended } : {}) })
    .where(and(eq(automations.id, id), eq(automations.userId, userId), eq(automations.state, 'on'), isNull(automations.deletedAt)))
    .returning({ id: automations.id });
  if (rows.length === 0) throw new ScheduleError('not_found');
}
