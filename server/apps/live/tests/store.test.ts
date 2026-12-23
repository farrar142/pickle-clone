import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { LIVE_KILL_CHANNEL, liveHostKey, liveLeaseKey } from '@pickle/protocol';
import { redisLiveStore } from '../src/store.js';
import { Inbox } from './fakes.js';

const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');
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
});
