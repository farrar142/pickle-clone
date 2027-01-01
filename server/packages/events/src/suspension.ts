/**
 * 계정 정지(명세 21 §16.22). 운영자가 적고 푼다. 지우지 않고, 시작하는 자리와 다음 단계에서 이것을 본다.
 */
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { sessions, users, type Db, type DbExecutor } from '@pickle/db';
import type { Redis } from 'ioredis';
import { publishSessionCut } from './bus.js';

export async function isSuspended(db: DbExecutor, userId: string): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, userId), isNotNull(users.suspendedAt)));
  return !!row;
}

/** 정지하고 열려 있는 연결을 끊는다. 세션은 남겨 풀면 다시 로그인하지 않고 쓴다. 없는 사용자면 false. */
export async function suspendAccount(db: Db, redis: Redis, userId: string, reason: string, at: Date = new Date()): Promise<boolean> {
  const rows = await db.update(users).set({ suspendedAt: at, suspensionReason: reason.trim() || null }).where(eq(users.id, userId)).returning({ id: users.id });
  if (rows.length === 0) return false;
  const live = await db.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  await publishSessionCut(redis, live.map((s) => s.id));
  return true;
}

export async function releaseAccount(db: Db, userId: string): Promise<boolean> {
  const rows = await db.update(users).set({ suspendedAt: null, suspensionReason: null }).where(eq(users.id, userId)).returning({ id: users.id });
  return rows.length > 0;
}
