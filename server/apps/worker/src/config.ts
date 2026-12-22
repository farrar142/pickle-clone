export interface WorkerConfig {
  redisUrl: string;
  /** 동시에 도는 chat 작업 수(사용자 한 명당은 항상 하나). */
  chatConcurrency: number;
  /** launcher 주소. 없으면 컴퓨터가 없는 배포(대화만, 컴퓨터 도구는 모델에 보이지 않는다). */
  launcherUrl: string | null;
  permission: { holdSeconds: number; maxWaiting: number; maxAsksPerTask: number; maxHolding: number };
  /** 컴퓨터 칸 수. launcher 와 같은 `COMPUTER_MAX_CONCURRENT` 를 읽는다. */
  computerSlots: number;
  /** 채팅 답 판정의 시간 한도. */
  classifyTimeoutMs: number;
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const v = env[key];
  if (!v) throw new Error(`환경 변수 ${key} 가 비어 있다 — .env 에 채운다`);
  return v;
}

function positive(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const n = Number(env[key] || fallback);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${key} 는 양의 정수여야 한다: ${env[key]}`);
  return n;
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const c = Number(env.CHAT_CONCURRENCY ?? 4);
  if (!Number.isInteger(c) || c < 1) throw new Error(`CHAT_CONCURRENCY 는 양의 정수여야 한다: ${env.CHAT_CONCURRENCY}`);
  return { redisUrl: required(env, 'REDIS_URL'), chatConcurrency: c, launcherUrl: env.LAUNCHER_URL || null,
    computerSlots: positive(env, 'COMPUTER_MAX_CONCURRENT', 2),
    classifyTimeoutMs: positive(env, 'PERMISSION_CLASSIFY_TIMEOUT_SECONDS', 10) * 1000,
    permission: {
      holdSeconds: positive(env, 'PERMISSION_HOLD_SECONDS', 600),
      maxWaiting: positive(env, 'PERMISSION_MAX_WAITING', 5),
      maxAsksPerTask: positive(env, 'PERMISSION_MAX_ASKS_PER_TASK', 5),
      maxHolding: positive(env, 'PERMISSION_MAX_HOLDING', 1),
    },
  };
}
