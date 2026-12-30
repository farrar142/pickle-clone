// `node dist/checkDeletionMain.js`: worker 컨테이너의 환경으로 계정 삭제를 확인한다. 하나라도 안 되면 종료 코드 1.
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { loadWorkerConfig } from '@pickle/core/base/config.js';
import { checkDeletion } from './account/checkDeletion.js';
import { deletionSettings, openLedger } from './account/settings.js';

// 1분 안에 끝난다.
setTimeout(() => {
  console.log('✗ 시간 안에 끝나지 않았다');
  process.exit(1);
}, 40_000).unref();

try {
  const { missing } = deletionSettings(process.env, loadWorkerConfig().launcherUrl);
  const db = createDb(databaseUrlFromEnv(), { max: 1 });
  const results = await checkDeletion({ db: db.db, ledger: openLedger(), missing, now: new Date() });
  for (const { name, ok } of results) console.log(`${ok ? '✓' : '✗'} ${name}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
} catch {
  console.log('✗ DB·저장소 설정을 읽지 못했다');
  process.exit(1);
}
