import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from './client.js';
import { invites } from './schema.js';

/** 초대 코드를 한 번만 쓴다. 조건부 UPDATE 라 동시에 불러도 하나만 true 다. */
export async function consumeInvite(db: Db, inviteId: string, userId: string): Promise<boolean> {
  const rows = await db
    .update(invites)
    .set({ usedBy: userId, usedAt: new Date() })
    .where(and(eq(invites.id, inviteId), isNull(invites.usedBy)))
    .returning({ id: invites.id });
  return rows.length === 1;
}
