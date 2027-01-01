// 같은 페이지를 여러 사람이 지켜보면 한 번만 받는다(명세 21 §16.18). 쿠키 없이 받는 공개 글만 나눈다.
import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { PageFetcher } from './pageFetcher.js';

const LOCK_MS = 30_000;

export const sharedKey = (kind: string, ...parts: string[]): string => `watch:seats:${kind}:${createHash('sha256').update(parts.join('\n')).digest('hex')}`;

/** [ttlMs] 안에 누가 받았으면 그 답을 쓴다. 거절도 나눠, 거절한 사이트를 사람 수만큼 두드리지 않는다. */
export function sharedFetcher(inner: PageFetcher, redis: Redis, ttlMs: number): PageFetcher {
  return {
    async fetch(url, userId) {
      const key = sharedKey('page', url);
      const hit = await redis.get(key);
      if (hit) return JSON.parse(hit) as Awaited<ReturnType<PageFetcher['fetch']>>;
      const lock = `${key}:lock`;
      if (!(await redis.set(lock, '1', 'PX', LOCK_MS, 'NX'))) return { ok: false, reason: 'busy', retryAfterSeconds: 10 };
      try {
        const res = await inner.fetch(url, userId);
        if (res.ok || res.reason === 'blocked') await redis.set(key, JSON.stringify(res), 'PX', ttlMs);
        return res;
      } finally {
        await redis.del(lock);
      }
    },
  };
}
