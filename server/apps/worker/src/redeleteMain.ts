/** 복원 뒤 다시 지우기(docs/operations.md). api·worker 를 띄우기 전에 한 번 돌린다. */
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { createRedis, NO_PEER_TASKS } from '@pickle/events';
import { HttpLauncher } from '@pickle/computer';
import { createQueues, DEFAULT_PREFIX } from '@pickle/queues';
import { MinioStore, minioConfigFromEnv } from '@pickle/storage';
import { loadWorkerConfig } from '@pickle/core/base/config.js';
import { redelete } from './account/deletion.js';

const config = loadWorkerConfig();
const minio = minioConfigFromEnv();
const bucket = process.env.ACCOUNT_DELETION_BUCKET;
if (!minio || !bucket) throw new Error('MINIO_ENDPOINT 와 ACCOUNT_DELETION_BUCKET 이 있어야 한다');
const handle = createDb(databaseUrlFromEnv());
const redis = createRedis(config.redisUrl);
const queues = createQueues(redis);
const launcher = config.launcherUrl ? new HttpLauncher({ baseUrl: config.launcherUrl, timeoutMs: 120_000 }) : undefined;
const out = await redelete(
  {
    db: handle.db,
    redis,
    now: () => new Date(),
    prefix: DEFAULT_PREFIX,
    peer: { db: handle.db, redis, now: () => new Date(), transport: queues.peerTransport, tasks: NO_PEER_TASKS, changed: queues.peerChanged },
    store: new MinioStore(minio),
    ...(launcher ? { launcher } : {}),
  },
  new MinioStore({ ...minio, bucket }),
);
console.log(JSON.stringify({ event: 'account_redelete', ...out }));
await queues.close();
await redis.quit();
await handle.close();
process.exit(out.left.length > 0 ? 1 : 0);
