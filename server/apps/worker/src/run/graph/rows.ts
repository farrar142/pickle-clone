/** 라이브러리 밖에서 체크포인트 표를 보는 두 가지. 작업이 끝나거나 지워질 때는 DB 트리거가 지운다. */
import { sql } from 'drizzle-orm';
import type { DbExecutor } from '@pickle/db';

export async function hasCheckpoint(db: DbExecutor, taskId: string): Promise<boolean> {
  const { rows } = (await db.execute(sql`select 1 from checkpoints where thread_id = ${taskId} limit 1`)) as unknown as { rows: unknown[] };
  return rows.length > 0;
}

export async function dropCheckpoints(db: DbExecutor, taskId: string): Promise<void> {
  for (const table of ['checkpoint_writes', 'checkpoint_blobs', 'checkpoints']) await db.execute(sql`delete from ${sql.identifier(table)} where thread_id = ${taskId}`);
}
