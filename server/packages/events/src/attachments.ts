// 첨부 지우기와 남은 것 정리(명세 15 §3.3, §9.2). API 와 worker 가 함께 쓴다.
import { and, eq, isNotNull, isNull, like, lt, ne, or } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { appendEvent, artifacts, uploadReservations, type Db } from '@pickle/db';
import { publishEnvelope, type Envelope } from './bus.js';

/** 객체 저장소 가운데 지우는 쪽만. */
export interface ObjectRemover {
  delete(key: string): Promise<void>;
  abort(key: string): Promise<void>;
}

/** 붙지 않은 올리기를 지우기까지(명세 15 §3.3). */
export const UNATTACHED_TTL_MS = 24 * 3600_000;
/** 올리는 동안 예약의 시각을 새로 적는 간격과, 그것이 끊겨 죽은 올리기로 보는 시간. */
export const RESERVATION_BEAT_MS = 60_000;
export const RESERVATION_STALE_MS = 10 * 60_000;

type Row = typeof artifacts.$inferSelect;

/**
 * 지운 표시가 켜진 행의 객체를 지우고, 다 지웠으면 키를 비운다. 실패하면 키가 남아 정리가 다시 한다.
 * 같은 키를 쓰는 다른 파일이 있으면 원본은 남긴다.
 */
export async function removeArtifactObjects(db: Db, store: ObjectRemover, row: Pick<Row, 'id' | 'objectKey' | 'thumbnailKey' | 'extractedKey'>): Promise<void> {
  if (row.objectKey) {
    const [shared] = await db.select({ id: artifacts.id }).from(artifacts).where(and(eq(artifacts.objectKey, row.objectKey), ne(artifacts.id, row.id), isNull(artifacts.deletedAt))).limit(1);
    if (!shared) await store.delete(row.objectKey);
  }
  for (const key of [row.thumbnailKey, row.extractedKey]) if (key) await store.delete(key);
  await db.update(artifacts).set({ objectKey: '', thumbnailKey: null, extractedKey: null, extractedBytes: 0 }).where(eq(artifacts.id, row.id));
}

/**
 * 보관함 파일 하나를 지운다: 지운 표시와 `artifact.deleted` 를 먼저 남기고 객체를 지운다.
 * 객체 지우기가 실패해도 지운 것이다. 내 것이 아니거나 없으면 `false`, 이미 지운 것은 `true`.
 */
export async function deleteArtifact(o: { db: Db; redis: Redis; store: ObjectRemover }, userId: string, id: string, at: Date): Promise<boolean> {
  const mine = and(eq(artifacts.id, id), eq(artifacts.userId, userId));
  const done = await o.db.transaction(async (tx) => {
    const [row] = await tx.update(artifacts).set({ deletedAt: at, document: null }).where(and(mine, isNull(artifacts.deletedAt))).returning();
    if (!row) return null;
    const ev = await appendEvent(tx, userId, 'artifact.deleted', { artifactId: id });
    return { row, env: { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } as Envelope };
  });
  if (!done) return (await o.db.select({ id: artifacts.id }).from(artifacts).where(mine).limit(1)).length > 0;
  await publishEnvelope(o.redis, userId, done.env);
  await removeArtifactObjects(o.db, o.store, done.row).catch(() => undefined);
  return true;
}

/** 선을 하루만 둘 수 있는 지도 그림의 객체 폴더 이름. */
export const TEMPORARY_MAP = 'route24';
/** 정리가 늦어도 24시간을 넘기지 않게 한 시간 앞서 지운다. */
const TEMPORARY_MS = 23 * 60 * 60_000;

/** 24시간 붙지 않은 올리기, 죽은 올리기의 예약, 지우지 못한 객체를 거둔다. 하나가 실패해도 나머지를 한다. */
export async function sweepAttachments(o: { db: Db; redis: Redis; store: ObjectRemover }, now: Date): Promise<void> {
  const { db, store } = o;
  // 올린 것만(`clientId`): 조건을 갱신문에 두어, 같은 때에 보내는 말과 둘 중 하나만 이긴다.
  const expired = await db
    .select({ id: artifacts.id, userId: artifacts.userId })
    .from(artifacts)
    .where(and(isNotNull(artifacts.clientId), isNull(artifacts.messageId), isNull(artifacts.reportId), isNull(artifacts.deletedAt), lt(artifacts.createdAt, new Date(now.getTime() - UNATTACHED_TTL_MS))));
  for (const e of expired) {
    await db.update(artifacts).set({ deletedAt: now }).where(and(eq(artifacts.id, e.id), isNull(artifacts.messageId), isNull(artifacts.reportId), isNull(artifacts.deletedAt)));
  }
  const old = await db
    .select({ id: artifacts.id, userId: artifacts.userId })
    .from(artifacts)
    .where(and(like(artifacts.objectKey, `%/tasks/${TEMPORARY_MAP}-%`), isNull(artifacts.deletedAt), lt(artifacts.createdAt, new Date(now.getTime() - TEMPORARY_MS))));
  for (const o2 of old) await deleteArtifact(o, o2.userId, o2.id, now);
  const dead = await db.delete(uploadReservations).where(lt(uploadReservations.createdAt, new Date(now.getTime() - RESERVATION_STALE_MS))).returning();
  for (const r of dead) {
    await store.abort(r.objectKey).catch(() => undefined);
    await store.delete(r.objectKey).catch(() => undefined);
  }
  const left = await db
    .select()
    .from(artifacts)
    .where(and(isNotNull(artifacts.deletedAt), or(ne(artifacts.objectKey, ''), isNotNull(artifacts.thumbnailKey), isNotNull(artifacts.extractedKey))));
  for (const row of left) await removeArtifactObjects(db, store, row).catch(() => undefined);
}
