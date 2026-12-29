/** 개발·스테이징용 가짜 Google 실행: `node dist/devGoogleMain.js`. */
import { startDevGoogle } from './dev/devGoogle/index.js';

if (process.env.DEV_GOOGLE_ALLOW !== '1') {
  console.error('개발용 가짜 Google 은 DEV_GOOGLE_ALLOW=1 이 있어야 뜬다(운영에 올리지 않는다)');
  process.exit(1);
}

const google = await startDevGoogle({ host: process.env.DEV_GOOGLE_HOST || '127.0.0.1', port: Number(process.env.DEV_GOOGLE_PORT || 8094) });
console.log(`[dev-google] ${google.url} 에서 뜸(개발·스테이징용)`);
process.on('SIGTERM', () => process.exit(0));
