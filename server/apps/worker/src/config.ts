export interface WorkerConfig {
  redisUrl: string;
  /** 동시에 도는 chat 작업 수(사용자 한 명당은 항상 하나). */
  chatConcurrency: number;
  /** launcher 주소. 없으면 컴퓨터가 없는 배포(대화만, 컴퓨터 도구는 모델에 보이지 않는다). */
  launcherUrl: string | null;
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const v = env[key];
  if (!v) throw new Error(`환경 변수 ${key} 가 비어 있다 — .env 에 채운다`);
  return v;
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const c = Number(env.CHAT_CONCURRENCY ?? 4);
  if (!Number.isInteger(c) || c < 1) throw new Error(`CHAT_CONCURRENCY 는 양의 정수여야 한다: ${env.CHAT_CONCURRENCY}`);
  return { redisUrl: required(env, 'REDIS_URL'), chatConcurrency: c, launcherUrl: env.LAUNCHER_URL || null };
}
