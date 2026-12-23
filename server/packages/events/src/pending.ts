import type { Redis } from 'ioredis';
import { subscriberConnection } from './bus.js';

/**
 * 사용자별 「아직 안 끝난 일」 표시. 버튼 답이 새 말의 판정을 기다리고(`judging`), 대화 차례가 그렇게 기다리던
 * 버튼 답이 확정되기를 기다린다(`held`). 표시는 항목마다 수명이 있어, 치우지 못하고 죽어도 기다림은 끝난다.
 */
export type PendingKind = 'judging' | 'held';

const keyOf = (kind: PendingKind, userId: string) => `pickle:pending:${kind}:${userId}`;

export async function markPending(redis: Redis, kind: PendingKind, userId: string, member: string, ttlMs: number): Promise<void> {
  const key = keyOf(kind, userId);
  await redis.multi().zadd(key, Date.now() + ttlMs, member).pexpire(key, ttlMs).exec();
}

export async function clearPending(redis: Redis, kind: PendingKind, userId: string, member: string): Promise<void> {
  const key = keyOf(kind, userId);
  await redis.multi().zrem(key, member).publish(key, member).exec();
}

/** 표시가 모두 치워지거나 수명이 다하거나 `timeoutMs` 가 지나면 돌아온다. */
export async function waitNonePending(redis: Redis, kind: PendingKind, userId: string, timeoutMs: number): Promise<void> {
  const key = keyOf(kind, userId);
  /** 남은 표시 가운데 가장 늦게 다하는 시각. 없으면 null. */
  const latest = async () => {
    await redis.zremrangebyscore(key, '-inf', Date.now());
    const [, score] = await redis.zrange(key, -1, -1, 'WITHSCORES');
    return score === undefined ? null : Number(score);
  };
  if ((await latest()) === null) return;
  const deadline = Date.now() + timeoutMs;
  const sub = subscriberConnection(redis);
  let wake = (): void => {};
  try {
    sub.on('message', () => wake());
    sub.on('error', () => wake());
    await sub.subscribe(key);
    for (;;) {
      // 읽기 전에 귀를 연다: 읽는 사이에 온 알림을 놓치지 않는다.
      const woke = new Promise<void>((resolve) => (wake = resolve));
      const until = await latest();
      if (until === null || Date.now() >= deadline) return;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([woke, new Promise<void>((resolve) => (timer = setTimeout(resolve, Math.min(until, deadline) - Date.now() + 1)))]);
      clearTimeout(timer);
    }
  } finally {
    sub.disconnect();
  }
}
