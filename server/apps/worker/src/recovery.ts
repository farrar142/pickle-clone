import { eq, inArray } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Launcher } from '@pickle/computer';
import { cards, tasks, type Db } from '@pickle/db';
import { SYSTEM_BODY_FLAG } from '@pickle/agent';
import { patchCard, postMessage } from '@pickle/events';
import { ACTIVE_STATUSES, transitionTask } from './taskState.js';
import { taskFailedText } from './texts.js';

export interface RecoveryResult {
  /** `interrupted` 로 닫은 작업 id */
  interrupted: string[];
  /** launcher 에서 지운 작업 id */
  removed: string[];
}

/**
 * worker 시작 때 정리(명세 §8): `provisioning`·`running` 으로 남은 작업은 worker 가 죽으면서 끊긴 것이라
 * `failed(interrupted)` 로 닫고 카드를 패치하고 안내 말풍선을 남긴다. 그 뒤 launcher 의 `list()` 에서
 * 활성 작업(`queued` — 아직 컴퓨터가 없다)이 아닌 컨테이너·네트워크를 지운다.
 * launcher 가 안 닿아도 작업 닫기는 끝낸다(남은 컨테이너는 launcher 의 오래된 것 정리가 거둔다).
 */
export async function recoverInterruptedTasks(deps: { db: Db; redis: Redis; launcher?: Launcher; now?: () => Date }): Promise<RecoveryResult> {
  const { db, redis } = deps;
  const now = deps.now ?? (() => new Date());
  const result: RecoveryResult = { interrupted: [], removed: [] };

  const stuck = await db.select({ id: tasks.id, userId: tasks.userId }).from(tasks).where(inArray(tasks.status, ['provisioning', 'running']));
  for (const t of stuck) {
    const finishedAt = now();
    if (!(await transitionTask(db, t.id, 'failed', { errorCode: 'interrupted', finishedAt }))) continue;
    result.interrupted.push(t.id);
    const [card] = await db.select({ id: cards.id }).from(cards).where(eq(cards.taskId, t.id)).limit(1);
    if (card) {
      await patchCard(db, redis, { userId: t.userId, cardId: card.id, ops: [{ op: 'replace', path: '/status', value: 'failed' }, { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() }] }).catch((e) =>
        console.error('[worker] 중단 카드 패치 실패', { taskId: t.id }, e),
      );
    }
    await postMessage(db, redis, { userId: t.userId, role: 'pickle', kind: 'text', body: { text: taskFailedText('interrupted'), [SYSTEM_BODY_FLAG]: true }, clientId: `task-failed:${t.id}` }).catch((e) =>
      console.error('[worker] 중단 안내 실패', { taskId: t.id }, e),
    );
  }

  if (deps.launcher) {
    try {
      const active = new Set((await db.select({ id: tasks.id }).from(tasks).where(inArray(tasks.status, [...ACTIVE_STATUSES]))).map((t) => t.id));
      const listing = await deps.launcher.list();
      const orphans = new Set([...listing.containers.map((c) => c.taskId), ...listing.networks.map((n) => n.taskId)].filter((id) => !active.has(id)));
      for (const taskId of orphans) {
        await deps.launcher.delete(taskId);
        result.removed.push(taskId);
      }
    } catch (e) {
      console.error('[worker] launcher 정리 실패', e);
    }
  }
  return result;
}
