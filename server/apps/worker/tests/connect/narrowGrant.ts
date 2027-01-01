// 일부만 허용한 채 남아 있는 옛 연결을 만든다. 새 동의는 모두 허용해야 끝나서 연결한 뒤 좁힌다.
import { eq } from 'drizzle-orm';
import { connections, type Db } from '@pickle/db';

export async function narrowGrant(db: Db, userId: string, grants: string[], accountEmail?: string): Promise<void> {
  const granted = { mail: grants.includes('mail') || grants.includes('mail_read'), mailWrite: grants.includes('mail'), calendar: grants.includes('calendar') };
  const rows = await db.select().from(connections).where(eq(connections.userId, userId));
  for (const row of rows.filter((r) => !accountEmail || r.accountEmail === accountEmail)) {
    await db.update(connections).set({ granted, mailOn: granted.mail, calendarOn: granted.calendar }).where(eq(connections.id, row.id));
  }
}
