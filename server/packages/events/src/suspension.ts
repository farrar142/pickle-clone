/**
 * 계정 정지(명세 21 §16.22). 운영자가 적고 푼다. 지우지 않고, 시작하는 자리와 다음 단계에서 이것을 본다.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { pcs, sessions, users, type Db, type DbExecutor } from '@pickle/db';
import type { Redis } from 'ioredis';
import { publishSessionCut } from './bus.js';
import { closeSessionCalls, type CallDeps } from './calls.js';
import { cutLive } from './liveCut.js';
import { PC_REQUEST_CHANNEL, type PcRequest } from './pc.js';

// 사용량·티켓은 끊기 길(통화·전화)을 거치지 않고 이것만 가져온다.
export { isSuspended } from './suspended.js';

/** `record` 는 정지·해제를 적는 트랜잭션에서 함께 남긴다(관리자 기록). 없는 사용자이거나 바뀌는 것이 없으면(두 번 누름) 부르지 않는다. */
type RecordTx = (tx: DbExecutor) => Promise<void>;

const mark = (db: Db, userId: string, set: { suspendedAt: Date | null; suspensionReason: string | null }, record?: RecordTx): Promise<boolean> =>
  db.transaction(async (tx) => {
    const [was] = await tx.select({ at: users.suspendedAt, reason: users.suspensionReason }).from(users).where(eq(users.id, userId)).for('update');
    if (!was) return false;
    await tx.update(users).set(set).where(eq(users.id, userId));
    const changed = (was.at === null) !== (set.suspendedAt === null) || was.reason !== set.suspensionReason;
    if (changed) await record?.(tx);
    return true;
  });

/** 정지하고 열려 있는 연결·통화·직접 조작을 끊는다. 세션은 남겨 풀면 다시 로그인하지 않고 쓴다. 없는 사용자면 false. */
export async function suspendAccount(db: Db, redis: Redis, userId: string, reason: string, at: Date = new Date(), rooms?: CallDeps['rooms'], record?: RecordTx): Promise<boolean> {
  if (!(await mark(db, userId, { suspendedAt: at, suspensionReason: reason.trim() || null }, record))) return false;
  const live = await db.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  await publishSessionCut(redis, live.map((s) => s.id));
  await cutLive(db, redis, [userId]);
  for (const { id } of await db.select({ id: pcs.id }).from(pcs).where(eq(pcs.userId, userId))) await redis.publish(PC_REQUEST_CHANNEL, JSON.stringify({ kind: 'disconnect', userId, pcId: id } satisfies PcRequest));
  await closeSessionCalls({ db, redis, ...(rooms ? { rooms } : {}) }, userId, 'all', at.getTime());
  return true;
}

export async function releaseAccount(db: Db, userId: string, record?: RecordTx): Promise<boolean> {
  return mark(db, userId, { suspendedAt: null, suspensionReason: null }, record);
}
