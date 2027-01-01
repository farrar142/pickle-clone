// 실행 하나의 일생(시작·준비·놓침·끝)과 예약 알림. 엔진(`engine.ts`)·작업 실행(`taskRun.ts`)·자동화가 함께 쓴다.
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { automations, scheduleRuns, schedules, users, type DbExecutor } from '@pickle/db';
import { cancelAutomationRunsTx, cancelRunsTx, isSuspended, postMessage, publishEvent, UNFINISHED_RUNS, type ScheduleRow, type ScheduleRunRow, type ScheduleRunStatus } from '@pickle/events';
import { instantOf, isMissed, parseScheduleRule } from '@pickle/protocol';
import type { FeatureDeps } from '../base/feature.js';
import { markColumns, type Marks } from '../base/marks.js';
import { automationMarks } from '../base/automationMarks.js';
import { forgetCall, storedCallOf } from './storedCall.js';

/** 「줄섬」이 이만큼 남아 있으면 큐에 다시 넣는다. */
export const REQUEUE_AFTER_MS = 60_000;
/** 하루 실행(사람당). */
export const DAILY_RUN_MAX = 20;
export const FAILURES_MAX = 5;

export const NOTICE_TITLE = '예약한 작업을 확인해 주세요';

/** 예약 일이 잘못됐음을 채팅 한 줄과 알림으로 알린다. `clientId` 가 같으면 한 번만 간다. */
export async function notifySchedule(deps: FeatureDeps, o: { userId: string; scheduleId: string; clientId: string; text: string; modelText?: string; pushTitle?: string; body?: { external?: boolean; record?: string }; marks: Marks }): Promise<void> {
  const { created } = await postMessage(deps.db, deps.redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: o.text, ...(o.modelText ? { modelText: o.modelText } : {}), ...o.body }, clientId: o.clientId, ...markColumns(o.marks) });
  if (created) await deps.push.sendNotice?.(o.userId, { type: 'schedule', scheduleId: o.scheduleId, title: o.pushTitle ?? NOTICE_TITLE });
}

export const missedText = (title: string) => `제때 하지 못했어요: 「${title}」`;

export interface RunWithSchedule {
  run: ScheduleRunRow;
  schedule: ScheduleRow;
}

async function loadRun(deps: FeatureDeps, runId: string): Promise<(RunWithSchedule & { timezone: string }) | null> {
  const [row] = await deps.db
    .select({ run: scheduleRuns, schedule: schedules, timezone: users.timezone })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .innerJoin(users, eq(users.id, schedules.userId))
    .where(eq(scheduleRuns.id, runId));
  return row ?? null;
}

export const dueAt = (run: ScheduleRunRow, timeZone: string): Date => run.deliverAt ?? instantOf(run.slot, timeZone);

export const ruleOf = (s: ScheduleRow) => parseScheduleRule(s.rule)!;

/** 놓친 실행을 닫는다. 놓친 한 번짜리는 채팅에 알린다. */
export async function missRun(deps: FeatureDeps, r: RunWithSchedule): Promise<void> {
  if (!(await finishRun(deps, r.run.id, 'missed'))) return;
  if (ruleOf(r.schedule).every === 'once' && storedCallOf(r.schedule)) await forgetCall(deps.db, r.schedule.id);
  if (ruleOf(r.schedule).every === 'once') await notifySchedule(deps, { userId: r.schedule.userId, scheduleId: r.schedule.id, clientId: `schedule-missed:${r.run.id}`, text: missedText(r.schedule.title), marks: r.schedule });
}

/** 「줄섬」 → 「도는 중」. 이미 누가 잡았거나 취소·놓침이면 null. */
export async function startRun(deps: FeatureDeps, runId: string): Promise<RunWithSchedule | null> {
  const found = await loadRun(deps, runId);
  if (!found || found.run.status !== 'queued') return null;
  // 정지한 동안에는 시작하지도 보내지도 않는다. 실행은 남아 풀린 뒤의 정리가 본다.
  if (await isSuspended(deps.db, found.schedule.userId)) return null;
  const now = deps.now();
  if (found.schedule.deletedAt) {
    await finishRun(deps, runId, 'cancelled');
    return null;
  }
  if (isMissed(found.schedule.kind, ruleOf(found.schedule), dueAt(found.run, found.timezone), now)) {
    await missRun(deps, found);
    return null;
  }
  const [run] = await deps.db
    .update(scheduleRuns)
    .set({ status: 'running', startedAt: now, heartbeatAt: now })
    .where(and(eq(scheduleRuns.id, runId), eq(scheduleRuns.status, 'queued')))
    .returning();
  return run ? { run, schedule: found.schedule } : null;
}

/** 오래 도는 실행은 5분보다 자주 부른다. */
export async function heartbeatRun(deps: FeatureDeps, runId: string): Promise<void> {
  await deps.db.update(scheduleRuns).set({ heartbeatAt: deps.now() }).where(and(eq(scheduleRuns.id, runId), eq(scheduleRuns.status, 'running')));
}

/** 브리핑 준비 끝: 「보낼 때 대기」. 그새 끝났거나 취소됐으면 false(요약은 버린다). */
export async function readyRun(deps: FeatureDeps, runId: string, summary: string | null): Promise<boolean> {
  const rows = await deps.db.update(scheduleRuns).set({ status: 'delivering', summary }).where(and(eq(scheduleRuns.id, runId), eq(scheduleRuns.status, 'running'))).returning({ id: scheduleRuns.id });
  return rows.length > 0;
}

/** 지연 job 이 보낼 실행(준비가 끝났든 아니든). 끝났거나 취소·놓침이면 null. 보낸 뒤 `finishRun` 을 부른다. */
export async function deliverableRun(deps: FeatureDeps, runId: string): Promise<RunWithSchedule | null> {
  const found = await loadRun(deps, runId);
  if (!found || !(['queued', 'running', 'delivering'] as ScheduleRunStatus[]).includes(found.run.status) || found.schedule.deletedAt) return null;
  if (await isSuspended(deps.db, found.schedule.userId)) return null;
  if (!isMissed(found.schedule.kind, ruleOf(found.schedule), dueAt(found.run, found.timezone), deps.now())) return found;
  await missRun(deps, found);
  return null;
}

export type RunOutcome = 'succeeded' | 'failed' | 'skipped' | 'missed' | 'cancelled' | 'expired';

/** 실행을 끝낸다. 이미 끝났으면 false. 성공·실패는 연속 실패를 세고, 다섯 번이면 일시중지하고 알린다. */
export async function finishRun(deps: FeatureDeps, runId: string, outcome: RunOutcome): Promise<boolean> {
  const now = deps.now();
  const out = await deps.db.transaction(async (tx) => {
    const [run] = await tx
      .update(scheduleRuns)
      .set({ status: outcome, finishedAt: now, summary: null })
      .where(and(eq(scheduleRuns.id, runId), inArray(scheduleRuns.status, UNFINISHED_RUNS)))
      .returning({ scheduleId: scheduleRuns.scheduleId, automationId: scheduleRuns.automationId });
    if (!run) return null;
    if (run.automationId) return { automation: await countAutomationFailure(tx, run.automationId, outcome, now) };
    const failures = outcome === 'failed' ? sql`${schedules.failures} + 1` : outcome === 'succeeded' ? 0 : schedules.failures;
    const [s] = await tx.update(schedules).set({ failures }).where(eq(schedules.id, run.scheduleId!)).returning();
    const paused = outcome === 'failed' && s!.failures >= FAILURES_MAX && s!.state === 'on' && !s!.deletedAt;
    if (paused) {
      await tx.update(schedules).set({ state: 'paused', nextAt: null, version: s!.version + 1 }).where(eq(schedules.id, s!.id));
      await cancelRunsTx(tx, s!.id, now, { running: false });
    }
    return { s: s!, paused };
  });
  if (!out) return false;
  if (out.automation) {
    const { a, paused } = out.automation;
    await publishEvent(deps.db, deps.redis, a.userId, 'schedule.updated', { scheduleId: a.id });
    if (paused) await notifySchedule(deps, { userId: a.userId, scheduleId: a.id, clientId: `schedule-failed:${runId}`, text: `잇따라 실패해 멈췄어요: 「${a.title}」`, marks: automationMarks(a) });
    return true;
  }
  await publishEvent(deps.db, deps.redis, out.s.userId, 'schedule.updated', { scheduleId: out.s.id });
  if (out.paused) await notifySchedule(deps, { userId: out.s.userId, scheduleId: out.s.id, clientId: `schedule-failed:${runId}`, text: `잇따라 실패해 멈췄어요: 「${out.s.title}」`, marks: out.s });
  return true;
}

/** 자동화 실행의 결과를 자동화에 센다. 다섯 번 잇따라 실패하면 멈춘다. */
async function countAutomationFailure(tx: DbExecutor, automationId: string, outcome: RunOutcome, now: Date) {
  const failures = outcome === 'failed' ? sql`${automations.failures} + 1` : outcome === 'succeeded' ? 0 : automations.failures;
  const [a] = await tx.update(automations).set({ failures }).where(eq(automations.id, automationId)).returning();
  const paused = outcome === 'failed' && a!.failures >= FAILURES_MAX && a!.state === 'on' && !a!.deletedAt;
  if (paused) {
    await tx.update(automations).set({ state: 'paused', pausedReason: 'failures', nextCheckAt: null, version: a!.version + 1 }).where(eq(automations.id, automationId));
    await cancelAutomationRunsTx(tx, automationId, now, { running: false });
  }
  return { a: a!, paused };
}

/** 할 일을 다 한 예약(답장이 온 확인 등)을 끝낸다. */
export async function endSchedule(deps: FeatureDeps, scheduleId: string): Promise<void> {
  const [s] = await deps.db.update(schedules).set({ state: 'ended', nextAt: null }).where(and(eq(schedules.id, scheduleId), isNull(schedules.deletedAt), ne(schedules.state, 'ended'))).returning({ userId: schedules.userId });
  if (s) await publishEvent(deps.db, deps.redis, s.userId, 'schedule.updated', { scheduleId });
}
