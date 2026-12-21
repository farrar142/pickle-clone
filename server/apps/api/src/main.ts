import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { createRedis } from '@pickle/events';
import { createQueues } from '@pickle/queues';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';

// 컨테이너 안에서는 0.0.0.0:8080. 바깥에는 compose 가 127.0.0.1 로만 연다.
const host = process.env.API_HOST ?? '127.0.0.1';
const port = Number(process.env.API_PORT ?? 8080);

const config = loadConfig();
const handle = createDb(databaseUrlFromEnv());
const redis = createRedis(config.redisUrl);
const queues = createQueues(redis);
const app = buildApp({ db: handle.db, config, redis, setupQueue: queues.setupQueue, chatQueue: queues.chatQueue });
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
