import { and, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { appendEvent, messages, type Db } from '@pickle/db';
import type { WireMessage } from '@pickle/protocol';
import { publishEnvelope, type Envelope } from './bus.js';

type MessageRow = typeof messages.$inferSelect;

export function toWireMessage(row: MessageRow): WireMessage {
  return {
    id: row.id,
    ...(row.seq != null ? { seq: row.seq } : {}),
    role: row.role as WireMessage['role'],
    kind: row.kind as WireMessage['kind'],
    body: row.body as Record<string, unknown>,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface NewMessage {
  userId: string;
  role: 'user' | 'pickle';
  kind: WireMessage['kind'];
  body: Record<string, unknown>;
  /** 앱이 만든 전송 식별자. 같은 값을 다시 보내면 새로 만들지 않는다. */
  clientId?: string;
}

export interface PostedMessage {
  message: WireMessage;
  /** false 면 같은 clientId 로 이미 있던 메시지다. */
  created: boolean;
}

/**
 * 말풍선을 저장하고 `message.created` 이벤트를 쓴다(한 트랜잭션). 발행은 커밋 뒤.
 * 같은 사용자·같은 clientId 는 한 줄만 남고 같은 메시지를 돌려준다.
 */
export async function postMessage(db: Db, redis: Redis, m: NewMessage): Promise<PostedMessage> {
  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(messages)
      .values({ userId: m.userId, clientId: m.clientId ?? null, role: m.role, kind: m.kind, body: m.body })
      .onConflictDoNothing({ target: [messages.userId, messages.clientId] })
      .returning();
    if (!row) {
      const [existing] = await tx.select().from(messages).where(and(eq(messages.userId, m.userId), eq(messages.clientId, m.clientId!))).limit(1);
      return { row: existing!, env: null as Envelope | null };
    }
    // 이벤트 payload 에 seq 가 들어가야 하므로 번호가 잡힌 뒤 만들고, 메시지에도 같은 번호를 적는다.
    const ev = await appendEvent(tx, m.userId, 'message.created', (seq) => ({ message: toWireMessage({ ...row, seq }) }));
    const [withSeq] = await tx.update(messages).set({ seq: ev.seq }).where(eq(messages.id, row.id)).returning();
    return { row: withSeq!, env: { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } as Envelope };
  });
  if (result.env) await publishEnvelope(redis, m.userId, result.env);
  return { message: toWireMessage(result.row), created: result.env !== null };
}
