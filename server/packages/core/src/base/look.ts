import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { contacts, pickles, type Db } from '@pickle/db';
import { publishEvent } from '@pickle/events';
import type { PickleLook } from '@pickle/protocol';

/** 화면과 말이 함께 쓰는 저장. 내 기기와, 나를 연락처에 둔 사람에게 알린다. 피클이 없으면 false. */
export async function saveLook(db: Db, redis: Redis, userId: string, look: PickleLook): Promise<boolean> {
  const saved = await db.update(pickles).set({ look }).where(eq(pickles.userId, userId)).returning({ id: pickles.id });
  if (!saved.length) return false;
  await publishEvent(db, redis, userId, 'pickle.look', { look });
  const watchers = await db.select({ userId: contacts.userId }).from(contacts).where(eq(contacts.peerUserId, userId));
  for (const w of watchers) await publishEvent(db, redis, w.userId, 'contacts.changed', {});
  return true;
}

export async function readLook(db: Db, userId: string): Promise<PickleLook> {
  const [p] = await db.select({ look: pickles.look }).from(pickles).where(eq(pickles.userId, userId)).limit(1);
  return (p?.look as PickleLook | undefined) ?? null;
}
