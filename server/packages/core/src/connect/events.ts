import { appendEvent, type Db } from '@pickle/db';
import { publishEnvelope, type Envelope } from '@pickle/events';
import type { Redis } from 'ioredis';
import type { ServerEventType } from '@pickle/protocol';

/** 연결 이벤트 하나를 남기고 발행한다. */
export async function emit(deps: { db: Db; redis: Redis }, userId: string, type: Extract<ServerEventType, `connection.${string}` | 'memory.updated' | 'mcp.changed'>, payload: object): Promise<void> {
  const ev = await appendEvent(deps.db, userId, type, payload);
  await publishEnvelope(deps.redis, userId, { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } as Envelope);
}
