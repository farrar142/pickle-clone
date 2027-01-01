import { and, eq, isNotNull } from 'drizzle-orm';
import { users, type DbExecutor } from '@pickle/db';

export async function isSuspended(db: DbExecutor, userId: string): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, userId), isNotNull(users.suspendedAt)));
  return !!row;
}
