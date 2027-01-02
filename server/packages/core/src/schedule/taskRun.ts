// 예약한 작업(`kind='task'`)의 실행: 작업·카드 만들기, 작업 상태 따라가기, 놓침·만료·취소로 닫기(명세 06 §4·§5).
import { and, asc, count, eq, gte, inArray, isNull, lt, ne } from 'drizzle-orm';
import { DEFAULT_PROVIDER, logFailure, computerToolSet } from '@pickle/agent';
import { CANCELLED_TEXT } from '@pickle/events';
import { automations, cards, permissionRequests, scheduleRuns, schedules, taskSteps, tasks, users, type Db, type DbExecutor } from '@pickle/db';
import {
  announcePermissionAnswer,
  applyPermissionAnswerTx,
  createTaskCard,
  lockTaskCardTx,
  patchCardTx,
  postMessageTx,
  publishEnvelope,
  publishEvent,
  triggerOf,
  UNFINISHED_RUNS,
  type Envelope,
  type ScheduleRow,
  type ScheduleRunRow,
  type TaskCardState,
} from '@pickle/events';
import { instantOf, isMissed, MISS_AFTER_MS, parseScheduleRule } from '@pickle/protocol';
import type { AutomationRow } from '../base/automationContract.js';
import { automationMarks } from '../base/automationMarks.js';
import { isQuiet, quietEnd, type QuietHours } from '../notify/quiet.js';
import type { FeatureDeps } from '../base/feature.js';
import { actionsDone } from '../task/interrupt.js';
import { ACTIVE_STATUSES, transitionTask } from '../task/taskState.js';
import { stoppedText } from '../base/texts.js';
import { finishRun, notifySchedule, REQUEUE_AFTER_MS } from './runs.js';
import { markColumns, type Marks } from '../base/marks.js';

/** 허락·입력·직접 조작 대기는 이만큼 지나면 만료한다(명세 06 §5). */
export const WAIT_EXPIRE_MS = 12 * 60 * 60_000;
/** 실행 하나의 시간(대기 제외). */
export const RUN_LIMIT_MS = 15 * 60_000;
/** 사람당 하루에 컴퓨터를 쓰는 실행. */
export const COMPUTER_RUNS_PER_DAY = 5;
export const LOOK_UPS_PER_RUN = 3;
export const EXPIRED_TEXT = '시간이 지나 하지 않았어요';
/** 대기가 만료하는 때. 조용한 시간에 뜬 자동화의 카드는 그 시간이 끝난 때부터 센다(명세 11 §11). */
export function waitDeadline(askedAt: Date, o: { automation: boolean; timeZone: string; quiet?: QuietHours }): Date {
  const from = o.automation && isQuiet(askedAt, o.timeZone, o.quiet) ? quietEnd(askedAt, o.timeZone, o.quiet) : askedAt;
  return new Date(from.getTime() + WAIT_EXPIRE_MS);
}
export const COMPUTER_LIMIT_TEXT = `오늘 예약한 작업이 컴퓨터를 쓸 수 있는 횟수(${COMPUTER_RUNS_PER_DAY}번)를 다 썼다. 컴퓨터를 쓰지 않고 지금까지의 결과로 마무리한다.`;
export const LOOK_UP_LIMIT_TEXT = `look_up 은 실행 하나에 ${LOOK_UPS_PER_RUN}번까지다. 지금까지의 결과로 마무리한다.`;

/** 결과 말풍선 앞에 붙는 한 줄. */
export const runHeading = (title: string): string => `예약한 작업 「${title}」`;
export const automationHeading = (title: string): string => `자동화 「${title}」`;

/** 실행이 자동화의 것이면 그 자동화의 ID 와 바깥 신호가 시작했는지. */
export async function runOrigin(db: DbExecutor, runId: string): Promise<{ automationId: string; outside: boolean } | null> {
  const [row] = await db.select({ id: automations.id, trigger: automations.trigger }).from(scheduleRuns).innerJoin(automations, eq(automations.id, scheduleRuns.automationId)).where(eq(scheduleRuns.id, runId));
  return row ? { automationId: row.id, outside: triggerOf(row).type !== 'cycle' } : null;
}

/** 실행 행과 같은 트랜잭션에서 작업을 만든다. 넘겨받는 이력은 `instruction` 한 마디뿐이다. */
export async function createRunTaskTx(tx: DbExecutor, deps: FeatureDeps, o: { userId: string; runId: string; title: string; instruction: string; marks: Marks }): Promise<string> {
  const provider = deps.router?.providerFor?.(o.userId) ?? DEFAULT_PROVIDER;
  const [task] = await tx
    .insert(tasks)
    .values({ userId: o.userId, title: o.title, status: 'queued', scheduleRunId: o.runId, ...markColumns(o.marks), handoff: { provider, messages: [{ role: 'user', content: o.instruction || o.title }], calls: [] } })
    .returning({ id: tasks.id });
  await tx.update(scheduleRuns).set({ taskId: task!.id }).where(eq(scheduleRuns.id, o.runId));
  return task!.id;
}

/** 작업 카드를 띄우고 큐에 넣는 데 드는 것. */
export type RunTaskDeps = Pick<FeatureDeps, 'db' | 'redis'> & { queues: { computerQueue: Pick<FeatureDeps['queues']['computerQueue'], 'enqueue'> } };

/** 작업 카드를 띄우고 `computer` 큐에 넣는다. 둘 다 여러 번 불러도 하나다. */
export async function openRunTask(deps: RunTaskDeps, o: { userId: string; taskId: string; title: string }): Promise<void> {
  const state: TaskCardState = { title: o.title, status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
  await createTaskCard(deps.db, deps.redis, { userId: o.userId, taskId: o.taskId, state });
  await deps.queues.computerQueue.enqueue(o.taskId, o.userId);
}

/** 이 작업들 가운데 예약 실행에서 온 것. */
export async function scheduledTaskIds(db: DbExecutor, taskIds: string[]): Promise<Set<string>> {
  if (taskIds.length === 0) return new Set();
  const rows = await db.select({ id: tasks.id, run: tasks.scheduleRunId }).from(tasks).where(inArray(tasks.id, taskIds));
  return new Set(rows.filter((r) => r.run).map((r) => r.id));
}

/** 이 작업이 컴퓨터 도구를 쓴 적이 있다. */
export async function usedComputer(db: DbExecutor, taskId: string): Promise<boolean> {
  const [step] = await db.select({ seq: taskSteps.seq }).from(taskSteps).where(and(eq(taskSteps.taskId, taskId), inArray(taskSteps.tool, Object.keys(computerToolSet())))).limit(1);
  return step !== undefined;
}

const DAY = 24 * 60 * 60_000;

/** 같은 날(사용자 시간대의 예정 날짜)에 컴퓨터를 쓴 다른 예약 실행의 수. */
export async function computerRunsOfDay(db: Db, o: { userId: string; runId: string; taskId: string }): Promise<number> {
  const [run] = await db.select({ slot: scheduleRuns.slot }).from(scheduleRuns).where(eq(scheduleRuns.id, o.runId));
  if (!run) return 0;
  const day = new Date(Math.floor(run.slot.getTime() / DAY) * DAY);
  const rows = await db
    .selectDistinct({ id: tasks.id })
    .from(tasks)
    .innerJoin(scheduleRuns, eq(scheduleRuns.id, tasks.scheduleRunId))
    .innerJoin(taskSteps, eq(taskSteps.taskId, tasks.id))
    .where(and(eq(tasks.userId, o.userId), ne(tasks.id, o.taskId), gte(scheduleRuns.slot, day), lt(scheduleRuns.slot, new Date(day.getTime() + DAY)), inArray(taskSteps.tool, Object.keys(computerToolSet()))));
  return rows.length;
}

export async function lookUpCount(db: Db, taskId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(taskSteps).where(and(eq(taskSteps.taskId, taskId), eq(taskSteps.tool, 'look_up')));
  return row!.n;
}

const openRequestOf = (db: DbExecutor, taskId: string) =>
  db.select({ id: permissionRequests.id, createdAt: permissionRequests.createdAt }).from(permissionRequests).where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'open'))).limit(1);

/** 실행의 상태를 작업에 맞춘다. 끝난 실행은 건드리지 않는다. */
export async function followRun(deps: FeatureDeps, taskId: string): Promise<void> {
  const [found] = await deps.db
    .select({ status: tasks.status, errorCode: tasks.errorCode, runId: scheduleRuns.id, run: scheduleRuns.status, scheduleId: scheduleRuns.scheduleId, automationId: scheduleRuns.automationId, userId: tasks.userId })
    .from(tasks)
    .innerJoin(scheduleRuns, eq(scheduleRuns.id, tasks.scheduleRunId))
    .where(eq(tasks.id, taskId));
  if (!found || !UNFINISHED_RUNS.includes(found.run)) return;
  if (found.status === 'succeeded') return void (await finishRun(deps, found.runId, 'succeeded'));
  if (found.status === 'failed') return void (await finishRun(deps, found.runId, found.errorCode === 'missed' ? 'missed' : 'failed'));
  if (found.status !== 'running' && found.status !== 'awaiting_permission') return;
  // 답이 확정돼 재개를 기다리는 것은 대기가 아니다(다음 실행이 만료시키지 않는다).
  const waiting = found.status === 'awaiting_permission' && (await openRequestOf(deps.db, taskId)).length > 0;
  const next = waiting ? ('waiting' as const) : ('running' as const);
  if (found.run === next) return;
  const now = deps.now();
  const rows = await deps.db
    .update(scheduleRuns)
    .set({ status: next, heartbeatAt: now, ...(found.run === 'queued' ? { startedAt: now } : {}) })
    .where(and(eq(scheduleRuns.id, found.runId), eq(scheduleRuns.status, found.run)))
    .returning({ id: scheduleRuns.id });
  if (rows.length > 0) await publishEvent(deps.db, deps.redis, found.userId, 'schedule.updated', { scheduleId: (found.scheduleId ?? found.automationId)! });
}

/** 실행의 임자: 예약이거나 자동화다. */
interface TaskRun {
  run: ScheduleRunRow;
  owner: { id: string; userId: string; title: string; marks: Marks; schedule: ScheduleRow | null };
  timezone: string;
  quiet: QuietHours;
  status: string;
}

const lateToStart = (r: TaskRun, now: Date): boolean => {
  const due = instantOf(r.run.slot, r.timezone);
  return r.owner.schedule ? isMissed('task', parseScheduleRule(r.owner.schedule.rule)!, due, now) : now.getTime() - due.getTime() > MISS_AFTER_MS.repeating;
};

const headingOf = (r: TaskRun): string => (r.owner.schedule ? runHeading(r.owner.title) : automationHeading(r.owner.title));

async function taskRunsWhere(db: Db, ...where: Parameters<typeof and>): Promise<TaskRun[]> {
  const rows = await db
    .select({ run: scheduleRuns, schedule: schedules, automation: automations, timezone: users.timezone, quiet: { quietOn: users.quietOn, quietFrom: users.quietFrom, quietTo: users.quietTo }, status: tasks.status })
    .from(scheduleRuns)
    .innerJoin(tasks, eq(tasks.id, scheduleRuns.taskId))
    .innerJoin(users, eq(users.id, tasks.userId))
    .leftJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .leftJoin(automations, eq(automations.id, scheduleRuns.automationId))
    .where(and(...where))
    .orderBy(asc(scheduleRuns.slot));
  return rows.map(({ run, schedule, automation, timezone, quiet, status }) => {
    const of = (schedule ?? automation)!;
    return { run, timezone, quiet, status, owner: { id: of.id, userId: of.userId, title: of.title, marks: schedule ?? automationMarks(automation as AutomationRow), schedule } };
  });
}

/**
 * 한 번도 시작하지 않은 작업이 때를 넘겼으면 `failed(missed)` 로 닫는다. 닫았으면 true.
 * 큐의 job 은 다음에 뽑힐 때 끝난 작업을 보고 그냥 끝난다.
 */
export async function missIfLate(deps: FeatureDeps, taskId: string): Promise<boolean> {
  const [r] = await taskRunsWhere(deps.db, eq(tasks.id, taskId), eq(tasks.status, 'queued'));
  if (!r || !lateToStart(r, deps.now())) return false;
  const now = deps.now();
  const out = await deps.db.transaction(async (tx) => {
    // 작업과 카드를 함께 고친다. 잠금은 카드 → 작업 순서다.
    const cardId = await lockTaskCardTx(tx, taskId);
    const closed = await tx
      .update(tasks)
      .set({ status: 'failed', errorCode: 'missed', finishedAt: now, handoff: null, resume: null, interrupt: null })
      .where(and(eq(tasks.id, taskId), eq(tasks.status, 'queued'), isNull(tasks.startedAt)))
      .returning({ id: tasks.id });
    if (closed.length === 0) return null;
    if (!cardId) return {};
    const { env } = await patchCardTx(tx, {
      userId: r.owner.userId,
      cardId,
      ops: [
        { op: 'replace', path: '/currentLabel', value: null },
        { op: 'replace', path: '/status', value: 'failed' },
        { op: 'replace', path: '/finishedAt', value: now.toISOString() },
      ],
    });
    return { env };
  });
  if (!out) return false;
  if (out.env) await publishEnvelope(deps.redis, r.owner.userId, out.env);
  if (!(await finishRun(deps, r.run.id, 'missed'))) return true;
  if (r.owner.schedule && parseScheduleRule(r.owner.schedule.rule)!.every === 'once') {
    await notifySchedule(deps, { userId: r.owner.userId, scheduleId: r.owner.id, clientId: `schedule-missed:${r.run.id}`, text: `제때 하지 못했어요: 「${r.owner.title}」`, marks: r.owner.marks });
  }
  return true;
}

/** 작업이 있는 실행의 정리: 상태 따라가기, 놓침, 12시간 만료, 잃은 job 다시 넣기. */
export async function sweepTaskRuns(deps: FeatureDeps): Promise<void> {
  const rows = await taskRunsWhere(deps.db, inArray(scheduleRuns.status, UNFINISHED_RUNS));
  for (const r of rows) {
    const { run, owner } = r;
    const taskId = run.taskId!;
    try {
      const now = deps.now();
      if (r.status === 'queued') {
        if (await missIfLate(deps, taskId)) continue;
        if (now.getTime() - (run.heartbeatAt?.getTime() ?? 0) <= REQUEUE_AFTER_MS) continue;
        await deps.db.update(scheduleRuns).set({ heartbeatAt: now }).where(eq(scheduleRuns.id, run.id));
        await openRunTask(deps, { userId: owner.userId, taskId, title: owner.title });
        continue;
      }
      if (r.status === 'awaiting_permission') {
        const [open] = await openRequestOf(deps.db, taskId);
        if (open && now >= waitDeadline(open.createdAt, { automation: !!run.automationId, timeZone: r.timezone, quiet: r.quiet })) {
          await finishRun(deps, run.id, 'expired');
          continue;
        }
      }
      await followRun(deps, taskId);
    } catch (e) {
      logFailure('schedule_run_not_followed', { runId: run.id }, e);
    }
  }
}

/**
 * 만료하거나 취소한 실행의 작업을 닫는다. 「그만두기」와 같은 길: 대기는 `answered_by=expired` 로 닫고 도구를 더 돌리지 않는다.
 * 도는 작업에는 그만두라고 전한다(이미 나간 주문은 그 작업이 알린다).
 */
export async function closeDroppedRuns(deps: FeatureDeps): Promise<void> {
  const rows = await taskRunsWhere(deps.db, inArray(scheduleRuns.status, ['expired', 'cancelled']), inArray(tasks.status, [...ACTIVE_STATUSES]));
  for (const r of rows) {
    await stopRunTask(deps, { userId: r.owner.userId, taskId: r.run.taskId!, title: r.owner.title, heading: headingOf(r), expired: r.run.status === 'expired' }).catch((e) => logFailure('schedule_task_not_closed', { runId: r.run.id }, e));
  }
}

async function stopRunTask(deps: FeatureDeps, o: { userId: string; taskId: string; title: string; heading: string; expired: boolean }): Promise<void> {
  const { userId, taskId } = o;
  const now = deps.now();
  const out = await deps.db.transaction(async (tx) => {
    // 잠금 순서는 답을 확정하는 쪽과 같다(요청 → 카드 → 작업).
    const [open] = await tx.select({ id: permissionRequests.id }).from(permissionRequests).where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'open'))).for('update');
    const envs: Envelope[] = [];
    if (open) {
      envs.push(...(await applyPermissionAnswerTx(tx, { userId, requestId: open.id, taskId, optionId: null, answerText: EXPIRED_TEXT, answeredBy: 'chat', declined: true, system: true, at: now }, async () => null)));
      // 카드의 값은 옛 앱도 아는 것으로 두고, 만료는 요청 행에 남긴다.
      await tx.update(permissionRequests).set({ answeredBy: 'expired' }).where(eq(permissionRequests.id, open.id));
    }
    const [card] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, taskId), isNull(cards.requestId))).for('update');
    const [task] = await tx.select({ status: tasks.status, interrupt: tasks.interrupt }).from(tasks).where(eq(tasks.id, taskId)).for('no key update');
    const answered = open?.id;
    if (!task || task.status === 'succeeded' || task.status === 'failed' || task.interrupt?.kind === 'sealed') return { envs, answered };
    if (task.status === 'running' || task.status === 'provisioning') {
      await tx.update(tasks).set({ interrupt: { kind: 'cancel', texts: [] } }).where(eq(tasks.id, taskId));
      return { envs, answered };
    }
    const actions = await actionsDone(tx, taskId);
    if (!(await transitionTask(tx, taskId, 'succeeded', { finishedAt: now }))) return { envs, answered };
    if (card) {
      envs.push(
        (
          await patchCardTx(tx, {
            userId,
            cardId: card.id,
            ops: [
              { op: 'add', path: '/declined', value: true },
              { op: 'add', path: '/declinedText', value: CANCELLED_TEXT },
              { op: 'replace', path: '/status', value: 'succeeded' },
              { op: 'replace', path: '/finishedAt', value: now.toISOString() },
            ],
          })
        ).env,
      );
    }
    const text = o.expired ? `${o.heading}\n${EXPIRED_TEXT}` : stoppedText(o.title, actions);
    const notice = await postMessageTx(tx, { userId, role: 'pickle', kind: 'text', body: { text, ...(card ? { taskCardId: card.id } : {}) }, clientId: `task-final:${taskId}` });
    if (notice.env) envs.push(notice.env);
    return { envs, answered };
  });
  if (out.answered) await announcePermissionAnswer(deps.redis, { userId, taskId, requestId: out.answered, envs: out.envs });
  else for (const env of out.envs) await publishEnvelope(deps.redis, userId, env);
}
