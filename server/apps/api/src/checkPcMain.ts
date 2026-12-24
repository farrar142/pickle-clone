// `node dist/checkPcMain.js`: api 컨테이너의 환경으로 내 PC 배포를 확인한다. 하나라도 안 되면 종료 코드 1.
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { createRedis } from '@pickle/events';
import { checkPc } from './checkPc.js';

// 1분 안에 끝난다.
setTimeout(() => {
  console.log('✗ 시간 안에 끝나지 않았다');
  process.exit(1);
}, 40_000).unref();

try {
  const { env } = process;
  // 셀프 서버의 `PUBLIC_BASE_URL` 은 자리값이라 TLS 프록시를 직접 부른다.
  const baseUrl = env.SELF_LOGIN === '1' ? 'https://proxy:8443' : (env.PUBLIC_BASE_URL ?? '');
  const db = createDb(databaseUrlFromEnv(), { max: 2 });
  const redis = createRedis(env.REDIS_URL ?? '');
  redis.on('error', () => {});
  const results = await checkPc({ env, db: db.db, redis, baseUrl });
  for (const { name, ok } of results) console.log(`${ok ? '✓' : '✗'} ${name}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
} catch {
  console.log('✗ DB·Redis 설정을 읽지 못했다');
  process.exit(1);
}
