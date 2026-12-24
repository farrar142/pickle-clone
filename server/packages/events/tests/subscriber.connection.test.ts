import { afterAll, describe, expect, it } from 'vitest';
import { createRedis, subscriberConnection } from '../src/bus.js';

const redis = createRedis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');
let sub: ReturnType<typeof subscriberConnection>;
afterAll(() => {
  sub.disconnect();
  redis.disconnect();
});

describe('구독 연결', () => {
  it('Redis 가 준비되기 전에 구독해도 알림을 받는다', async () => {
    const channel = `subscriber-test-${process.pid}-${Date.now()}`;
    const errors: string[] = [];
    // `connect` 를 듣기 직전에 만든다: 먼저 만들면 시험이 늦게 시작할 때 이미 지나가 있다.
    sub = subscriberConnection(redis);
    sub.on('error', (e) => errors.push(e.message));
    const got = new Promise<string>((resolve) => sub.once('message', (_c, message: string) => resolve(message)));
    // 소켓은 붙었고 아직 ready 가 아닌 순간.
    await new Promise<void>((resolve) => sub.once('connect', () => resolve()));
    await sub.subscribe(channel);
    if (sub.status !== 'ready') await new Promise<void>((resolve) => sub.once('ready', () => resolve()));
    await redis.publish(channel, '답');
    expect(await got).toBe('답');
    expect(errors).toEqual([]);
  });
});
