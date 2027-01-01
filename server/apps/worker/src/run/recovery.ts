import { and, eq, exists, inArray, isNull, lt, max, sql, gt } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Launcher } from '@pickle/computer';
import { cards, permissionRequests, tasks, TAKEOVER_LOST_ERROR, type Db, automations } from '@pickle/db';
import { logFailure, SYSTEM_BODY_FLAG } from '@pickle/agent';
import { closeTakeover, closeTask, postMessage, reportPeerTask } from '@pickle/events';
import { ACTIVE_STATUSES, transitionTask } from '@pickle/core/task/taskState.js';
import { DEFAULT_STALL_MS } from './task.js';
import { taskFailedText } from '@pickle/core/base/texts.js';
import { stuckAnswers } from '@pickle/core/task/permission.js';
import { expireCode } from '@pickle/core/purchase/vaultInput.js';
import { LockBusy, type UserLock } from '@pickle/core/base/userLock.js';
import { forgetLive } from '../task/takeover.js';
import { dropSealedSetup, setupWasPressed } from '@pickle/core/connect/setupSealed.js';
import { SETUP_LEFTOVER_MAYBE_TEXT, SETUP_LEFTOVER_TEXT } from '@pickle/core/connect/setupTask.js';
import type { ComputerProvider } from '../computer/computer.js';
import { hasCheckpoint } from './graph/rows.js';

export interface RecoveryResult {
  /** `interrupted` 로 닫은 작업 id */
  interrupted: string[];
  /** launcher 에서 지운 작업 id */
  removed: string[];
}

/**
 * 이만큼 소식(heartbeat)이 없으면 돌리던 worker 가 죽은 것으로 본다. 한 단계가 최대 멈춤 한도(5분)까지 걸릴 수 있어 두 배.
 */
export const STALE_TASK_MS = 2 * DEFAULT_STALL_MS;

/**
 * 끊긴 작업 닫기(명세 §8): `provisioning`·`running` 인데 소식이 [staleMs] 넘게 없는 작업은 worker 가 죽으면서 끊긴 것이라
 * `failed(interrupted)` 로 닫고 카드를 패치하고 안내 말풍선을 남긴다.
 * worker 가 여럿이어도 돌고 있는 남의 작업은 소식이 최근이라 건드리지 않는다(리뷰 「worker 하나를 가정」).
 * 소식 시각이 없는 옛 행은 시작·대기 시각으로 갈음한다.
 */
export async function closeStaleTasks(deps: { db: Db; redis: Redis; now?: () => Date; staleMs?: number }): Promise<string[]> {
  const { db, redis } = deps;
  const now = deps.now ?? (() => new Date());
  const cutoff = new Date(now().getTime() - (deps.staleMs ?? STALE_TASK_MS));
  const interrupted: string[] = [];
  const stuck = await db
    .select({ id: tasks.id, userId: tasks.userId })
    .from(tasks)
    .where(and(inArray(tasks.status, ['provisioning', 'running']), lt(sql`coalesce(${tasks.heartbeatAt}, ${tasks.startedAt}, ${tasks.queuedAt})`, cutoff)));
  for (const t of stuck) {
    // 한 작업을 못 닫아도 나머지는 닫는다. 못 닫은 것은 다음 바퀴가 다시 한다.
    try {
      if (await closeFailed(db, redis, { userId: t.userId, taskId: t.id, code: 'interrupted', finishedAt: now() })) interrupted.push(t.id);
    } catch (e) {
      logFailure('stale_task_not_closed', { taskId: t.id }, e);
    }
  }
  return interrupted;
}

/** 이만큼 대기 중이면 job 이 있는지 다시 넣어 본다. */
export const TASK_REQUEUE_MS = 5 * 60_000;
/** 이보다 오래된 작업은 사용자가 더 기다리지 않는 일이라 뒤늦게 시작하지 않는다. */
const TASK_REQUEUE_UNTIL_MS = 24 * 60 * 60_000;

/**
 * 대기 중인 작업을 다시 줄 세운다. jobId 가 같아 이미 줄 서 있으면 겹치지 않고, 실행은 `queued` 를 벗어난 한 job 만 한다.
 * 예약 실행의 작업은 [sweepTaskRuns] 가 본다.
 */
export async function requeueQueuedTasks(deps: { db: Db; queue: { enqueue(taskId: string, userId: string): Promise<void> }; now?: () => Date }): Promise<string[]> {
  const now = deps.now?.() ?? new Date();
  const rows = await deps.db
    .update(tasks)
    .set({ heartbeatAt: now })
    .where(
      and(
        eq(tasks.status, 'queued'),
        isNull(tasks.scheduleRunId),
        gt(tasks.queuedAt, new Date(now.getTime() - TASK_REQUEUE_UNTIL_MS)),
        lt(sql`coalesce(${tasks.heartbeatAt}, ${tasks.queuedAt})`, new Date(now.getTime() - TASK_REQUEUE_MS).toISOString()),
        // 카드를 만들기 전에 끊긴 작업은 돌릴 수 없다.
        exists(deps.db.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, tasks.id), isNull(cards.requestId)))),
      ),
    )
    .returning({ id: tasks.id, userId: tasks.userId });
  for (const t of rows) await deps.queue.enqueue(t.id, t.userId);
  return rows.map((t) => t.id);
}

/**
 * 죽은 worker 에게서 돌아온(stalled) job 의 작업. 작업 잠금(PC 작업은 사용자의 PC 잠금)을 쥔 채 부른다 — 잠금을 얻었다는 것은 이 작업을 돌리는 job 이
 * 없다는 증거라 [STALE_TASK_MS] 를 기다리지 않는다. 컴퓨터를 지워 칸을 비우고, 도구를 하나도 실행하기 전(`provisioning`)이면
 * 시작 전으로 되돌린다. `running` 은 주문·결제가 나갔을 수 있어 다시 하지 않고 `failed(interrupted)` 로 닫는다.
 */
export async function reclaimStalledTask(deps: { db: Db; redis: Redis; computer: Pick<ComputerProvider, 'cleanup'>; now?: () => Date }, taskId: string): Promise<void> {
  const [t] = await deps.db.select({ status: tasks.status, userId: tasks.userId, resume: tasks.resume }).from(tasks).where(eq(tasks.id, taskId)).limit(1);
  if (!t || (t.status !== 'provisioning' && t.status !== 'running')) return;
  await deps.computer.cleanup?.({ taskId });
  if (t.status === 'provisioning') {
    // 이어 갈 이력이 있으면 재개하던 것이다. 답은 확정돼 있어 재개 job(없으면 [requeueResumes])이 잇는다.
    await transitionTask(deps.db, taskId, t.resume || (await hasCheckpoint(deps.db, taskId)) ? 'awaiting_permission' : 'queued');
    return;
  }
  await closeFailed(deps.db, deps.redis, { userId: t.userId, taskId, code: 'interrupted', finishedAt: deps.now?.() ?? new Date() });
}

/** 작업을 `failed` 로 닫으며 카드를 함께 고치고 안내 말풍선을 남긴다. 이미 끝난 작업이면 false. */
async function closeFailed(db: Db, redis: Redis, o: { userId: string; taskId: string; code: string; finishedAt: Date }): Promise<boolean> {
  const { userId, taskId } = o;
  const ops = [{ op: 'replace' as const, path: '/status', value: 'failed' }, { op: 'replace' as const, path: '/finishedAt', value: o.finishedAt.toISOString() }];
  if (!(await closeTask(db, redis, 'failed', { userId, taskId, errorCode: o.code, finishedAt: o.finishedAt, ops }))) return false;
  await reportPeerTask({ db, redis }, taskId).catch((e) => logFailure('peer_task_not_reported', { taskId }, e));
  await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: taskFailedText(o.code), [SYSTEM_BODY_FLAG]: true }, clientId: `task-failed:${taskId}` }).catch((e) =>
    console.error('[worker] 중단 안내 실패', { taskId }, e),
  );
  // 네이버 메일 설정이 「생성하기」를 누른 뒤에 끊겼다. 남은 잠긴 글은 치우고 알린다.
  await tellSetupLeftover(db, redis, userId, taskId).catch((e) => logFailure('naver_setup_not_told', { taskId }, e));
  return true;
}

async function tellSetupLeftover(db: Db, redis: Redis, userId: string, taskId: string): Promise<void> {
  if (!(await setupWasPressed(redis, userId, taskId))) return;
  const held = await dropSealedSetup(redis, userId, taskId);
  await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: held ? SETUP_LEFTOVER_TEXT : SETUP_LEFTOVER_MAYBE_TEXT, [SYSTEM_BODY_FLAG]: true }, clientId: `task-leftover:${taskId}` });
}

/** 쥔 job 이 내리고도 남을 만큼 `hold_until` 뒤에 주는 여유. */
export const HOLD_GRACE_MS = 60_000;
/** 답이 확정되고 이만큼 지나도 허락 대기면 재개 job 을 다시 넣는다. */
export const RESUME_REQUEUE_MS = 30_000;

/**
 * 답은 확정됐는데 재개 job 이 없는 작업(api 가 못 넣었거나 잃음)을 다시 줄 세운다. jobId 가 같아 이미 줄 서 있으면 겹치지 않는다.
 */
export async function requeueResumes(deps: { db: Db; queue: { enqueueResume(taskId: string, userId: string, requestId: string): Promise<void> }; now?: () => Date }): Promise<string[]> {
  const before = new Date((deps.now?.() ?? new Date()).getTime() - RESUME_REQUEUE_MS);
  const stuck = await stuckAnswers(deps.db, before);
  for (const r of stuck) await deps.queue.enqueueResume(r.taskId, r.userId, r.requestId);
  return stuck.map((r) => r.taskId);
}

/**
 * 쥔 job 이 죽은 인증번호 대기를 닫는다(명세 §8): 번호를 받아도 넣을 화면이 없으니 카드를 `expired` 로 닫고 재개를 줄 세운다.
 * 쥔 job 은 작업 잠금([lock])을 가지고 있으므로, 잠금을 얻으면 아무도 기다리지 않는 것이다. 죽은 worker 의 잠금은 수명이 지나야 풀린다.
 */
export async function closeOrphanCodeWaits(deps: { db: Db; redis: Redis; lock: UserLock; queue: { enqueueResume(taskId: string, userId: string, requestId: string): Promise<void> }; now?: () => Date }): Promise<string[]> {
  const open = await deps.db
    .select({ requestId: permissionRequests.id, taskId: permissionRequests.taskId, userId: permissionRequests.userId })
    .from(permissionRequests)
    .innerJoin(tasks, eq(tasks.id, permissionRequests.taskId))
    .where(and(eq(permissionRequests.status, 'open'), eq(tasks.status, 'awaiting_permission'), sql`${permissionRequests.vault}->>'form' = 'code'`));
  const closed: string[] = [];
  for (const r of open) {
    try {
      await deps.lock.run(r.taskId, async () => {
        if (!(await expireCode(deps, { ...r, now: deps.now?.() ?? new Date() }))) return;
        closed.push(r.taskId);
        // 못 넣어도 답은 확정됐고 [requeueResumes] 가 다시 넣는다.
        await deps.queue.enqueueResume(r.taskId, r.userId, r.requestId);
      });
    } catch (e) {
      if (!(e instanceof LockBusy)) console.error('[worker] 인증번호 카드 닫기 실패', { taskId: r.taskId }, (e as Error).name);
    }
  }
  return closed;
}

/**
 * 기다리던 worker 가 죽은 직접 조작을 SIGTERM 길과 같이 닫는다(넷째 조각 명세 §6): 행 `lost` → `live:kill` →
 * 컨테이너 삭제 → 작업 `failed(takeover_lost)`. 기다리는 job 은 작업 잠금([lock])을 가지고 있다.
 */
export async function closeOrphanTakeovers(deps: { db: Db; redis: Redis; lock: UserLock; launcher: Pick<Launcher, 'delete'>; now?: () => Date }): Promise<string[]> {
  const { db, redis } = deps;
  // 행을 닫은 뒤 작업을 닫기 전에 죽은 것(결과 `lost`)도 마저 닫는다.
  const left = await db
    .select({ requestId: permissionRequests.id, taskId: permissionRequests.taskId, userId: permissionRequests.userId })
    .from(permissionRequests)
    .innerJoin(tasks, eq(tasks.id, permissionRequests.taskId))
    .where(and(eq(permissionRequests.kind, 'takeover'), eq(tasks.status, 'awaiting_permission'), sql`(${permissionRequests.status} = 'open' or ${permissionRequests.takeover}->>'result' = 'lost')`));
  const closed: string[] = [];
  for (const r of left) {
    try {
      await deps.lock.run(r.taskId, async () => {
        await closeTakeover(db, redis, { requestId: r.requestId, result: 'lost' });
        await deps.launcher.delete(r.taskId).catch((e) => console.error('[worker] 컴퓨터 지우기 실패', { taskId: r.taskId }, e));
        await forgetLive(redis, r.requestId);
        if (await closeFailed(db, redis, { userId: r.userId, taskId: r.taskId, code: TAKEOVER_LOST_ERROR, finishedAt: deps.now?.() ?? new Date() })) closed.push(r.taskId);
      });
    } catch (e) {
      if (!(e instanceof LockBusy)) console.error('[worker] 직접 조작 정리 실패', { taskId: r.taskId }, (e as Error).name);
    }
  }
  return closed;
}

/**
 * worker 시작 때 정리: 끊긴 작업을 닫고([closeStaleTasks]) launcher 의 `list()` 에서 활성 작업이 아닌 컨테이너·네트워크를 지운다.
 * 활성 작업(돌고 있는 남의 것 포함)의 컨테이너는 지우지 않는다. launcher 가 안 닿아도 작업 닫기는 끝낸다.
 */
export async function recoverInterruptedTasks(deps: { db: Db; redis: Redis; launcher?: Launcher; now?: () => Date; staleMs?: number }): Promise<RecoveryResult> {
  const result: RecoveryResult = { interrupted: await closeStaleTasks(deps), removed: [] };
  if (deps.launcher) result.removed = await sweepOrphanComputers({ db: deps.db, launcher: deps.launcher, ...(deps.now ? { now: deps.now } : {}) });
  return result;
}

/** 마지막 허락 요청의 쥘 시간이 지난 허락 대기: `container_released_at` 을 채우고 그 작업 id 를 낸다. */
async function releaseExpiredHolds(db: Db, now: Date): Promise<string[]> {
  const expired = await db
    .select({ taskId: permissionRequests.taskId })
    .from(permissionRequests)
    .innerJoin(tasks, eq(tasks.id, permissionRequests.taskId))
    // 끝난 넘기기의 마감(조작을 이어 간 시각)은 뒤의 대기를 쥐는 시간이 아니다.
    .where(and(eq(tasks.status, 'awaiting_permission'), sql`(${permissionRequests.kind} <> 'takeover' or ${permissionRequests.status} = 'open')`))
    .groupBy(permissionRequests.taskId)
    .having(lt(max(permissionRequests.holdUntil), new Date(now.getTime() - HOLD_GRACE_MS)));
  const ids = expired.map((r) => r.taskId);
  if (ids.length > 0) await db.update(permissionRequests).set({ containerReleasedAt: now }).where(and(inArray(permissionRequests.taskId, ids), isNull(permissionRequests.containerReleasedAt)));
  return ids;
}

/**
 * 활성 작업이 아닌 컨테이너·네트워크를 지운다. 지우기가 한 번 실패해 남은 고아가 동시 실행 칸을 TTL(1시간)까지
 * 잡고 있으면 다른 사용자 작업이 못 뜨므로, worker 가 시작 때와 주기적으로 부른다.
 * 허락 대기 작업의 컨테이너도 활성이지만, `hold_until` 이 [HOLD_GRACE_MS] 넘게 지났으면 쥔 job 이 죽은 것이라 고아다.
 * 순서: launcher 목록을 먼저, 활성 작업을 나중에 읽는다(그 사이 막 시작한 작업의 컴퓨터를 고아로 오인하지 않게).
 */
export async function sweepOrphanComputers(deps: { db: Db; launcher: Launcher; now?: () => Date }): Promise<string[]> {
  const removed: string[] = [];
  try {
    const listing = await deps.launcher.list();
    const active = new Set((await deps.db.select({ id: tasks.id }).from(tasks).where(inArray(tasks.status, [...ACTIVE_STATUSES]))).map((t) => t.id));
    for (const id of await releaseExpiredHolds(deps.db, deps.now?.() ?? new Date())) active.delete(id);
    // 지켜보기를 확인 중인 컴퓨터(id 가 자동화 id)는 임대가 살아 있는 동안 고아가 아니다.
    for (const a of await deps.db.select({ id: automations.id }).from(automations).where(gt(automations.leaseUntil, deps.now?.() ?? new Date()))) active.add(a.id);
    const orphans = new Set([...listing.containers.map((c) => c.taskId), ...listing.networks.map((n) => n.taskId)].filter((id) => !active.has(id)));
    for (const taskId of orphans) {
      try {
        await deps.launcher.delete(taskId);
        removed.push(taskId);
      } catch (e) {
        console.error('[worker] 고아 컴퓨터 지우기 실패', { taskId }, e);
      }
    }
  } catch (e) {
    console.error('[worker] launcher 정리 실패', e);
  }
  return removed;
}
