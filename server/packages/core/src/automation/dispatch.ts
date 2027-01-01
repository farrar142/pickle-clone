// 신호 하나를 말풍선·알림·작업으로 잇는다(명세 11 §5). 여러 번 불러도 하나다.
import { and, asc, count, eq, gte, inArray, isNotNull, isNull, lt, ne, notInArray } from 'drizzle-orm';
import { logFailure } from '@pickle/agent';
import { automationEvents, automations, scheduleRuns, users, type DbExecutor } from '@pickle/db';
import { lockScheduleOwner, optionsOf, publishEvent, runsOfDay, UNFINISHED_RUNS, usageStanding } from '@pickle/events';
import { MISS_AFTER_MS, wallTime } from '@pickle/protocol';
import { callsLater } from '../base/contactGate.js';
import { unusableCallText } from '../schedule/storedCall.js';
import type { FeatureDeps } from '../base/feature.js';
import { markColumns } from '../base/marks.js';
import { DAILY_RUN_MAX, notifySchedule } from '../schedule/runs.js';
import { createRunTaskTx, openRunTask } from '../schedule/taskRun.js';
import type { AutomationRow } from '../base/automationContract.js';
import { automationMarks, isOutsideTriggered } from '../base/automationMarks.js';
import { noticeSignal } from './notices.js';

/** 메일·일정·웹이 시작한 작업의 자동화마다 하루 횟수(명세 11 §6). */
export const TRIGGERED_RUNS_PER_DAY = 5;
const DAY = 24 * 60 * 60_000;

/** 한 번만 알리는 자동화를 끝낸다. 도는 실행은 그대로 끝난다. */
async function endOnce(db: DbExecutor, a: AutomationRow): Promise<void> {
  if (optionsOf(a).repeat === 'once') await db.update(automations).set({ state: 'ended', nextCheckAt: null }).where(and(eq(automations.id, a.id), eq(automations.state, 'on')));
}

const settle = async (db: DbExecutor, eventId: string, status: 'delivered' | 'skipped'): Promise<boolean> =>
  (await db.update(automationEvents).set({ status }).where(and(eq(automationEvents.id, eventId), eq(automationEvents.status, 'new'))).returning({ id: automationEvents.id })).length > 0;

/** 알림 말풍선 하나와 폰. 바깥 신호의 글은 `external` 로 남긴다. 하루 한도·묶기는 `noticeSignal` 이 정한다. */
async function notify(deps: FeatureDeps, a: AutomationRow, event: { id: string; summary: string | null }): Promise<void> {
  const outside = isOutsideTriggered(a);
  await noticeSignal(deps, {
    userId: a.userId,
    automationId: a.id,
    eventId: event.id,
    message: {
      role: 'pickle',
      kind: 'text',
      body: { text: `자동화 「${a.title}」\n${event.summary ?? a.instruction}`, automationId: a.id, ...(outside ? { external: true } : {}) },
      ...markColumns(automationMarks(a)),
    },
  });
}

type Start = { kind: 'wait' } | { kind: 'skip'; limit: boolean } | { kind: 'run'; taskId: string };

/** 작업 실행: 신호 행을 잠그고 `run_id` 가 빈 때만, 실행·작업·`run_id` 를 한 트랜잭션에 적는다. */
async function startTask(deps: FeatureDeps, a: AutomationRow, eventId: string): Promise<Start | null> {
  const now = deps.now();
  const exhausted = (await usageStanding(deps.db, a.userId, now)) !== 'ok';
  return deps.db.transaction(async (tx) => {
    const user = await lockScheduleOwner(tx, a.userId);
    const [event] = await tx.select().from(automationEvents).where(eq(automationEvents.id, eventId)).for('update');
    if (!user || !event || event.status !== 'new' || event.runId) return null;
    const late = now.getTime() - event.createdAt.getTime() > MISS_AFTER_MS.repeating;
    const skip = async (limit: boolean): Promise<Start> => {
      await settle(tx, eventId, 'skipped');
      return { kind: 'skip', limit };
    };
    // 소진이면 건너뛴 것으로 끝낸다(다시 처리하지 않는다).
    if (late || exhausted) return skip(false);
    const [busy] = await tx.select({ id: scheduleRuns.id }).from(scheduleRuns).where(and(eq(scheduleRuns.automationId, a.id), inArray(scheduleRuns.status, UNFINISHED_RUNS))).limit(1);
    if (busy) return { kind: 'wait' };
    const slot = wallTime(event.createdAt, user.timezone);
    if ((await runsOfDay(tx, a.userId, slot)) >= DAILY_RUN_MAX) return skip(true);
    if (isOutsideTriggered(a)) {
      const day = new Date(Math.floor(slot.getTime() / DAY) * DAY);
      const today = and(eq(scheduleRuns.automationId, a.id), gte(scheduleRuns.slot, day), lt(scheduleRuns.slot, new Date(day.getTime() + DAY)), notInArray(scheduleRuns.status, ['skipped', 'missed', 'cancelled']));
      const [own] = await tx.select({ n: count() }).from(scheduleRuns).where(today);
      if (own!.n >= TRIGGERED_RUNS_PER_DAY) return skip(true);
      if (event.threadKey) {
        const [same] = await tx
          .select({ n: count() })
          .from(scheduleRuns)
          .innerJoin(automationEvents, eq(automationEvents.runId, scheduleRuns.id))
          .where(and(today, eq(automationEvents.threadKey, event.threadKey), ne(automationEvents.id, eventId), isNotNull(automationEvents.runId)));
        if (same!.n > 0) return skip(false);
      }
    }
    const [run] = await tx.insert(scheduleRuns).values({ automationId: a.id, slot, status: 'queued', heartbeatAt: now }).returning({ id: scheduleRuns.id });
    const taskId = await createRunTaskTx(tx, deps, { userId: a.userId, runId: run!.id, title: a.title, instruction: a.instruction, marks: automationMarks(a) });
    await tx.update(automationEvents).set({ runId: run!.id, status: 'delivered' }).where(eq(automationEvents.id, eventId));
    await endOnce(tx, a);
    return { kind: 'run', taskId };
  });
}

/** 새 신호를 잇는다. `card` 는 `event_card` 의 일정 카드(방금 적은 신호에만 있다). */
export async function dispatchEvent(deps: FeatureDeps, eventId: string, card?: () => Promise<void>): Promise<void> {
  const [found] = await deps.db
    .select({ event: automationEvents, automation: automations, timezone: users.timezone })
    .from(automationEvents)
    .innerJoin(automations, eq(automations.id, automationEvents.automationId))
    .innerJoin(users, eq(users.id, automations.userId))
    .where(and(eq(automationEvents.id, eventId), eq(automationEvents.status, 'new'), isNull(automations.deletedAt)));
  if (!found) return;
  const { event, automation: a } = found;
  if (a.state !== 'on') return void (await settle(deps.db, eventId, 'skipped'));

  if (a.action === 'task' && callsLater(a.instruction)) {
    await settle(deps.db, eventId, 'skipped');
    const day = wallTime(deps.now(), found.timezone).toISOString().slice(0, 10);
    await notifySchedule(deps, { userId: a.userId, scheduleId: a.id, clientId: `automation-call:${a.id}:${day}`, text: unusableCallText(a.title), marks: automationMarks(a) });
    return;
  }

  if (a.action === 'task') {
    const started = await startTask(deps, a, eventId);
    if (started?.kind === 'run') {
      await openRunTask(deps, { userId: a.userId, taskId: started.taskId, title: a.title });
      await publishEvent(deps.db, deps.redis, a.userId, 'schedule.updated', { scheduleId: a.id });
    } else if (started?.kind === 'skip' && started.limit) {
      // 하루에 한 번만 알린다.
      const day = wallTime(deps.now(), found.timezone).toISOString().slice(0, 10);
      await notifySchedule(deps, { userId: a.userId, scheduleId: a.id, clientId: `automation-limit:${a.id}:${day}`, text: `오늘 할 수 있는 횟수를 다 써서 건너뛰었어요: 「${a.title}」`, marks: automationMarks(a) });
    }
    return;
  }

  // 일정 카드는 모델이 읽어야 해 소진이면 건너뛴다. 알리기만 하는 규칙은 돈다.
  if (a.action === 'event_card' && card && (await usageStanding(deps.db, a.userId, deps.now())) !== 'ok') return void (await settle(deps.db, eventId, 'skipped'));

  if (a.action === 'event_card' && card) {
    await card().catch(async (e) => {
      logFailure('automation_card_failed', { automationId: a.id }, e);
      await notify(deps, a, event);
    });
  } else {
    await notify(deps, a, event);
  }
  await settle(deps.db, eventId, 'delivered');
  await endOnce(deps.db, a);
  await publishEvent(deps.db, deps.redis, a.userId, 'schedule.updated', { scheduleId: a.id });
}

/** 잇지 못한 채 남은 신호(앞 작업 대기·중간에 죽음)를 다시 잇는다. */
export async function redispatch(deps: FeatureDeps, before: Date): Promise<void> {
  const rows = await deps.db.select({ id: automationEvents.id }).from(automationEvents).where(and(eq(automationEvents.status, 'new'), lt(automationEvents.createdAt, before))).orderBy(asc(automationEvents.createdAt)).limit(200);
  for (const r of rows) await dispatchEvent(deps, r.id).catch((e) => logFailure('automation_dispatch_failed', { eventId: r.id }, e));
}
