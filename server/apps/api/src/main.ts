import { checkLlmConfig } from '@pickle/agent';
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { createRedis } from '@pickle/events';
import { createQueues } from '@pickle/queues';
import { MinioStore, minioConfigFromEnv } from '@pickle/storage';
import { dbLoginStateRows, NodeLoginStateStore, secretVaultFromEnv } from '@pickle/vault';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';

// 컨테이너 안에서는 0.0.0.0:8080. 바깥에는 compose 가 127.0.0.1 로만 연다.
const host = process.env.API_HOST ?? '127.0.0.1';
const port = Number(process.env.API_PORT ?? 8080);

const config = loadConfig();
const handle = createDb(databaseUrlFromEnv());
const redis = createRedis(config.redisUrl);
const queues = createQueues(redis);
const minio = minioConfigFromEnv();
if (!minio) console.warn('[api] MINIO_ENDPOINT 가 없다 — 보관함 본문(render·download)은 503');
const llmCheck = checkLlmConfig();
console.log(JSON.stringify({ event: 'llm_config', ...llmCheck }));
if (!llmCheck.ok) console.warn(`[api] 모델 설정이 비어 있다 — 빠진 키: ${llmCheck.missing.join(', ')}`);
const store = minio ? new MinioStore(minio) : undefined;
// `VAULT_GATE_URL` 이 없는 배포는 `/v1/vault/*` 를 끈다. 로그인 상태를 지우려면 객체 저장소가 있어야 한다.
const secrets = secretVaultFromEnv('api');
if (secrets && !store) throw new Error('VAULT_GATE_URL 을 켜면 MINIO_ENDPOINT 가 있어야 한다');
const vault = secrets && store ? { secrets, loginStates: new NodeLoginStateStore({ rows: dbLoginStateRows(handle.db), objects: store, vault: secrets }) } : undefined;
const app = buildApp({ db: handle.db, config, redis, ...(store ? { store } : {}), ...(vault ? { vault } : {}), setupQueue: queues.setupQueue, chatQueue: queues.chatQueue, computerQueue: queues.computerQueue });
await app.listen({ host, port });

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    void app
      .close()
      .then(() => queues.close())
      .then(() => redis.quit())
      .then(() => handle.close())
      .then(() => process.exit(0));
  });
}
