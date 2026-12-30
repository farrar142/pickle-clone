// 봉투와 말풍선의 바깥 꼴. 다른 파일을 부르지 않아, 발행하는 쪽이 서로 물리지 않는다.
import type { Redis } from 'ioredis';
import type { messages } from '@pickle/db';
import type { ReplyQuote, WireMessage } from '@pickle/protocol';

/** 사용자 하나의 이벤트 채널. api 는 연결마다 이 채널을 구독한다. */
export const eventChannel = (userId: string): string => `pickle:events:${userId}`;
/** Redis 로 나가는 봉투. `id` 가 없으면 일시적인 이벤트(재생 대상 아님). */
export interface Envelope {
  id?: number;
  type: string;
  ts: string;
  payload: unknown;
}

/** 이미 쓴 이벤트를 발행한다(트랜잭션 커밋 뒤에 부른다). */
export async function publishEnvelope(redis: Redis, userId: string, env: Envelope): Promise<void> {
  await redis.publish(eventChannel(userId), JSON.stringify(env));
}

export function toWireMessage(row: typeof messages.$inferSelect, replyTo?: ReplyQuote): WireMessage {
  return {
    ...(replyTo ? { replyTo } : {}),
    id: row.id,
    ...(row.seq != null ? { seq: row.seq } : {}),
    role: row.role as WireMessage['role'],
    kind: row.kind as WireMessage['kind'],
    body: row.body as Record<string, unknown>,
    createdAt: row.createdAt.toISOString(),
  };
}
