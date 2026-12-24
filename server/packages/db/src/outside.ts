// 바깥 글 번호(명세 08 §10): 들어온 때(ms)이되, 시계가 뒤로 가도 마지막 번호보다 늘 크다.
import { sql } from 'drizzle-orm';
import type { DbExecutor } from './client.js';

/** 넣거나 고치는 값 자리에 그대로 쓴다. */
export const nextOutsideSql = sql<number>`next_outside()`;

export async function nextOutside(db: DbExecutor): Promise<number> {
  const { rows } = await db.execute<{ n: string }>(sql`SELECT next_outside() AS n`);
  return Number(rows[0]!.n);
}
