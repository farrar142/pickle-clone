import { and, eq, isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { cards, type Db, type DbExecutor } from '@pickle/db';
import type { PatchOp } from '@pickle/protocol';
import { publishEnvelope, type Envelope } from './bus.js';
import { patchCardTx } from './cards.js';
import { transitionTask, type TransitionExtra } from './taskState.js';

/** 작업 카드 행을 잠그고 그 id 를 낸다. 작업 행보다 먼저 잠근다(답을 확정하는 쪽과 같은 순서: 요청 → 카드 → 작업). */
export async function lockTaskCardTx(tx: DbExecutor, taskId: string): Promise<string | undefined> {
  const [card] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, taskId), isNull(cards.requestId))).for('update');
  return card?.id;
}

export interface CloseTask extends TransitionExtra {
  userId: string;
  taskId: string;
  ops: PatchOp[];
}

/**
 * 작업을 끝 상태로 바꾸고 작업 카드를 같은 트랜잭션에서 고친다: 한쪽만 바뀌면 카드를 고칠 곳이 없다.
 * 이미 끝난 작업이면 아무것도 하지 않는다. 발행은 부르는 쪽이 커밋 뒤에 한다.
 */
export async function closeTaskTx(tx: DbExecutor, to: 'succeeded' | 'failed', { userId, taskId, ops, ...extra }: CloseTask): Promise<{ closed: boolean; env?: Envelope }> {
  const cardId = await lockTaskCardTx(tx, taskId);
  if (!(await transitionTask(tx, taskId, to, extra))) return { closed: false };
  return { closed: true, ...(cardId ? { env: (await patchCardTx(tx, { userId, cardId, ops })).env } : {}) };
}

/** [closeTaskTx] 를 한 트랜잭션으로 쓰고 커밋한 뒤 발행한다. 닫았으면 true. */
export async function closeTask(db: Db, redis: Redis, to: 'succeeded' | 'failed', o: CloseTask): Promise<boolean> {
  const { closed, env } = await db.transaction((tx) => closeTaskTx(tx, to, o));
  if (env) await publishEnvelope(redis, o.userId, env);
  return closed;
}
