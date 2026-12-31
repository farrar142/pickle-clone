import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;
const RENEW = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;

/** 이미 같은 사용자의 작업이 돌고 있다. */
export class LockBusy extends Error {}

export interface UserLockOptions {
  prefix: string;
  /** 잠금 수명(ms). 일하는 동안 절반마다 연장한다. */
  ttlMs?: number;
  /** 잠금 키 이름. 큐마다 다른 이름을 써서 서로 막지 않게 한다. */
  name?: string;
  /** false 면 같은 프로세스에서도 줄 세우지 않고 바로 `LockBusy`(컴퓨터 칸이 기다리는 작업에 막히지 않게). 기본은 줄 세움. */
  queue?: boolean;
}

/**
 * 사용자별 직렬화: 프로세스 안에서는 순서대로 줄을 세우고, 여러 프로세스 사이에서는 Redis 잠금으로 막는다.
 * 잠금을 못 얻으면 `LockBusy` — 부르는 쪽이 작업을 잠깐 미룬다.
 */
export class UserLock {
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly ttl: number;

  constructor(
    private readonly redis: Redis,
    private readonly opts: UserLockOptions,
  ) {
    this.ttl = opts.ttlMs ?? 60_000;
  }

  async run<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    if (this.opts.queue === false && this.tails.has(userId)) throw new LockBusy(userId);
    const prev = this.tails.get(userId) ?? Promise.resolve();
    const mine = prev.catch(() => {}).then(() => this.withRedisLock(userId, fn));
    this.tails.set(userId, mine);
    try {
      return await mine;
    } finally {
      if (this.tails.get(userId) === mine) this.tails.delete(userId);
    }
  }

  private async withRedisLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const release = await this.tryAcquire(userId);
    if (!release) throw new LockBusy(userId);
    try {
      return await fn();
    } finally {
      await release();
    }
  }

  /** 일하는 도중에 잡아 뒤에 놓는 잠금. 남이 쥐고 있으면 null. 줄 세우지 않는다. */
  async tryAcquire(userId: string): Promise<(() => Promise<void>) | null> {
    const key = `${this.opts.prefix}:${this.opts.name ?? 'chat-lock'}:${userId}`;
    const token = randomUUID();
    const ok = await this.redis.set(key, token, 'PX', this.ttl, 'NX');
    if (ok !== 'OK') return null;
    const renew = setInterval(() => void this.redis.eval(RENEW, 1, key, token, String(this.ttl)).catch(() => {}), this.ttl / 2);
    return async () => {
      clearInterval(renew);
      await this.redis.eval(RELEASE, 1, key, token).catch(() => {});
    };
  }
}
