// 확인의 위치(`connections.cursors.watch`, 명세 11 §14). 동기의 `cursors.mail` 과 섞지 않고 제 칸만 바꾼다.
import { eq, sql } from 'drizzle-orm';
import { connections, type DbExecutor } from '@pickle/db';

export type WatchKind = 'mail' | 'calendar';

export const watchCursor = <T>(cursors: unknown, kind: WatchKind): T | undefined => (cursors as { watch?: Partial<Record<WatchKind, T>> } | null)?.watch?.[kind];

export async function saveWatchCursor(db: DbExecutor, connectionId: string, kind: WatchKind, value: object): Promise<void> {
  const base = sql`coalesce(${connections.cursors}, '{}'::jsonb)`;
  const watch = sql`coalesce(${connections.cursors}->'watch', '{}'::jsonb) || jsonb_build_object(${kind}::text, ${JSON.stringify(value)}::jsonb)`;
  await db.update(connections).set({ cursors: sql`${base} || jsonb_build_object('watch', ${watch})` }).where(eq(connections.id, connectionId));
}
