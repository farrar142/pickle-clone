/** 개발·스테이징용 가짜 IMAP 실행: `node dist/devImapMain.js`. 계정은 `devImap.ts` 의 `DEV_IMAP_ACCOUNT`. */
import { startDevImap } from './dev/devImap.js';

if (process.env.DEV_IMAP_ALLOW !== '1') {
  console.error('개발용 가짜 IMAP 은 DEV_IMAP_ALLOW=1 이 있어야 뜬다(운영에 올리지 않는다)');
  process.exit(1);
}

const imap = await startDevImap({
  host: process.env.DEV_IMAP_HOST || '127.0.0.1',
  port: Number(process.env.DEV_IMAP_PORT || 8143),
  httpPort: Number(process.env.DEV_IMAP_HTTP_PORT || 8144),
  smtpPort: Number(process.env.DEV_SMTP_PORT || 8145),
});
console.log(`[dev-imap] ${imap.port} 에서 뜸, SMTP ${imap.smtpPort}(개발·스테이징용)`);
process.on('SIGTERM', () => process.exit(0));
