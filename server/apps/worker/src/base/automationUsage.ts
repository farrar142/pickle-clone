// 하루 한도 셈(명세 11 §6). 확인·알림 쪽이 함께 쓴다.
import { eq, sql } from 'drizzle-orm';
import { automationUsage, users, type DbExecutor } from '@pickle/db';
import { wallTime, DEFAULT_TIME_ZONE } from '@pickle/protocol';

export type UsageKind = (typeof automationUsage.$inferSelect)['kind'];

/**
 * 사용자 날짜의 셈을 `n` 올린다. 올린 뒤가 `max` 를 넘으면 올리지 않고 false.
 * `automationId` 가 null 이면 사람 전체의 셈이다.
 */
export async function takeUsage(db: DbExecutor, o: { userId: string; automationId: string | null; kind: UsageKind; max: number; n?: number; now: Date }): Promise<boolean> {
  const n = o.n ?? 1;
  if (n > o.max) return false;
  const [u] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, o.userId));
  const day = wallTime(o.now, u?.timezone ?? DEFAULT_TIME_ZONE).toISOString().slice(0, 10);
  const rows = await db
    .insert(automationUsage)
    .values({ userId: o.userId, automationId: o.automationId, day, kind: o.kind, count: n })
    .onConflictDoUpdate({
      target: [automationUsage.userId, automationUsage.automationId, automationUsage.day, automationUsage.kind],
      set: { count: sql`${automationUsage.count} + ${n}` },
      setWhere: sql`${automationUsage.count} + ${n} <= ${o.max}`,
    })
    .returning({ count: automationUsage.count });
  return rows.length > 0;
}
