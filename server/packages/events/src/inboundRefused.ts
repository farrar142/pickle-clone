import { and, eq } from 'drizzle-orm';
import { phoneInbound, phoneUsage, type DbExecutor } from '@pickle/db';

/** 상대가 이 사용자에게 다시 걸지 말라고 한 번호인가. 카드의 경고에만 쓰고 차단하지 않는다. */
export async function inboundRefused(db: DbExecutor, userId: string, numberHash: string): Promise<boolean> {
  const rows = await db
    .select({ id: phoneInbound.id })
    .from(phoneInbound)
    .innerJoin(phoneUsage, eq(phoneUsage.callId, phoneInbound.id))
    .where(and(eq(phoneInbound.userId, userId), eq(phoneInbound.refused, true), eq(phoneUsage.numberHash, numberHash)))
    .limit(1);
  return rows.length > 0;
}
