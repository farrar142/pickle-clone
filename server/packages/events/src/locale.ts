import { eq } from 'drizzle-orm';
import { users, type DbExecutor } from '@pickle/db';
import type { Locale } from '@pickle/protocol';

/** 서버가 사용자에게 내는 글의 언어(명세 16 §10). 만드는 때에 옮기고, 저장한 글은 다시 옮기지 않는다. */
export async function userLocale(db: DbExecutor, userId: string): Promise<Locale> {
  const [u] = await db.select({ locale: users.locale }).from(users).where(eq(users.id, userId)).limit(1);
  return u?.locale ?? 'ko';
}
