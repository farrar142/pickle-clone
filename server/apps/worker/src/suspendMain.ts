// 계정을 정지하고 푸는 운영 스크립트(docs/operations.md 「계정 정지」).
// 사용: suspend <사용자 id> [까닭] | unsuspend <사용자 id> (entrypoint.sh)
import { Redis } from 'ioredis';
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { releaseAccount, suspendAccount } from '@pickle/events';

const [action, userId, ...reason] = process.argv.slice(2);
if ((action !== 'suspend' && action !== 'unsuspend') || !userId || !process.env.REDIS_URL) {
  console.error('사용: suspend <사용자 id> [까닭] | unsuspend <사용자 id> (REDIS_URL 필요)');
  process.exit(1);
}
const handle = createDb(databaseUrlFromEnv(), { max: 1 });
const redis = new Redis(process.env.REDIS_URL);
try {
  const found = action === 'suspend' ? await suspendAccount(handle.db, redis, userId, reason.join(' ')) : await releaseAccount(handle.db, userId);
  console.log(found ? (action === 'suspend' ? '정지했어요' : '풀었어요') : '그 사용자가 없어요');
  if (!found) process.exitCode = 1;
} finally {
  redis.disconnect();
  await handle.close();
}
