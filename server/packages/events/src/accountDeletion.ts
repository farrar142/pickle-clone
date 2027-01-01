/**
 * 계정 삭제 장부와 「지우는 중」 판정(명세 16 §7). 장부는 사용자 행을 참조하지 않아 지운 뒤에도 남고,
 * 커밋한 행의 내용을 덧쓰기만 되는 버킷에도 둔다: DB 를 백업에서 되돌린 뒤 그것을 읽어 다시 지운다.
 */
import { eq, sql } from 'drizzle-orm';
import { accountDeletions, users, type DbExecutor } from '@pickle/db';

export interface LedgerEntry {
  userId: string;
  sessionIds: string[];
  requestedAt: string;
}

/** 객체 저장소에서 장부가 쓰는 것. */
export interface LedgerStore {
  put(key: string, data: Uint8Array, contentType: string): Promise<void>;
}

export const LEDGER_PREFIX = 'deletions/';
export const ledgerKey = (userId: string): string => `${LEDGER_PREFIX}${userId}.json`;

/** 접수 트랜잭션에서 DB 장부 행을 쓴다. 바깥 장부는 커밋한 뒤 `putLedger` 로 쓴다. */
export async function recordDeletion(db: DbExecutor, entry: LedgerEntry): Promise<void> {
  await db
    .insert(accountDeletions)
    .values({ userId: entry.userId, sessionIds: entry.sessionIds, requestedAt: new Date(entry.requestedAt) })
    .onConflictDoNothing();
}

export async function putLedger(store: LedgerStore, entry: LedgerEntry): Promise<void> {
  await store.put(ledgerKey(entry.userId), new TextEncoder().encode(JSON.stringify(entry)), 'application/json');
}

/** 삭제를 접수한(끝났든 아니든) 계정인가. */
export async function wasDeleted(db: DbExecutor, userId: string): Promise<boolean> {
  const [row] = await db.select({ userId: accountDeletions.userId }).from(accountDeletions).where(eq(accountDeletions.userId, userId));
  return !!row;
}

export async function wasDeletedSession(db: DbExecutor, sessionId: string): Promise<boolean> {
  const [row] = await db.select({ userId: accountDeletions.userId }).from(accountDeletions).where(sql`${accountDeletions.sessionIds} ? ${sessionId}`).limit(1);
  return !!row;
}

/** 지우는 중이거나 지웠거나 정지한 사용자. 그 사용자의 일은 시작할 때와 끝낼 때 이것을 본다. 행이 없어도 참이다. */
export async function isGone(db: DbExecutor, userId: string): Promise<boolean> {
  const [u] = await db.select({ deletingAt: users.deletingAt, deletedAt: users.deletedAt, suspendedAt: users.suspendedAt }).from(users).where(eq(users.id, userId));
  return !u || u.deletingAt !== null || u.deletedAt !== null || u.suspendedAt !== null;
}
