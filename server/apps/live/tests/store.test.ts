import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { LIVE_KILL_CHANNEL, liveHostKey, liveLeaseKey } from '@pickle/protocol';
import { redisLiveStore } from '../src/store.js';
import { Inbox } from './fakes.js';

// 운영(main.ts)과 같게 ready check 를 끈다. 켜면 복제한 연결의 SUBSCRIBE 가 INFO 보다 먼저 나갈 때 ready check 가 깨진다.
const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379', { enableReadyCheck: false });
const store = redisLiveStore(redis);
const id = `live-test-${process.pid}-${Date.now()}`;

afterAll(async () => {
  store.close();
  await redis.del(liveLeaseKey(id), liveHostKey(id));
  redis.disconnect();
});

describe('Redis', () => {
  it('lease 를 읽고, kill 과 호스트의 지금 값·변화를 받는다', async () => {
    const got = new Inbox<string>();
    await store.onKill((requestId) => got.push(`kill ${requestId}`));
    expect(await store.hasLease(id)).toBe(false);
    await redis.set(liveLeaseKey(id), '1', 'EX', 30);
    expect(await store.hasLease(id)).toBe(true);
    await redis.set(liveHostKey(id), 'shop.example', 'EX', 30);
    const stop = await store.watchHost(id, (host) => got.push(`host ${host}`));
    await redis.publish(liveHostKey(id), 'pay.example');
    await redis.publish(LIVE_KILL_CHANNEL, id);
    await got.next((m) => m === `kill ${id}`);
    expect(got.all.filter((m) => m.startsWith('host'))).toEqual(['host shop.example', 'host pay.example']);
    stop();
  });

  it('연결이 준비되기 전에 구독해도 kill 을 받는다', async () => {
    const base = new Redis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');
    const got = new Inbox<string>();
    const errors: string[] = [];
    let subscribed!: () => void;
    const listening = new Promise<void>((resolve) => (subscribed = resolve));
    const duplicate = base.duplicate.bind(base);
    // 소켓은 붙었고 ready 확인은 아직인 순간에 구독이 나가게 한다.
    base.duplicate = (options) => {
      const sub = duplicate(options);
      sub.on('error', (e) => errors.push(e.message));
      sub.once('connect', () => void early.onKill((requestId) => got.push(requestId)).then(subscribed));
      return sub;
    };
    const early = redisLiveStore(base);
    await listening;
    // 다음 구독은 연결이 ready 를 지나야 끝난다.
    await early.watchHost(id, () => {});
    await base.publish(LIVE_KILL_CHANNEL, id);
    await got.next((m) => m === id);
    expect(errors).toEqual([]);
    early.close();
    base.disconnect();
  });
});
