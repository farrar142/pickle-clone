// 예약 엔진·알림(schedule.reminder)·정리(#477). 때 계산은 `@pickle/protocol` 의 `scheduleRule`, 만들고 고치는 것은 `@pickle/events` 의 `schedules` 다.
import { and, asc, count, desc, eq, exists, inArray, isNotNull, isNull, lt, lte, ne, notExists, notInArray, sql } from 'drizzle-orm';
import { automations, cards, connections, scheduleRuns, schedules, users, type DbExecutor } from '@pickle/db';
import { cancelAutomationRunsTx, cancelRunsTx, leadOf, lockScheduleOwner, postMessage, publishEvent, runsOfDay, SCHEDULE_LIMITS, UNFINISHED_RUNS, type ScheduleRow, type ScheduleRunRow, type ScheduleRunStatus } from '@pickle/events';
import { firstNextAt, instantOf, isMissed, parseScheduleRule, planDue, wallTime, type ScheduleKind } from '@pickle/protocol';
import type { FeatureDeps, WorkerFeature } from '../feature.js';
import { markColumns, type Marks } from '../marks.js';
import { automationMarks } from '../automation/dispatch.js';
import { callsLater } from '../contactGate.js';
import { forgetCall, storedCallOf, unusableCallText } from '../voice/storedCall.js';
import { closeDroppedRuns, createRunTaskTx, openRunTask, sweepTaskRuns } from './taskRun.js';

/** 지금 돌릴 수 있는 종류. 빠진 종류는 때가 돼도 잡지 않는다. 예약한 작업(`task`)은 `taskRun.ts` 가 작업으로 돌린다. */
export const RUNNABLE_KINDS: ScheduleKind[] = ['reminder', 'briefing', 'check_reply', 'task'];
/** 「줄섬」이 이만큼 남아 있으면 큐에 다시 넣는다. */
export const REQUEUE_AFTER_MS = 60_000;
/** 작업이 없는 「도는 중」은 소식이 이만큼 멎으면 실패다. */
export const STALL_AFTER_MS = 5 * 60_000;
/** 하루 실행(사람당). */
export const DAILY_RUN_MAX = 20;
export const FAILURES_MAX = 5;
export const SKIPS_TO_TELL = 3;
const RUN_KEEP_MS = 30 * 24 * 60 * 60_000;
const CLAIM_BATCH = 200;
const DAY = 24 * 60 * 60_000;

export const NOTICE_TITLE = '예약한 작업을 확인해 주세요';
export const REMINDER_TITLE = '예약한 알림이 있어요';

/** 예약 일이 잘못됐음을 채팅 한 줄과 알림으로 알린다. `clientId` 가 같으면 한 번만 간다. */
export async function notifySchedule(deps: FeatureDeps, o: { userId: string; scheduleId: string; clientId: string; text: string; modelText?: string; pushTitle?: string; marks: Marks }): Promise<void> {
  const { created } = await postMessage(deps.db, deps.redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: o.text, ...(o.modelText ? { modelText: o.modelText } : {}) }, clientId: o.clientId, ...markColumns(o.marks) });
  if (created) await deps.push.sendNotice?.(o.userId, { type: 'schedule', scheduleId: o.scheduleId, title: o.pushTitle ?? NOTICE_TITLE });
}

const missedText = (title: string) => `제때 하지 못했어요: 「${title}」`;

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

const dueAt = (run: ScheduleRunRow, timeZone: string): Date => run.deliverAt ?? instantOf(run.slot, timeZone);

const ruleOf = (s: ScheduleRow) => parseScheduleRule(s.rule)!;

/** 놓친 실행을 닫는다. 놓친 한 번짜리는 채팅에 알린다. */
async function missRun(deps: FeatureDeps, r: RunWithSchedule): Promise<void> {
  if (!(await finishRun(deps, r.run.id, 'missed'))) return;
  if (ruleOf(r.schedule).every === 'once' && storedCallOf(r.schedule)) await forgetCall(deps.db, r.schedule.id);
  if (ruleOf(r.schedule).every === 'once') await notifySchedule(deps, { userId: r.schedule.userId, scheduleId: r.schedule.id, clientId: `schedule-missed:${r.run.id}`, text: missedText(r.schedule.title), marks: r.schedule });
}

/** 「줄섬」 → 「도는 중」. 이미 누가 잡았거나 취소·놓침이면 null. */
export async function startRun(deps: FeatureDeps, runId: string): Promise<RunWithSchedule | null> {
  const found = await loadRun(deps, runId);
  if (!found || found.run.status !== 'queued') return null;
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

/** 실행을 `schedule` 큐에 넣는다. 브리핑은 보내는 때의 지연 job 도 함께. 같은 job id 가 있으면 큐가 무시한다. */
async function enqueueRun(deps: FeatureDeps, r: { id: string; kind: ScheduleKind; userId: string; deliverAt: Date | null }, prepare = true): Promise<void> {
  if (prepare) {
    const kind = r.kind === 'briefing' ? 'briefing' : r.kind === 'check_reply' ? 'check_reply' : 'reminder';
    await deps.queues.schedule.add(kind, { kind, runId: r.id, userId: r.userId }, { jobId: `run-${r.id}` });
  }
  // 보낼 때가 이미 됐으면 지연 job 을 두지 않는다: 준비와 겹치면 요약 없이 나간다. 준비가 끝나며 보낸다.
  if (r.deliverAt && !(prepare && r.deliverAt <= deps.now())) {
    await deps.queues.schedule.add('briefing_deliver', { kind: 'briefing_deliver', runId: r.id, userId: r.userId }, { jobId: `deliver-${r.id}`, delay: Math.max(0, r.deliverAt.getTime() - deps.now().getTime()) });
  }
}

/** 예정된 순서, 같은 때면 사용자를 돌아가며. */
export function fairOrder<T extends { userId: string; nextAt: Date | null }>(due: T[]): T[] {
  const turns = new Map<string, number>();
  return due
    .map((d) => {
      const key = `${d.userId}:${d.nextAt!.getTime()}`;
      const turn = turns.get(key) ?? 0;
      turns.set(key, turn + 1);
      return { d, turn };
    })
    .sort((a, b) => a.d.nextAt!.getTime() - b.d.nextAt!.getTime() || a.turn - b.turn)
    .map((x) => x.d);
}

interface Claimed {
  schedule: ScheduleRow;
  run: ScheduleRunRow;
  /** 예약한 작업이면 만든 작업. */
  taskId: string | null;
  /** 채팅에 알릴 것. */
  tell: string | null;
  /** 정한 때의 전화. 카드는 전화 기능의 정리가 올린다(`voice/scheduledCall.ts`). */
  phone: boolean;
}

/** 때가 된 예약 하나를 잡아 실행 행을 넣고 `next_at` 을 옮긴다. 다른 정리가 잡았거나 같은 회차가 있으면 null. */
async function claim(deps: FeatureDeps, id: string, userId: string): Promise<Claimed | null> {
  const now = deps.now();
  const claimed = await deps.db.transaction(async (tx) => {
    const user = await lockScheduleOwner(tx, userId);
    const [s] = await tx
      .select()
      .from(schedules)
      .where(and(eq(schedules.id, id), eq(schedules.state, 'on'), isNull(schedules.deletedAt), lte(schedules.nextAt, now)))
      .for('update', { skipLocked: true });
    if (!user || !s) return null;
    const rule = ruleOf(s);
    const lead = leadOf(s.kind, s.userId);
    const { dueNow, ...target } = (s.target ?? {}) as { dueNow?: boolean } & Record<string, unknown>;
    const plan = dueNow
      ? { at: now, slot: wallTime(now, user.timezone), nextAt: firstNextAt(rule, user.timezone, now, lead) }
      : planDue(rule, user.timezone, s.nextAt!, now, lead);

    let status: ScheduleRunStatus = 'queued';
    let tell: string | null = null;
    let busy = false;
    if (isMissed(s.kind, rule, plan.at, now)) status = 'missed';
    else {
      const unfinished = await tx.select({ id: scheduleRuns.id, status: scheduleRuns.status }).from(scheduleRuns).where(and(eq(scheduleRuns.scheduleId, s.id), inArray(scheduleRuns.status, UNFINISHED_RUNS)));
      // 허락·입력을 기다리던 앞 실행은 만료시키고 새로 돈다. 그 작업을 닫는 것은 실행 쪽이다.
      const waiting = unfinished.filter((r) => r.status === 'waiting').map((r) => r.id);
      if (waiting.length > 0) await tx.update(scheduleRuns).set({ status: 'expired', finishedAt: now }).where(inArray(scheduleRuns.id, waiting));
      busy = unfinished.length > waiting.length;
      if (busy) status = 'skipped';
      else if (s.kind === 'briefing' || s.kind === 'check_reply') {
        const [c] = await tx.select({ id: connections.id }).from(connections).where(and(eq(connections.userId, s.userId), ne(connections.status, 'disconnecting'))).limit(1);
        if (!c) status = 'skipped';
      }
      if (status === 'queued' && (await runsOfDay(tx, s.userId, plan.slot)) >= DAILY_RUN_MAX) status = 'skipped';
    }

    // 버린 회차(멈췄다 켬·시간대 바뀜)가 같은 자리를 잡고 있으면 새로 만든다.
    if (s.kind === 'briefing' && status === 'queued') {
      await tx.delete(scheduleRuns).where(
        and(
          eq(scheduleRuns.scheduleId, s.id),
          eq(scheduleRuns.slot, plan.slot),
          inArray(scheduleRuns.status, ['cancelled', 'skipped']),
          notExists(tx.select({ id: cards.id }).from(cards).where(eq(cards.briefingRunId, scheduleRuns.id))),
        ),
      );
    }

    const [run] = await tx
      .insert(scheduleRuns)
      .values({
        scheduleId: s.id,
        slot: plan.slot,
        status,
        deliverAt: s.kind === 'briefing' ? plan.at : null,
        heartbeatAt: now,
        finishedAt: status === 'queued' ? null : now,
      })
      .onConflictDoNothing()
      .returning();

    let state: ScheduleRow['state'] = plan.nextAt ? 'on' : 'ended';
    if (run && s.madeBy === 'pickle' && s.kind !== 'briefing') {
      const [made] = await tx.select({ n: count() }).from(scheduleRuns).where(eq(scheduleRuns.scheduleId, s.id));
      if (made!.n >= SCHEDULE_LIMITS.pickleDailyRuns) state = 'ended';
    }
    await tx
      .update(schedules)
      .set({ nextAt: state === 'ended' ? null : plan.nextAt, state, ...(dueNow ? { target: Object.keys(target).length > 0 ? target : null } : {}) })
      .where(eq(schedules.id, s.id));
    if (!run) return null;
    // 전화가 목적인 예약은 작업으로 돌지 않는다(명세 07 §8). 값이 있으면 카드를 올리고, 없으면 걸 수 없다고 알린다.
    const phone = status === 'queued' && storedCallOf(s) !== null;
    const call = !phone && s.kind === 'task' && status === 'queued' && callsLater(s.instruction);
    if (call) {
      await tx.update(scheduleRuns).set({ status: 'failed', finishedAt: now }).where(eq(scheduleRuns.id, run.id));
      run.status = 'failed';
    }
    const taskId = s.kind === 'task' && status === 'queued' && !call && !phone ? await createRunTaskTx(tx, deps, { userId: s.userId, runId: run.id, title: s.title, instruction: s.instruction, marks: s }) : null;

    if (call) tell = unusableCallText(s.title);
    else if (status !== 'queued' && rule.every === 'once') tell = missedText(s.title);
    else if (busy) {
      // 잇따른 건너뜀이 딱 세 번이 된 때 한 번만 알린다.
      const last = await tx.select({ status: scheduleRuns.status }).from(scheduleRuns).where(eq(scheduleRuns.scheduleId, s.id)).orderBy(desc(scheduleRuns.slot)).limit(SKIPS_TO_TELL + 1);
      if (last.length >= SKIPS_TO_TELL && last.slice(0, SKIPS_TO_TELL).every((r) => r.status === 'skipped') && last[SKIPS_TO_TELL]?.status !== 'skipped') {
        tell = `앞 실행이 끝나지 않아 ${SKIPS_TO_TELL}번 건너뛰었어요: 「${s.title}」`;
      }
    }
    return { schedule: s, run, tell, taskId, phone };
  });
  if (claimed) await publishEvent(deps.db, deps.redis, userId, 'schedule.updated', { scheduleId: id });
  return claimed;
}

async function claimDue(deps: FeatureDeps): Promise<void> {
  const due = await deps.db
    .select({ id: schedules.id, userId: schedules.userId, nextAt: schedules.nextAt })
    .from(schedules)
    .where(and(eq(schedules.state, 'on'), isNull(schedules.deletedAt), lte(schedules.nextAt, deps.now()), inArray(schedules.kind, RUNNABLE_KINDS)))
    .orderBy(asc(schedules.nextAt), asc(schedules.id))
    .limit(CLAIM_BATCH);
  for (const d of fairOrder(due)) {
    try {
      const c = await claim(deps, d.id, d.userId);
      if (!c) continue;
      if (c.taskId) await openRunTask(deps, { userId: d.userId, taskId: c.taskId, title: c.schedule.title });
      else if (c.run.status === 'queued' && !c.phone) await enqueueRun(deps, { id: c.run.id, kind: c.schedule.kind, userId: d.userId, deliverAt: c.run.deliverAt });
      if (c.tell) await notifySchedule(deps, { userId: d.userId, scheduleId: d.id, clientId: `schedule-missed:${c.run.id}`, text: c.tell, marks: c.schedule });
    } catch (e) {
      // 하나가 실패해도 나머지는 돈다. 못 넣은 실행은 아래 다시 넣기가 거둔다.
      console.error('[worker] 예약 잡기 실패', { scheduleId: d.id }, (e as Error).name);
    }
  }
}

/** 작업이 없는 실행: 남은 「줄섬」 다시 넣기, 놓침, 멎은 「도는 중」, 잃은 지연 job. 작업이 있는 실행은 `sweepTaskRuns` 가 본다. */
async function recoverRuns(deps: FeatureDeps): Promise<void> {
  const rows = await deps.db
    .select({ run: scheduleRuns, schedule: schedules, timezone: users.timezone })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .innerJoin(users, eq(users.id, schedules.userId))
    .where(and(inArray(scheduleRuns.status, ['queued', 'running', 'delivering']), isNull(scheduleRuns.taskId), inArray(schedules.kind, RUNNABLE_KINDS)))
    .orderBy(asc(scheduleRuns.slot));
  for (const r of rows) {
    const { run, schedule } = r;
    const now = deps.now();
    const silent = now.getTime() - (run.heartbeatAt?.getTime() ?? 0);
    try {
      // 작업을 잃은 예약한 작업(작업 행이 지워짐)은 남겨 두면 뒤의 실행이 모두 건너뛴다.
      if (schedule.kind === 'task') {
        // 전화 예약의 실행은 전화 기능의 정리가 가져간다. 오래 남으면 놓친 것이다.
        if (storedCallOf(schedule)) {
          if (run.status === 'queued' ? isMissed(schedule.kind, ruleOf(schedule), dueAt(run, r.timezone), now) : silent > STALL_AFTER_MS) await missRun(deps, r);
          continue;
        }
        await finishRun(deps, run.id, 'failed');
        continue;
      }
      if (run.status === 'running') {
        if (silent <= STALL_AFTER_MS) continue;
        // 브리핑 준비가 멎으면 요약 없이 보낸다.
        if (!run.deliverAt) await finishRun(deps, run.id, 'failed');
        else await readyRun(deps, run.id, null);
      } else if (isMissed(schedule.kind, ruleOf(schedule), dueAt(run, r.timezone), now)) {
        await missRun(deps, r);
        continue;
      }
      const requeue = run.status === 'queued' && silent > REQUEUE_AFTER_MS;
      if (requeue) await heartbeatQueued(deps, run.id);
      if (requeue || run.deliverAt) await enqueueRun(deps, { id: run.id, kind: schedule.kind, userId: schedule.userId, deliverAt: run.deliverAt }, requeue);
    } catch (e) {
      console.error('[worker] 예약 실행 정리 실패', { runId: run.id }, (e as Error).name);
    }
  }
}

const heartbeatQueued = async (deps: FeatureDeps, runId: string): Promise<void> => {
  await deps.db.update(scheduleRuns).set({ heartbeatAt: deps.now() }).where(and(eq(scheduleRuns.id, runId), eq(scheduleRuns.status, 'queued')));
};

/** 작업을 잃은 자동화 실행(작업 행이 지워짐)을 닫는다. */
async function recoverAutomationRuns(deps: FeatureDeps): Promise<void> {
  const rows = await deps.db.select({ id: scheduleRuns.id }).from(scheduleRuns).where(and(isNotNull(scheduleRuns.automationId), isNull(scheduleRuns.taskId), inArray(scheduleRuns.status, UNFINISHED_RUNS)));
  for (const r of rows) await finishRun(deps, r.id, 'failed');
}

/** 수명이 끝난 예약을 끝내고, 30일 지난 실행과 90일 지난 지운 예약을 치운다. 브리핑 카드가 가리키는 행은 남긴다. */
async function retire(deps: FeatureDeps): Promise<void> {
  const now = deps.now();
  const expired = await deps.db
    .select({ id: schedules.id })
    .from(schedules)
    .where(and(isNull(schedules.deletedAt), ne(schedules.state, 'ended'), isNotNull(schedules.expiresAt), lte(schedules.expiresAt, now)));
  for (const s of expired) {
    await deps.db.transaction((tx) => cancelRunsTx(tx, s.id, now, { running: false }));
    await endSchedule(deps, s.id);
  }
  const carded = deps.db.select({ x: sql`1` }).from(cards).where(eq(cards.briefingRunId, scheduleRuns.id));
  await deps.db
    .delete(scheduleRuns)
    .where(and(notInArray(scheduleRuns.status, UNFINISHED_RUNS), lt(scheduleRuns.slot, new Date(now.getTime() - RUN_KEEP_MS)), notExists(carded)));
  await deps.db.delete(schedules).where(
    and(
      lt(schedules.deletedAt, new Date(now.getTime() - SCHEDULE_LIMITS.reviveDays * DAY)),
      notExists(deps.db.select({ x: sql`1` }).from(scheduleRuns).where(and(eq(scheduleRuns.scheduleId, schedules.id), exists(carded)))),
    ),
  );
}

export async function sweepSchedules(deps: FeatureDeps): Promise<void> {
  await retire(deps);
  await recoverRuns(deps);
  await recoverAutomationRuns(deps);
  // 잡기 전에 작업의 상태를 맞춘다: 「대기」가 낡았으면 답을 받은 실행을 만료시킨다.
  await sweepTaskRuns(deps);
  await claimDue(deps);
  // 방금 만료시킨 앞 실행의 작업까지 바로 닫아 칸과 잠금을 비운다.
  await closeDroppedRuns(deps);
}

/** 모델 없는 알림: 적어 둔 글을 말풍선으로 보낸다. */
async function runReminder(deps: FeatureDeps, runId: string): Promise<void> {
  const found = await startRun(deps, runId);
  if (!found) return;
  const { schedule } = found;
  try {
    await notifySchedule(deps, { userId: schedule.userId, scheduleId: schedule.id, clientId: `schedule-run:${runId}`, text: schedule.instruction || schedule.title, pushTitle: REMINDER_TITLE, marks: schedule });
  } catch (e) {
    await finishRun(deps, runId, 'failed');
    throw e;
  }
  await finishRun(deps, runId, 'succeeded');
}

export const scheduleEngineFeature: WorkerFeature = {
  name: 'schedule-engine',
  scheduleJobs: { reminder: (deps, job) => runReminder(deps, job.runId) },
  sweep: sweepSchedules,
};
