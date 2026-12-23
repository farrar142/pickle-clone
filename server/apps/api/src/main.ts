import { checkLlmConfig } from '@pickle/agent';
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { createPeerTasks, createRedis } from '@pickle/events';
import { createQueues } from '@pickle/queues';
import { dbLoginStateRows, NodeLoginStateStore, secretVaultFromEnv, useLogReaderFromEnv } from '@pickle/vault';
import { MinioStore, minioConfigFromEnv } from '@pickle/storage';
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
const store = minio ? new MinioStore(minio) : null;
// `VAULT_GATE_URL` 이 없으면 비밀 보관은 꺼진다. 로그인 상태를 지우려면 객체 저장소가 필요하다.
const secrets = secretVaultFromEnv('api');
if (secrets && !store) console.warn('[api] MINIO_ENDPOINT 가 없다 — 비밀 보관은 404');
const logs = useLogReaderFromEnv();
const vault = secrets && logs && store ? { secrets, logs, loginStates: new NodeLoginStateStore({ rows: dbLoginStateRows(handle.db), objects: store, vault: secrets }) } : null;
const app = buildApp({ db: handle.db, config, redis, ...(store ? { store } : {}), ...(vault ? { vault } : {}), setupQueue: queues.setupQueue, chatQueue: queues.chatQueue, computerQueue: queues.computerQueue, connectQueue: queues.connect, scheduleQueue: queues.schedule, voiceQueue: queues.voice, phoneQueue: queues.phone, peer: { transport: queues.peerTransport, tasks: createPeerTasks({ computerQueue: queues.computerQueue }), changed: queues.peerChanged } });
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
