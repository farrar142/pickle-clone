import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { createRedis, decideReview, pendingReviews } from '@pickle/events';

// 후기 링크 검토. 사용: node dist/reviewMain.js list | grant <id> | reject <id>
const [command, id] = process.argv.slice(2);
const url = process.env.REDIS_URL;
if (!url || !(command === 'list' || ((command === 'grant' || command === 'reject') && /^[0-9a-f-]{36}$/i.test(id ?? '')))) {
  console.error(url ? 'review: list | grant <id> | reject <id>' : 'review: REDIS_URL 이 없다');
  process.exit(1);
}
const handle = createDb(databaseUrlFromEnv(), { max: 1 });
const redis = createRedis(url);
let code = 0;
try {
  if (command === 'list') for (const r of await pendingReviews(handle.db)) console.log(`${r.id}\t${r.createdAt.toISOString()}\t${r.userId}\t${r.url}`);
  else if (!(await decideReview(handle.db, redis, id!, command === 'grant'))) {
    console.error('review: 검토 중인 것이 아니다');
    code = 1;
  }
} finally {
  await redis.quit();
  await handle.close();
}
process.exit(code);
