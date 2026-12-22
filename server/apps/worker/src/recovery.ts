import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Launcher } from '@pickle/computer';
import { cards, tasks, type Db } from '@pickle/db';
import { SYSTEM_BODY_FLAG } from '@pickle/agent';
import { patchCard, postMessage } from '@pickle/events';
import { ACTIVE_STATUSES, transitionTask } from './taskState.js';
import { DEFAULT_STALL_MS } from './task.js';
import { taskFailedText } from './texts.js';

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
    const finishedAt = now();
    if (!(await transitionTask(db, t.id, 'failed', { errorCode: 'interrupted', finishedAt }))) continue;
    interrupted.push(t.id);
    const [card] = await db.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, t.id), isNull(cards.requestId))).limit(1);
    if (card) {
      await patchCard(db, redis, { userId: t.userId, cardId: card.id, ops: [{ op: 'replace', path: '/status', value: 'failed' }, { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() }] }).catch((e) =>
        console.error('[worker] 중단 카드 패치 실패', { taskId: t.id }, e),
      );
    }
    await postMessage(db, redis, { userId: t.userId, role: 'pickle', kind: 'text', body: { text: taskFailedText('interrupted'), [SYSTEM_BODY_FLAG]: true }, clientId: `task-failed:${t.id}` }).catch((e) =>
      console.error('[worker] 중단 안내 실패', { taskId: t.id }, e),
    );
  }
  return interrupted;
}

/**
 * worker 시작 때 정리: 끊긴 작업을 닫고([closeStaleTasks]) launcher 의 `list()` 에서 활성 작업이 아닌 컨테이너·네트워크를 지운다.
 * 활성 작업(돌고 있는 남의 것 포함)의 컨테이너는 지우지 않는다. launcher 가 안 닿아도 작업 닫기는 끝낸다.
 */
export async function recoverInterruptedTasks(deps: { db: Db; redis: Redis; launcher?: Launcher; now?: () => Date; staleMs?: number }): Promise<RecoveryResult> {
  const result: RecoveryResult = { interrupted: await closeStaleTasks(deps), removed: [] };
  if (deps.launcher) result.removed = await sweepOrphanComputers({ db: deps.db, launcher: deps.launcher });
  return result;
}

/**
 * 활성 작업이 아닌 컨테이너·네트워크를 지운다. 지우기가 한 번 실패해 남은 고아가 동시 실행 칸을 TTL(1시간)까지
 * 잡고 있으면 다른 사용자 작업이 못 뜨므로, worker 가 시작 때와 주기적으로 부른다.
 * 순서: launcher 목록을 먼저, 활성 작업을 나중에 읽는다(그 사이 막 시작한 작업의 컴퓨터를 고아로 오인하지 않게).
 */
export async function sweepOrphanComputers(deps: { db: Db; launcher: Launcher }): Promise<string[]> {
  const removed: string[] = [];
  try {
    const listing = await deps.launcher.list();
    const active = new Set((await deps.db.select({ id: tasks.id }).from(tasks).where(inArray(tasks.status, [...ACTIVE_STATUSES]))).map((t) => t.id));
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
