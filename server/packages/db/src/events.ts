import { eq, sql } from 'drizzle-orm';
import type { DbExecutor } from './client.js';
import { events, users } from './schema.js';

export interface AppendedEvent {
  userId: string;
  seq: number;
  type: string;
  payload: unknown;
  createdAt: Date;
}

/**
 * 사용자별 이벤트를 쓴다. 순번을 잡는 UPDATE 가 사용자 행을 커밋까지 잠그므로
 * 같은 사용자의 쓰기는 직렬화되고 번호 순서가 커밋 순서와 같다. Redis publish 는 커밋 뒤에 호출자가 한다.
 * 이미 트랜잭션 안이면(세이브포인트) 바깥 트랜잭션이 끝날 때까지 잠금이 이어진다.
 */
export async function appendEvent(
  db: DbExecutor,
  userId: string,
  type: string,
  /** 값, 또는 잡힌 번호를 받아 값을 만드는 함수(payload 에 번호를 넣어야 할 때). */
  payload: object | string | number | boolean | null | ((seq: number) => unknown),
): Promise<AppendedEvent> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(users)
      .set({ lastEventSeq: sql`${users.lastEventSeq} + 1` })
      .where(eq(users.id, userId))
      .returning({ seq: users.lastEventSeq });
    if (!row) throw new Error(`사용자가 없다: ${userId}`);
    const [ev] = await tx.insert(events).values({ userId, seq: row.seq, type, payload: typeof payload === 'function' ? (payload as (seq: number) => unknown)(row.seq) : payload }).returning();
    return ev as AppendedEvent;
  });
}
