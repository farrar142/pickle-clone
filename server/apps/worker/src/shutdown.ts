import type { Redis } from 'ioredis';

/** 도는 작업이 없는데 닫기가 이 시간 안에 안 끝나면 기다리지 않는다(ms). */
export const IDLE_CLOSE_MS = 5_000;

export interface ShutdownOptions {
  /** 차례대로 닫을 것. 이름은 실패 로그에 남는다. */
  steps: Array<[name: string, close: () => Promise<unknown>]>;
  /** 지금 처리 중인 job 수. 0 보다 크면 끝까지 기다린다(상한은 compose 의 `stop_grace_period`). */
  active: () => number;
  redis: Redis;
  idleMs?: number;
  log?: (line: string) => void;
}

/**
 * SIGTERM 뒤 닫기. 종료 코드를 돌려준다.
 * BullMQ 의 `Worker.close()` 는 Redis 에 다시 붙는 중이면(비밀번호가 바뀌었거나 내려갔을 때) 끝나지 않는다.
 */
export async function shutdown({ steps, active, redis, idleMs = IDLE_CLOSE_MS, log = console.error }: ShutdownOptions): Promise<number> {
  let redisError = '';
  const onError = (e: Error) => void (redisError = e.message);
  redis.on('error', onError);
  let step = '';
  let timer: NodeJS.Timeout | undefined;
  const stuck = new Promise<never>((_, reject) => {
    let idleSince: number | null = null;
    timer = setInterval(() => {
      if (active() > 0) return void (idleSince = null);
      idleSince ??= Date.now();
      if (Date.now() - idleSince >= idleMs) reject(new Error(`도는 작업이 없는데 ${idleMs}ms 안에 닫히지 않았다`));
    }, Math.min(idleMs / 5, 200));
  });
  const close = async () => {
    for (const [name, run] of steps) {
      step = name;
      await run();
    }
  };
  try {
    await Promise.race([close(), stuck]);
    return 0;
  } catch (e) {
    log(`[worker] 종료 실패 — 단계 ${step}, redis ${redis.status}${redisError ? ` (${redisError})` : ''}: ${(e as Error).message}`);
    return 1;
  } finally {
    clearInterval(timer);
    redis.off('error', onError);
  }
}
