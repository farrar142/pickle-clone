/** 복원 뒤 다시 지우기(docs/operations.md). api·worker 를 띄우기 전에 한 번 돌린다. 장부가 0건인 것이 맞으면 `--allow-empty`. */
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { createRedis, NO_PEER_TASKS } from '@pickle/events';
import { HttpLauncher } from '@pickle/computer';
import { createQueues, DEFAULT_PREFIX } from '@pickle/queues';
import { MinioStore, minioConfigFromEnv } from '@pickle/storage';
import { loadWorkerConfig } from '@pickle/core/base/config.js';
import { redelete, redeleteExitCode } from './account/deletion.js';
import { deletionSettings, openLedger } from './account/settings.js';

const config = loadWorkerConfig();
const { missing } = deletionSettings(process.env, config.launcherUrl);
if (missing.length > 0) throw new Error(`환경 변수가 없다: ${missing.join(', ')}`);
const ledger = openLedger()!;
await ledger.assertObjectLock();
const handle = createDb(databaseUrlFromEnv());
const redis = createRedis(config.redisUrl);
const queues = createQueues(redis);
const out = await redelete(
  {
    db: handle.db,
    redis,
    now: () => new Date(),
    prefix: DEFAULT_PREFIX,
    peer: { db: handle.db, redis, now: () => new Date(), transport: queues.peerTransport, tasks: NO_PEER_TASKS, changed: queues.peerChanged },
    ledger,
    store: new MinioStore(minioConfigFromEnv()!),
    launcher: new HttpLauncher({ baseUrl: config.launcherUrl!, timeoutMs: 120_000 }),
  },
  ledger,
);
console.log(JSON.stringify({ event: 'account_redelete', ...out }));
await queues.close();
await redis.quit();
await handle.close();
process.exit(redeleteExitCode(out, process.argv.includes('--allow-empty')));
