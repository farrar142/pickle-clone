// 예약을 만들고 고치고 지우는 곳(명세 06 §5). api(`/v1/schedules`)와 worker(대화의 예약 도구·브리핑·답장 확인)가 함께 쓴다.
import { and, count, desc, eq, exists, like, gt, gte, inArray, isNull, ne, not, or, sql, type SQL } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { nextOutsideSql, automationEvents, automations, cards, scheduleRuns, schedules, users, type Db, type DbExecutor } from '@pickle/db';
import {
  briefingLeadMs,
  firstNextAt,
  BRIEFING_JITTER_MS,
  instantOf,
  nominalAt,
  nextCycleAt,
  parseScheduleRule,
  wallTime,
  withoutWhen,
  type CycleTrigger,
  type ScheduleKind,
  type ScheduleRule,
  type ScheduleState,
  type WireSchedule,
  type WireScheduleRun,
} from '@pickle/protocol';
import { assertOnRoom, triggerOf } from './automations.js';
import { publishEnvelope, publishEvent } from './bus.js';
import { lockScheduleOwner, ScheduleError, SCHEDULE_LIMITS, UNFINISHED_RUNS, INSTRUCTION_MAX, notOwnOrigin, ownOrigin, type ScheduleRunStatus } from './scheduleLimits.js';
import { postMessageTx } from './messages.js';

export type ScheduleRow = typeof schedules.$inferSelect;
export type ScheduleRunRow = typeof scheduleRuns.$inferSelect;

export const BRIEFING_TITLE = '아침 브리핑';
const DAY = 24 * 60 * 60_000;

/** 브리핑은 매일이나 매주만 된다. */
const isBriefingRule = (rule: ScheduleRule): rule is Extract<ScheduleRule, { every: 'daily' | 'weekly' }> => rule.every === 'daily' || rule.every === 'weekly';

export const leadOf = (kind: ScheduleKind, userId: string): number => (kind === 'briefing' ? briefingLeadMs(userId) : 0);

export function toWireSchedule(s: ScheduleRow): WireSchedule {
  return {
    id: s.id,
    kind: s.kind,
    madeBy: s.madeBy,
    title: s.title,
    instruction: s.instruction,
    rule: s.rule as Record<string, unknown>,
    // 브리핑의 `next_at` 은 준비를 시작하는 때다. 화면에는 보내는 때를 낸다.
    nextAt: s.state === 'on' && s.nextAt ? new Date(s.nextAt.getTime() + leadOf(s.kind, s.userId)).toISOString() : null,
    state: s.state,
    ...(s.state === 'paused' && s.pausedReason ? { pausedReason: s.pausedReason } : {}),
    version: s.version,
  };
}

export function toWireRun(r: ScheduleRunRow, timeZone: string): WireScheduleRun {
  return {
    id: r.id,
    status: r.status,
    scheduledAt: nominalAt(r, timeZone).toISOString(),
    startedAt: r.startedAt?.toISOString() ?? null,
    finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}

/** 켜진 예약 한도. `except` 는 다시 켜는 예약 자신. 자동화와 합쳐 센다(명세 11 §6). */
async function assertRoom(tx: DbExecutor, userId: string, madeBy: ScheduleRow['madeBy'], except?: string): Promise<void> {
  await assertOnRoom(tx, userId, { cyclePerDay: 0, schedule: true }, except);
  if (madeBy !== 'pickle') return;
  const [own] = await tx
    .select({ n: count() })
    .from(schedules)
    .where(and(eq(schedules.userId, userId), eq(schedules.state, 'on'), isNull(schedules.deletedAt), ne(schedules.kind, 'briefing'), eq(schedules.madeBy, 'pickle'), notOwnOrigin, ...(except ? [ne(schedules.id, except)] : [])));
  if (own!.n >= SCHEDULE_LIMITS.pickleOn) throw new ScheduleError('limit');
}

/** 끝나지 않은 실행을 취소한다. `running` 은 지울 때만. 작업이 달린 실행의 작업을 멈추는 것은 실행 쪽이 한다. */
export async function cancelRunsTx(tx: DbExecutor, scheduleId: string, now: Date, o: { running: boolean }): Promise<void> {
  const statuses: ScheduleRunStatus[] = o.running ? UNFINISHED_RUNS : ['queued', 'delivering', 'waiting'];
  await tx
    .update(scheduleRuns)
    .set({ status: 'cancelled', summary: null, finishedAt: now })
    .where(and(eq(scheduleRuns.scheduleId, scheduleId), inArray(scheduleRuns.status, statuses)));
}

const carded = (tx: DbExecutor) => exists(tx.select({ id: cards.id }).from(cards).where(eq(cards.briefingRunId, scheduleRuns.id)));

/**
 * 다음 `next_at`. 브리핑은 하루에 한 번이다: 그날 보냈거나 보내는 중인 것이 있으면(지운 예약의 것도) 다음 날로 넘긴다.
 */
async function nextAtFor(tx: DbExecutor, o: { kind: ScheduleKind; userId: string; rule: ScheduleRule; timeZone: string; now: Date }): Promise<Date | null> {
  const lead = leadOf(o.kind, o.userId);
  let nextAt = firstNextAt(o.rule, o.timeZone, o.now, lead);
  if (o.kind !== 'briefing' || !nextAt) return nextAt;
  const sent = await tx
    .select({ slot: scheduleRuns.slot, deliverAt: scheduleRuns.deliverAt })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .where(
      and(
        eq(schedules.userId, o.userId),
        eq(schedules.kind, 'briefing'),
        gt(scheduleRuns.slot, new Date(o.now.getTime() - 3 * DAY)),
        or(inArray(scheduleRuns.status, [...UNFINISHED_RUNS, 'succeeded']), carded(tx)),
      ),
    );
  const day = (at: Date) => wallTime(at, o.timeZone).toISOString().slice(0, 10);
  const days = new Set(sent.map((r) => day(nominalAt(r, o.timeZone))));
  // 회차(그곳의 날짜·시각)가 같으면 시간대를 옮겼어도 다시 돌지 않는다.
  const slots = new Set(sent.map((r) => r.slot.getTime()));
  while (nextAt) {
    const at: Date = new Date(nextAt.getTime() + lead);
    if (!days.has(day(at)) && !slots.has(wallTime(at, o.timeZone).getTime())) break;
    nextAt = firstNextAt(o.rule, o.timeZone, at, lead);
  }
  return nextAt;
}

/** 오늘(그 사람의 날짜) 브리핑을 이미 보냈는가. 지운 예약의 것도 친다. */
export async function briefingSentToday(db: DbExecutor, o: { userId: string; timeZone: string; now: Date }): Promise<boolean> {
  const sent = await db
    .select({ slot: scheduleRuns.slot, deliverAt: scheduleRuns.deliverAt })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .where(and(eq(schedules.userId, o.userId), eq(schedules.kind, 'briefing'), gt(scheduleRuns.slot, new Date(o.now.getTime() - 3 * DAY)), or(eq(scheduleRuns.status, 'succeeded'), carded(db))));
  const day = (at: Date) => wallTime(at, o.timeZone).toISOString().slice(0, 10);
  return sent.some((r) => day(nominalAt(r, o.timeZone)) === day(o.now));
}

/** 브리핑의 때가 바뀌면 아직 보내지 않은 회차를 버린다(새 때에 다시 만든다). */
async function dropUnsentTx(tx: DbExecutor, runIds: string[], now: Date): Promise<void> {
  if (runIds.length === 0) return;
  await tx
    .update(scheduleRuns)
    .set({ status: 'cancelled', summary: null, finishedAt: now })
    .where(and(inArray(scheduleRuns.id, runIds), inArray(scheduleRuns.status, UNFINISHED_RUNS), not(carded(tx))));
}

const unsentRuns = (tx: DbExecutor, scheduleId: string, now: Date) =>
  tx
    .select({ id: scheduleRuns.id, slot: scheduleRuns.slot, deliverAt: scheduleRuns.deliverAt })
    .from(scheduleRuns)
    .where(and(eq(scheduleRuns.scheduleId, scheduleId), inArray(scheduleRuns.status, UNFINISHED_RUNS), gt(scheduleRuns.deliverAt, now)));

export interface NewSchedule {
  userId: string;
  kind: ScheduleKind;
  madeBy: ScheduleRow['madeBy'];
  title: string;
  instruction?: string;
  rule: ScheduleRule;
  /** 종류가 쓰는 값(답장 확인의 메일 대화 등). */
  target?: Record<string, unknown>;
  /** 같은 대상(메일 대화, 같은 글)의 키. 피클이 만드는 것은 지웠거나 멈춘 것을 90일 동안 되살리지 않는다. */
  key?: string;
  expiresAt?: Date;
  /** 사용자가 말하지 않아도 만드는 것. 그 사이에 끄거나 거절한 사람의 브리핑은 만들지 않는다(`revived`). */
  automatic?: boolean;
  /** 고를 때 읽은 `briefing_state`. 그 뒤에 달라졌으면 만들지 않는다(`revived`): 조용히 만들지 알릴지가 이 값에 달렸다. */
  seen?: string | null;
  /** 새로 만들 때 함께 내는 피클의 말풍선. 예약과 같이 저장되거나 같이 안 된다. */
  announce?: string;
  /** 말풍선의 `body` 에 더하는 값. */
  announceBody?: { external?: boolean; record?: string };
  /** 따로 세는 예약(`target.origin`)의 상한. 주면 사용자의 상한과 피클의 상한에 세지 않는다. */
  own?: { on: number; perDay: number; lifeDays: number };
  /** 첫 때를 이 시각 뒤에서 잡는다. */
  after?: Date;
  /** 만든 쪽의 표시(명세 08 §10). */
  tainted?: boolean;
  outsideAt?: number | SQL<number> | null;
}

/** 예약을 만든다. 브리핑은 하나뿐이라 이미 있으면 그것을 돌려준다(`created: false`). 한도·꼴은 `ScheduleError`. */
export async function createSchedule(db: Db, redis: Redis, input: NewSchedule, now: Date): Promise<{ schedule: ScheduleRow; created: boolean }> {
  const rule = parseScheduleRule(input.rule);
  const instruction = (input.instruction ?? '').trim();
  const title = input.title.trim().slice(0, INSTRUCTION_MAX);
  if (!rule || !title || instruction.length > INSTRUCTION_MAX) throw new ScheduleError('invalid');
  if (input.kind === 'briefing' && !isBriefingRule(rule)) throw new ScheduleError('invalid');
  if (input.madeBy === 'pickle' && rule.every !== 'once' && rule.every !== 'daily') throw new ScheduleError('invalid');
  const out = await db.transaction(async (tx) => {
    const user = await lockScheduleOwner(tx, input.userId);
    if (!user) throw new ScheduleError('not_found');
    if (input.kind === 'briefing') {
      if (input.automatic) {
        const [mine] = await tx.select({ state: users.briefingState }).from(users).where(eq(users.id, input.userId));
        if (mine?.state === 'removed' || (input.seen !== undefined && (mine?.state ?? null) !== input.seen)) throw new ScheduleError('revived');
      }
      await tx.update(users).set({ briefingState: 'created' }).where(eq(users.id, input.userId));
      const [existing] = await tx.select().from(schedules).where(and(eq(schedules.userId, input.userId), eq(schedules.kind, 'briefing'), isNull(schedules.deletedAt)));
      if (existing) return { schedule: existing, created: false };
    } else if (input.own) {
      await assertOwnMayMake(tx, input, user.timezone, now);
    } else {
      await assertRoom(tx, input.userId, input.madeBy);
    }
    if (input.madeBy === 'pickle' && input.kind !== 'briefing' && !input.own) await assertPickleMayMake(tx, input, user.timezone, now);
    const nextAt = await nextAtFor(tx, { kind: input.kind, userId: input.userId, rule, timeZone: user.timezone, now: input.after ?? now });
    if (!nextAt) throw new ScheduleError('past');
    const life = input.madeBy === 'pickle' && input.kind !== 'briefing' ? new Date(now.getTime() + (input.own?.lifeDays ?? SCHEDULE_LIMITS.pickleLifeDays) * DAY) : null;
    const [row] = await tx
      .insert(schedules)
      .values({
        userId: input.userId,
        kind: input.kind,
        madeBy: input.madeBy,
        title,
        instruction,
        rule,
        anchorDay: rule.every === 'monthly' ? rule.day : null,
        tainted: input.tainted ?? false,
        outsideAt: input.tainted ? (input.outsideAt ?? nextOutsideSql) : null,
        nextAt,
        target: input.key ? { ...input.target, key: input.key } : (input.target ?? null),
        expiresAt: life && input.expiresAt ? new Date(Math.min(life.getTime(), input.expiresAt.getTime())) : (input.expiresAt ?? life),
        createdAt: now,
      })
      .returning();
    const notice = input.announce
      ? await postMessageTx(tx, { userId: input.userId, role: 'pickle', kind: 'text', body: { text: input.announce, scheduleId: row!.id, scheduleKind: input.kind, ...input.announceBody }, clientId: `schedule:${row!.id}` })
      : null;
    return { schedule: row!, created: true, env: notice?.env };
  });
  if (out.env) await publishEnvelope(redis, input.userId, out.env);
  if (out.created) await publishEvent(db, redis, input.userId, 'schedule.updated', { scheduleId: out.schedule.id });
  return out;
}

/** 갈래마다 따로 센다(명세 22 §9). 같은 대상은 울렸거나 멈춘 것, 지운 지 90일 안의 것이면 다시 만들지 않는다. 답장 확인은 끝난 대화도 다시 보내면 잡는다. */
async function assertOwnMayMake(tx: DbExecutor, input: NewSchedule, timeZone: string, now: Date): Promise<void> {
  const own = input.own!;
  const origin = String((input.target as { origin?: string } | undefined)?.origin);
  const mine = and(eq(schedules.userId, input.userId), sql`${schedules.target}->>'origin' = ${origin}`);
  if (input.key) {
    const since = new Date(now.getTime() - SCHEDULE_LIMITS.reviveDays * DAY);
    const live = origin === 'reply_check' ? and(isNull(schedules.deletedAt), inArray(schedules.state, ['on', 'paused'])) : isNull(schedules.deletedAt);
    const [blocked] = await tx.select({ id: schedules.id }).from(schedules).where(and(mine, sql`${schedules.target}->>'key' = ${input.key}`, or(live, gt(schedules.deletedAt, since)))).limit(1);
    if (blocked) throw new ScheduleError('revived');
  }
  const [on] = await tx.select({ n: count() }).from(schedules).where(and(mine, isNull(schedules.deletedAt), inArray(schedules.state, ['on', 'paused'])));
  const today = wallTime(now, timeZone);
  today.setUTCHours(0, 0, 0, 0);
  const [made] = await tx.select({ n: count() }).from(schedules).where(and(mine, gte(schedules.createdAt, instantOf(today, timeZone))));
  if (on!.n >= own.on || made!.n >= own.perDay) throw new ScheduleError('limit');
}

async function assertPickleMayMake(tx: DbExecutor, input: NewSchedule, timeZone: string, now: Date): Promise<void> {
  const today = wallTime(now, timeZone);
  today.setUTCHours(0, 0, 0, 0);
  const [made] = await tx
    .select({ n: count() })
    .from(schedules)
    .where(and(eq(schedules.userId, input.userId), eq(schedules.madeBy, 'pickle'), ne(schedules.kind, 'briefing'), notOwnOrigin, gte(schedules.createdAt, instantOf(today, timeZone))));
  if (made!.n >= SCHEDULE_LIMITS.pickleNewPerDay) throw new ScheduleError('limit');
  if (!input.key) return;
  const since = new Date(now.getTime() - SCHEDULE_LIMITS.reviveDays * DAY);
  const [blocked] = await tx
    .select({ id: schedules.id })
    .from(schedules)
    .where(
      and(
        eq(schedules.userId, input.userId),
        eq(schedules.kind, input.kind),
        sql`${schedules.target}->>'key' = ${input.key}`,
        or(and(isNull(schedules.deletedAt), inArray(schedules.state, ['on', 'paused'])), gt(schedules.deletedAt, since)),
      ),
    )
    .limit(1);
  if (blocked) throw new ScheduleError('revived');
}

export interface SchedulePatch {
  userId: string;
  id: string;
  /** 주면 지금 판과 같아야 한다. */
  version?: number;
  state?: 'on' | 'paused';
  rule?: unknown;
  instruction?: string;
  /** 고친 쪽의 표시. 켜기만 한다(명세 08 §10). */
  tainted?: boolean;
  outsideAt?: number | SQL<number> | null;
}

async function lockMine(tx: DbExecutor, userId: string, id: string): Promise<{ row: ScheduleRow; timezone: string }> {
  const user = await lockScheduleOwner(tx, userId);
  const [row] = await tx
    .select()
    .from(schedules)
    .where(and(eq(schedules.id, id), eq(schedules.userId, userId), isNull(schedules.deletedAt)))
    .for('update');
  if (!user || !row) throw new ScheduleError('not_found');
  return { row, timezone: user.timezone };
}

/**
 * 고치기·멈추기·다시 시작. 도는 실행은 시작할 때의 내용으로 끝나고, 멈추면 아직 돌지 않는 실행을 취소한다.
 * 끝난 예약은 때를 새로 주면 다시 켜진다.
 */
export async function updateSchedule(db: Db, redis: Redis, patch: SchedulePatch, now: Date): Promise<ScheduleRow> {
  const saved = await db.transaction(async (tx) => {
    const { row, timezone } = await lockMine(tx, patch.userId, patch.id);
    if (patch.version !== undefined && patch.version !== row.version) throw new ScheduleError('version');
    const set: Omit<Partial<typeof schedules.$inferInsert>, 'outsideAt'> & { outsideAt?: SQL } = { version: row.version + 1, ...(patch.tainted ? { tainted: true, outsideAt: sql`greatest(${schedules.outsideAt}, (${patch.outsideAt ?? nextOutsideSql})::bigint)` } : {}) };
    let rule = parseScheduleRule(row.rule)!;
    if (patch.rule !== undefined) {
      const next = parseScheduleRule(patch.rule);
      if (!next || (row.kind === 'briefing' && !isBriefingRule(next)) || (row.kind === 'check_reply')) throw new ScheduleError('invalid');
      if (row.madeBy === 'pickle' && row.kind !== 'briefing' && next.every !== 'once' && next.every !== 'daily') throw new ScheduleError('invalid');
      // 담을 것 없이 온 브리핑 규칙(옛 앱의 매주 고치기)은 있던 것을 지킨다.
      if (isBriefingRule(next) && row.kind === 'briefing' && !next.include && isBriefingRule(rule) && rule.include) next.include = rule.include;
      const moved = next.time !== rule.time || next.every !== rule.every || (next.every === 'weekly' && rule.every === 'weekly' && next.weekday !== rule.weekday);
      if (row.kind === 'briefing' && moved) await dropUnsentTx(tx, (await unsentRuns(tx, row.id, now)).map((r) => r.id), now);
      rule = next;
      set.rule = next;
      set.anchorDay = next.every === 'monthly' ? next.day : null;
    }
    if (patch.instruction !== undefined) {
      const text = patch.instruction.trim();
      if (row.kind === 'check_reply' || text.length > INSTRUCTION_MAX || (!text && row.kind !== 'briefing')) throw new ScheduleError('invalid');
      set.instruction = text;
      if (row.kind !== 'briefing') set.title = text;
    }
    // 시각을 고치면 할 일과 이름에 남은 옛 때의 말을 뺀다.
    const retimed = patch.rule !== undefined && JSON.stringify(rule) !== JSON.stringify(parseScheduleRule(row.rule));
    const sameWords = patch.instruction === undefined || patch.instruction.trim() === row.instruction;
    if (retimed && sameWords && (row.kind === 'task' || row.kind === 'reminder') && !(row.target as { call?: unknown } | null)?.call) {
      set.instruction = withoutWhen(row.instruction);
      set.title = withoutWhen(row.title);
    }
    const state: ScheduleState = patch.state ?? (row.state === 'ended' && patch.rule !== undefined ? 'on' : row.state);
    if (state === 'on' && (row.state !== 'on' || patch.rule !== undefined)) {
      if (row.state !== 'on' && row.kind !== 'briefing' && !ownOrigin(row)) await assertRoom(tx, patch.userId, row.madeBy, row.id);
      const nextAt = await nextAtFor(tx, { kind: row.kind, userId: row.userId, rule, timeZone: timezone, now });
      if (!nextAt) throw new ScheduleError('past');
      set.nextAt = nextAt;
      if (row.state !== 'on') set.failures = 0;
      // 먼저 말하기를 꺼 둔 동안이라도 직접 다시 시작한 것은 울린다(명세 22 §9).
      if (row.state !== 'on' && (row.kind === 'check_reply' || ownOrigin(row))) set.target = sql`${schedules.target} || '{"kept": true}'::jsonb`;
    }
    if (state === 'paused' && row.state === 'ended') throw new ScheduleError('invalid');
    set.state = state;
    if (patch.state !== undefined) set.pausedReason = null;
    if (state === 'paused') set.nextAt = null;
    if (state === 'paused' && row.state === 'on') await cancelRunsTx(tx, row.id, now, { running: false });
    if (row.kind === 'briefing' && patch.state !== undefined) await tx.update(users).set({ briefingState: patch.state === 'on' ? 'created' : 'removed' }).where(eq(users.id, patch.userId));
    const [updated] = await tx.update(schedules).set(set).where(eq(schedules.id, row.id)).returning();
    return updated!;
  });
  await publishEvent(db, redis, patch.userId, 'schedule.updated', { scheduleId: saved.id });
  return saved;
}

/** 지운다. 행은 90일 되살리기 금지에 쓰려고 남기고 할 일은 비운다. 도는 실행까지 취소한다. */
export async function removeSchedule(db: Db, redis: Redis, o: { userId: string; id: string }, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const { row } = await lockMine(tx, o.userId, o.id);
    await tx.update(schedules).set({ deletedAt: now, instruction: '', nextAt: null, version: row.version + 1, target: sql`${schedules.target} - 'call' - 'say' - 'from' - 'subject'` }).where(eq(schedules.id, row.id));
    await cancelRunsTx(tx, row.id, now, { running: true });
    if (row.kind === 'briefing') await tx.update(users).set({ briefingState: 'removed' }).where(eq(users.id, o.userId));
  });
  await publishEvent(db, redis, o.userId, 'schedule.updated', { scheduleId: o.id });
}

/** 켜진 주기 자동화의 다음 때를 다시 잡는다. 예약처럼 돈 날짜·시각은 새 시간대에서 다시 돌지 않는다. */
async function moveCycles(tx: DbExecutor, o: { userId: string; from: string; to: string; now: Date }): Promise<string[]> {
  const rows = await tx
    .select()
    .from(automations)
    .where(and(eq(automations.userId, o.userId), eq(automations.state, 'on'), isNull(automations.deletedAt), gt(automations.nextCheckAt, o.now), sql`${automations.trigger}->>'type' = 'cycle'`))
    .for('update');
  const dateIn = (at: Date, timeZone: string) => wallTime(at, timeZone).toISOString().slice(0, 10);
  const ids: string[] = [];
  for (const row of rows) {
    const trigger = triggerOf(row) as CycleTrigger;
    const at = row.nextCheckAt!.getTime();
    // 몇 시간마다 도는 것은 간격은 그대로이고 뺀 요일만 새 시간대로 본다.
    let next = trigger.every === 'hours' ? nextCycleAt(trigger, o.to, new Date(at - 1), new Date(at - trigger.hours * 3_600_000)) : nextCycleAt(trigger, o.to, o.now);
    if (trigger.every === 'weekdays') {
      const [last] = await tx.select({ key: automationEvents.dedupeKey }).from(automationEvents).where(and(eq(automationEvents.automationId, row.id), like(automationEvents.dedupeKey, 'cycle:%'))).orderBy(desc(automationEvents.createdAt)).limit(1);
      if (last && dateIn(new Date(last.key.slice('cycle:'.length)), o.from) === dateIn(next, o.to)) next = nextCycleAt(trigger, o.to, next);
    }
    if (next.getTime() === at) continue;
    await tx.update(automations).set({ nextCheckAt: next }).where(eq(automations.id, row.id));
    ids.push(row.id);
  }
  return ids;
}

/** 앱이 보낸 시간대를 적고, 바뀌었으면 켜진 예약의 다음 때를 다시 잡는다. 이미 때가 된 것은 그대로 둔다. */
export async function setTimeZone(db: Db, redis: Redis, userId: string, timeZone: string, now: Date): Promise<boolean> {
  const moved = await db.transaction(async (tx) => {
    const [before] = await tx.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).for('update');
    const [changed] = await tx.update(users).set({ timezone: timeZone }).where(and(eq(users.id, userId), ne(users.timezone, timeZone))).returning({ id: users.id });
    if (!changed) return null;
    const rows = await tx
      .select()
      .from(schedules)
      // 브리핑은 준비를 시작했어도 보내는 때가 남았으면 다시 잡는다.
      .where(and(eq(schedules.userId, userId), eq(schedules.state, 'on'), isNull(schedules.deletedAt), gt(schedules.nextAt, new Date(now.getTime() - DAY))))
      .for('update');
    const ids: string[] = [];
    for (const row of rows) {
      const rule = parseScheduleRule(row.rule);
      if (!rule || row.nextAt!.getTime() + leadOf(row.kind, userId) <= now.getTime()) continue;
      if (row.kind === 'briefing') {
        const moved = (await unsentRuns(tx, row.id, now)).filter((r) => Math.abs(instantOf(r.slot, timeZone).getTime() - r.deliverAt!.getTime()) > BRIEFING_JITTER_MS);
        await dropUnsentTx(tx, moved.map((r) => r.id), now);
      }
      // 지난 한 번짜리(동쪽으로 옮긴 경우)는 지금 때가 된 것으로 둔다.
      const nextAt = (await nextAtFor(tx, { kind: row.kind, userId, rule, timeZone, now })) ?? now;
      if (nextAt.getTime() === row.nextAt!.getTime()) continue;
      await tx.update(schedules).set({ nextAt }).where(eq(schedules.id, row.id));
      ids.push(row.id);
    }
    return [...ids, ...(await moveCycles(tx, { userId, from: before!.timezone, to: timeZone, now }))];
  });
  for (const scheduleId of moved ?? []) await publishEvent(db, redis, userId, 'schedule.updated', { scheduleId });
  return moved !== null;
}

/** 시험용(`DEV_CLOCK_ALLOW`): 그 예약의 때를 지금으로 당긴다. 브리핑은 보내는 때도 지금이다. */
export async function pullSchedule(db: Db, userId: string, id: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const { row } = await lockMine(tx, userId, id);
    if (row.state === 'paused') throw new ScheduleError('invalid');
    const target = row.kind === 'briefing' ? { ...(row.target as Record<string, unknown> | null), dueNow: true } : row.target;
    await tx.update(schedules).set({ state: 'on', nextAt: now, target }).where(eq(schedules.id, row.id));
  });
}
