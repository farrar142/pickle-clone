// 확인의 위치(`connections.cursors.watch`, 명세 11 §14). 동기의 `cursors.mail` 과 섞지 않고 제 칸만 바꾼다.
import { eq, inArray, sql } from 'drizzle-orm';
import { automations, connections, type DbExecutor } from '@pickle/db';
import type { AutomationRow } from '@pickle/core/base/automationContract.js';

export type WatchKind = 'mail' | 'calendar';

export const watchCursor = <T>(cursors: unknown, kind: WatchKind): T | undefined => (cursors as { watch?: Partial<Record<WatchKind, T>> } | null)?.watch?.[kind];

export async function saveWatchCursor(db: DbExecutor, connectionId: string, kind: WatchKind, value: object): Promise<void> {
  const base = sql`coalesce(${connections.cursors}, '{}'::jsonb)`;
  const watch = sql`coalesce(${connections.cursors}->'watch', '{}'::jsonb) || jsonb_build_object(${kind}::text, ${JSON.stringify(value)}::jsonb)`;
  await db.update(connections).set({ cursors: sql`${base} || jsonb_build_object('watch', ${watch})` }).where(eq(connections.id, connectionId));
}

/**
 * 확인하는 동안 고치거나 멈추거나 지워 결과가 버려지는 자동화(`commitCheck` 와 같은 조건).
 * 커서는 연결의 것이라 `commit` 의 트랜잭션에서 이것을 보고 그 몫을 앞에 둔다. 행은 부르는 쪽이 잠갔다.
 */
export async function droppedSince(tx: DbExecutor, loaded: AutomationRow[]): Promise<{ before: AutomationRow; on: boolean }[]> {
  if (loaded.length === 0) return [];
  const rows = await tx.select().from(automations).where(inArray(automations.id, loaded.map((a) => a.id)));
  return loaded.flatMap((before) => {
    const row = rows.find((a) => a.id === before.id);
    const on = !!row && !row.deletedAt && row.state === 'on';
    return on && row.version === before.version ? [] : [{ before, on }];
  });
}
