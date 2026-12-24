import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { createRedis } from '@pickle/events';
import { runAccount } from './password/account.js';

const url = process.env.REDIS_URL;
if (!url) {
  console.error('account: REDIS_URL 이 없다');
  process.exit(1);
}
const handle = createDb(databaseUrlFromEnv(), { max: 1 });
const redis = createRedis(url);
let code: number;
try {
  code = await runAccount(process.argv.slice(2), { db: handle.db, redis, now: Date.now, print: (line) => console.log(line) });
} finally {
  await redis.quit();
  await handle.close();
}
process.exit(code);
