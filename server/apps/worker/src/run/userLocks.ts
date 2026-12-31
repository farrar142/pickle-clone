/** 컴퓨터 큐의 job 이 쥐는 잠금. 정리(주인 잃은 대기·계정 지우기)도 같은 잠금으로 쥔 job 이 없는지 본다. */
import type { Redis } from 'ioredis';
import { DEFAULT_PREFIX } from '@pickle/queues';
import { UserLock } from '@pickle/core/base/userLock.js';

/** 한 사용자가 함께 돌릴 수 있는 작업 job 의 수. 전체 자리(컴퓨터 칸 + 컴퓨터를 쓰지 않는 몫)를 한 사용자가 차지하지 않게 한다. */
export const TASKS_PER_USER = 3;

const RUN_LOCKS = Array.from({ length: TASKS_PER_USER }, (_, i) => `run-lock-${i}`);
/** 그 사용자의 job 이 쥐는 컴퓨터 큐의 잠금 이름. */
export const COMPUTER_QUEUE_LOCKS = ['computer-lock', ...RUN_LOCKS];

const lockOf = (redis: Redis, prefix: string, name: string): UserLock => new UserLock(redis, { prefix, name, ttlMs: 60_000, queue: false });

/** 사용자의 컴퓨터: 처음 쓸 때 잡고 job 이 끝날 때 놓는다. 사용자당 컨테이너는 하나다. */
export const computerUserLock = (redis: Redis, prefix: string = DEFAULT_PREFIX): UserLock => lockOf(redis, prefix, 'computer-lock');

/** 작업 하나를 돌리는 job 은 하나다. 키는 작업 id 다. */
export const taskRunLock = (redis: Redis, prefix: string = DEFAULT_PREFIX): UserLock => lockOf(redis, prefix, 'task-lock');

/** 사용자의 도는 자리 [TASKS_PER_USER] 개 가운데 하나를 잡는다. 다 찼으면 null. */
export function userRunSlots(redis: Redis, prefix: string = DEFAULT_PREFIX): (userId: string) => Promise<(() => Promise<void>) | null> {
  const locks = RUN_LOCKS.map((name) => lockOf(redis, prefix, name));
  return async (userId) => {
    for (const lock of locks) {
      const release = await lock.tryAcquire(userId);
      if (release) return release;
    }
    return null;
  };
}
