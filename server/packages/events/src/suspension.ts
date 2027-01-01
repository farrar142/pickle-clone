/**
 * 계정 정지(명세 21 §16.22). 운영자가 적고 푼다. 지우지 않고, 시작하는 자리와 다음 단계에서 이것을 본다.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { pcs, sessions, users, type Db } from '@pickle/db';
import type { Redis } from 'ioredis';
import { publishSessionCut } from './bus.js';
import { closeSessionCalls, type CallDeps } from './calls.js';
import { cutLive } from './liveCut.js';
import { PC_REQUEST_CHANNEL, type PcRequest } from './pc.js';

// 사용량·티켓은 끊기 길(통화·전화)을 거치지 않고 이것만 가져온다.
export { isSuspended } from './suspended.js';

/** 정지하고 열려 있는 연결·통화·직접 조작을 끊는다. 세션은 남겨 풀면 다시 로그인하지 않고 쓴다. 없는 사용자면 false. */
export async function suspendAccount(db: Db, redis: Redis, userId: string, reason: string, at: Date = new Date(), rooms?: CallDeps['rooms']): Promise<boolean> {
  const rows = await db.update(users).set({ suspendedAt: at, suspensionReason: reason.trim() || null }).where(eq(users.id, userId)).returning({ id: users.id });
  if (rows.length === 0) return false;
  const live = await db.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  await publishSessionCut(redis, live.map((s) => s.id));
  await cutLive(db, redis, [userId]);
  for (const { id } of await db.select({ id: pcs.id }).from(pcs).where(eq(pcs.userId, userId))) await redis.publish(PC_REQUEST_CHANNEL, JSON.stringify({ kind: 'disconnect', userId, pcId: id } satisfies PcRequest));
  await closeSessionCalls({ db, redis, ...(rooms ? { rooms } : {}) }, userId, 'all', at.getTime());
  return true;
}

export async function releaseAccount(db: Db, userId: string): Promise<boolean> {
  const rows = await db.update(users).set({ suspendedAt: null, suspensionReason: null }).where(eq(users.id, userId)).returning({ id: users.id });
  return rows.length > 0;
}
