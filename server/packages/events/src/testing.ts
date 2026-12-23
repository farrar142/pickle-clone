// 넷째 조각의 가짜 worker: api 시험에서 `prepare` 를 받아 연결 정보를 써 주는 쪽.
import type { Redis } from 'ioredis';
import { liveConnKey, takeoverChannel, type LiveConnValue } from '@pickle/protocol';
import { subscriberConnection } from './bus.js';

export const FAKE_LIVE_CONNECTION: LiveConnValue = { state: 'ready', connection: { host: '192.0.2.10', port: 8080, credentials: { admin: 'fake-admin', user: 'fake-user' } } };

/** 구독이 선 뒤에 돌아온다. `close()` 로 끊는다. */
export async function fakeTakeoverWorker(redis: Redis, requestId: string, value: LiveConnValue = FAKE_LIVE_CONNECTION): Promise<{ prepared: () => number; close: () => void }> {
  const sub = subscriberConnection(redis);
  let prepared = 0;
  sub.on('message', () => {
    prepared++;
    void redis.set(liveConnKey(requestId), JSON.stringify(value), 'EX', 60);
  });
  await sub.subscribe(takeoverChannel(requestId));
  return { prepared: () => prepared, close: () => sub.disconnect() };
}
