import { LIVE_ENV, TAKEOVER_DEFAULTS } from '@pickle/protocol';

export interface WorkerConfig {
  redisUrl: string;
  /** 동시에 도는 chat 작업 수(사용자 한 명당은 항상 하나). */
  chatConcurrency: number;
  /** launcher 주소. 없으면 컴퓨터가 없는 배포(대화만, 컴퓨터 도구는 모델에 보이지 않는다). */
  launcherUrl: string | null;
  permission: { holdSeconds: number; maxWaiting: number; maxAsksPerTask: number; maxHolding: number };
  /** 브라우저 직접 조작(`LIVE_PUBLIC_URL` 이 있고 launcher 가 있는 배포). 없으면 `null`. */
  live: { holdSeconds: number; driveSeconds: number; maxPerTask: number } | null;
  /** 컴퓨터 칸 수. launcher 와 같은 `COMPUTER_MAX_CONCURRENT` 를 읽는다. */
  computerSlots: number;
  /** 내 PC 를 쓸 수 있는 사용자 id(`PC_USER_IDS`, `*` 는 모두). 비면 PC 도구가 없다. */
  pcUserIds: string[];
  /** 새 작업을 graph 엔진으로 돌릴 사용자 id(`TASK_GRAPH_USER_IDS`, `*` 는 모두, `off` 는 아무도). 비면 모두 graph. */
  taskGraphUserIds: string[];
  /** 화면 조작을 켠 사용자(`PC_SCREEN_USER_IDS`, `pcUserIds` 안에서). 비면 화면 도구가 없다. */
  pcScreenUserIds: string[];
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

/** 작업 컴퓨터의 launcher 주소. `COMPUTER_ENABLED=0` 이면 주소가 있어도 없는 것으로 본다(compose 는 늘 주소를 준다). */
export const launcherUrlOf = (env: NodeJS.ProcessEnv): string | null => (env.COMPUTER_ENABLED?.trim() === '0' ? null : env.LAUNCHER_URL?.trim() || null);

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const c = Number(env.CHAT_CONCURRENCY ?? 4);
  if (!Number.isInteger(c) || c < 1) throw new Error(`CHAT_CONCURRENCY 는 양의 정수여야 한다: ${env.CHAT_CONCURRENCY}`);
  return { redisUrl: required(env, 'REDIS_URL'), chatConcurrency: c, launcherUrl: launcherUrlOf(env),
    live: env[LIVE_ENV.publicUrl] && launcherUrlOf(env)
      ? {
          holdSeconds: positive(env, LIVE_ENV.holdSeconds, TAKEOVER_DEFAULTS.holdSeconds),
          driveSeconds: positive(env, LIVE_ENV.driveSeconds, TAKEOVER_DEFAULTS.driveSeconds),
          maxPerTask: positive(env, LIVE_ENV.maxPerTask, TAKEOVER_DEFAULTS.maxPerTask),
        }
      : null,
    computerSlots: positive(env, 'COMPUTER_MAX_CONCURRENT', 2),
    pcUserIds: (env.PC_USER_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    taskGraphUserIds: (env.TASK_GRAPH_USER_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    pcScreenUserIds: (env.PC_SCREEN_USER_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    permission: {
      holdSeconds: positive(env, 'PERMISSION_HOLD_SECONDS', 600),
      maxWaiting: positive(env, 'PERMISSION_MAX_WAITING', 5),
      maxAsksPerTask: positive(env, 'PERMISSION_MAX_ASKS_PER_TASK', 5),
      maxHolding: positive(env, 'PERMISSION_MAX_HOLDING', 1),
    },
  };
}
