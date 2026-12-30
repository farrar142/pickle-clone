// 작업 진행 알림(명세 20 §3). 보내는 곳은 여기 하나다: 작업을 바꾸는 코드는 따로 부르지 않고, worker 가 주기마다
// Redis 의 띄운 표시와 DB 를 맞춘다. 타이머를 프로세스에 두지 않아 재시작해도 잇는다.
import { and, desc, eq, inArray, isNull, lte } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { cards, permissionRequests, tasks, users, type Db } from '@pickle/db';
import { taskOutcome, type TaskCardState } from '@pickle/events';
import type { TaskProgressPushData, TaskProgressState } from '@pickle/protocol';
import type { PushSender } from './push.js';

export const PROGRESS_TICK_MS = 5_000;
/** 돌기 시작해 이만큼 지나도 끝나지 않은 일만 띄운다. */
export const PROGRESS_AFTER_MS = 15_000;
/** 본문만 바뀐 갱신의 간격과 작업마다의 상한. 상태가 바뀐 것과 끝은 세지 않는다. */
export const PROGRESS_BODY_GAP_MS = 15_000;
export const PROGRESS_BODY_MAX = 60;
const DISMISS_AFTER_MS = 10 * 60_000;
const UPDATE_TTL_MS = 10 * 60_000;
const END_TTL_MS = 24 * 3600_000;
const MARK_SECONDS = 24 * 3600;

const INDEX = 'task:progress:index';
const LOCK = 'task:progress:lock';
const markKey = (taskId: string): string => `task:progress:${taskId}`;
const seqKey = (taskId: string): string => `task:progress:seq:${taskId}`;

interface Mark {
  userId: string;
  cardId: string;
  state: TaskProgressState;
  body: string;
  /** 보낸 `segments/done`. 없으면 ''. */
  bar?: string;
  at: number;
  count: number;
  ended: boolean;
}

export interface ProgressTask {
  status: string;
  errorCode: string | null;
  cancelRequestedAt?: Date | null;
  cancelledAt: Date | null;
}

export interface ProgressWait {
  kind: string;
  choice: boolean;
  pc?: { type?: string } | null;
}

/** 작업과 작업 카드, 열린 요청에서 알림의 상태를 정한다. `task` 가 없으면 지워진 작업이다. */
export function progressStateOf(task: ProgressTask | undefined, card: Pick<TaskCardState, 'declined' | 'unable'> | undefined, wait: ProgressWait | undefined): TaskProgressState {
  if (!task) return 'removed';
  // 끝난 모양은 「한 일」과 같은 곳에서 정한다. 그만둔 일은 그만두기처럼 지운다.
  const outcome = taskOutcome(task, card);
  if (outcome === 'cancelled' || outcome === 'declined') return 'removed';
  if (outcome === 'done' || outcome === 'failed') return outcome;
  if (task.status !== 'awaiting_permission' || !wait) return 'running';
  // PC 는 명령 확인만 허락이고 PC 고르기는 입력, 그 밖(켜지기·손 떼기를 기다림)은 도는 중이다.
  if (wait.kind === 'pc') return wait.pc?.type === 'approve' ? 'approval' : wait.pc?.type === 'pick' ? 'input' : 'running';
  return wait.kind === 'permission' && !wait.choice ? 'approval' : 'input';
}

/** 푸시에 싣는 구간. 다 찬 뒤에도 도는 일은 끝없는 막대라 싣지 않고, 끝까지 채우는 것은 `done` 상태뿐이다. */
export function progressBarOf(state: TaskProgressState, plan: TaskCardState['plan']): { segments?: string; done?: string } {
  if (!plan || state === 'removed') return {};
  const all = plan.segments.length;
  if (plan.done >= all && state !== 'done' && state !== 'failed') return {};
  return { segments: plan.segments.join(','), done: String(state === 'done' ? all : plan.done) };
}

export interface ProgressDeps {
  db: Db;
  redis: Redis;
  push: PushSender;
  now?: () => number;
}

async function readMark(redis: Redis, taskId: string): Promise<Mark | null> {
  const raw = await redis.get(markKey(taskId));
  return raw ? (JSON.parse(raw) as Mark) : null;
}

/** 아직 띄우지 않았고 띄울 때가 된 작업. */
async function newTasks(db: Db, now: number): Promise<string[]> {
  const rows = await db
    .select({ id: tasks.id })
    .from(tasks)
    .innerJoin(users, eq(users.id, tasks.userId))
    .where(and(inArray(tasks.status, ['running', 'awaiting_permission']), lte(tasks.startedAt, new Date(now - PROGRESS_AFTER_MS)), eq(users.notifyAll, true), eq(users.notifyProgress, true), isNull(users.deletedAt)));
  return rows.map((r) => r.id);
}

async function syncTask(d: ProgressDeps, taskId: string, now: number): Promise<void> {
  const { db, redis } = d;
  const mark = await readMark(redis, taskId);
  // 끝냈거나 표시가 만료된 것은 더 보지 않는다.
  if (mark?.ended) {
    await redis.srem(INDEX, taskId);
    return;
  }
  // 번호를 먼저 받고 상태를 읽는다: 큰 번호가 옛 상태를 싣지 않는다.
  const seq = await redis.incr(seqKey(taskId));
  await redis.expire(seqKey(taskId), MARK_SECONDS);
  const [task] = await db.select({ userId: tasks.userId, title: tasks.title, status: tasks.status, errorCode: tasks.errorCode, cancelledAt: tasks.cancelledAt }).from(tasks).where(eq(tasks.id, taskId));
  const [card] = await db.select({ id: cards.id, state: cards.state }).from(cards).where(and(eq(cards.taskId, taskId), isNull(cards.requestId))).limit(1);
  const userId = mark?.userId ?? task?.userId;
  const cardId = mark?.cardId ?? card?.id;
  if (!userId || !cardId) {
    if (!task) await redis.srem(INDEX, taskId);
    return;
  }
  const [wait] = task?.status === 'awaiting_permission'
    ? await db.select({ id: permissionRequests.id, kind: permissionRequests.kind, choice: permissionRequests.choice, pc: permissionRequests.pc }).from(permissionRequests).where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'open'))).orderBy(desc(permissionRequests.createdAt)).limit(1)
    : [];
  const view = card?.state as TaskCardState | undefined;
  const state = progressStateOf(task, view, wait);
  const ended = state === 'done' || state === 'failed' || state === 'removed';
  // 띄운 적 없는 일은 끝도 알리지 않는다.
  if (!mark && ended) return;
  const label = state === 'removed' ? '' : task?.status === 'queued' || task?.status === 'provisioning' ? '준비하는 중' : (view?.currentLabel ?? '');
  const shape = progressBarOf(state, view?.plan);
  const bar = shape.segments ? `${shape.segments}/${shape.done}` : '';
  const same = mark !== null && mark.state === state && (mark.bar ?? '') === bar;
  const bodyOnly = same && mark.body !== label;
  if (same && !bodyOnly) {
    await redis.expire(markKey(taskId), MARK_SECONDS);
    return;
  }
  if (bodyOnly && (now - mark.at < PROGRESS_BODY_GAP_MS || mark.count >= PROGRESS_BODY_MAX)) {
    await redis.expire(markKey(taskId), MARK_SECONDS);
    return;
  }
  const count = (mark?.count ?? 0) + (bodyOnly ? 1 : 0);
  const data: TaskProgressPushData = {
    type: 'task_progress',
    userId,
    taskId,
    cardId,
    seq: String(seq),
    state,
    ...(wait && (state === 'input' || state === 'approval') ? { requestId: wait.id } : {}),
    title: state === 'removed' ? '' : (task?.title ?? view?.title ?? '작업'),
    // 상한에 닿으면 본문이 더 바뀌지 않으므로 낡은 단계 대신 「작업 중」을 남긴다.
    body: mark?.state === state && count >= PROGRESS_BODY_MAX ? '작업 중' : label,
    ...shape,
    ...(ended ? { ended: '1' as const } : {}),
    ...(state === 'done' || state === 'failed' ? { dismissAt: String(now + DISMISS_AFTER_MS) } : {}),
  };
  const wakes = !mark || (mark.state !== state && (state === 'input' || state === 'approval'));
  const sent = (await d.push.progress?.(data, { priority: wakes ? 'HIGH' : 'NORMAL', ttlMs: ended ? END_TTL_MS : UPDATE_TTL_MS })) ?? false;
  if (!mark && !sent) return;
  const next: Mark = { userId, cardId, state, body: label, bar, at: now, count, ended };
  await redis.set(markKey(taskId), JSON.stringify(next), 'EX', MARK_SECONDS);
  if (ended) await redis.srem(INDEX, taskId);
  else await redis.sadd(INDEX, taskId);
}

/** 띄운 알림과 DB 를 한 번 맞춘다. 다른 worker 가 맞추는 중이면 아무것도 하지 않는다. */
export async function reconcileTaskProgress(d: ProgressDeps): Promise<void> {
  if ((await d.redis.set(LOCK, '1', 'PX', 60_000, 'NX')) !== 'OK') return;
  try {
    const now = (d.now ?? Date.now)();
    const shown = await d.redis.smembers(INDEX);
    const known = new Set(shown);
    for (const id of await newTasks(d.db, now)) if (!known.has(id) && !(await d.redis.exists(markKey(id)))) known.add(id);
    for (const id of known) {
      try {
        await syncTask(d, id, now);
      } catch (e) {
        console.warn('[worker] 진행 알림 맞추기 실패', { taskId: id, error: (e as Error).name });
      }
    }
  } finally {
    await d.redis.del(LOCK);
  }
}
