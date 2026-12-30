import { and, desc, eq } from 'drizzle-orm';
import { messages, users, type DbExecutor, notRewound } from '@pickle/db';
import type { Locale } from '@pickle/protocol';

/** 서버가 사용자에게 내는 글의 언어(명세 16 §10). 만드는 때에 옮기고, 저장한 글은 다시 옮기지 않는다. */
export async function userLocale(db: DbExecutor, userId: string): Promise<Locale> {
  const [u] = await db.select({ locale: users.locale }).from(users).where(eq(users.id, userId)).limit(1);
  return u?.locale ?? 'ko';
}

/** 사용자가 방금 쓴 말. 없으면 빈 글. */
export async function lastSaid(db: DbExecutor, userId: string): Promise<string> {
  const rows = await db
    .select({ body: messages.body, clientId: messages.clientId })
    .from(messages)
    .where(and(notRewound, eq(messages.userId, userId), eq(messages.role, 'user'), eq(messages.kind, 'text')))
    .orderBy(desc(messages.seq))
    .limit(10);
  // 버튼으로 생긴 말풍선은 사용자가 쓴 말이 아니다.
  const last = rows.find((r) => !/^(call|perm|choice):/.test(r.clientId ?? ''));
  return (last?.body as { text?: string } | undefined)?.text ?? '';
}
