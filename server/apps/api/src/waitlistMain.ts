// 사용: docker compose run --rm api waitlist --count 10
import { parseArgs } from 'node:util';
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { SMS_SENDERS } from '@pickle/events';
import { loadConfig } from './config.js';
import { admitWaitlist } from './waitlist.js';

const { values } = parseArgs({ options: { count: { type: 'string', default: '1' } }, allowPositionals: true });
const count = Number(values.count);
const config = loadConfig(process.env);
if (!config.sms || !config.phonebookKey || !Number.isInteger(count) || count < 1 || count > 1000) {
  console.error('waitlist: 번호 인증을 켠 서버에서 --count 1~1000 으로 실행한다');
  process.exit(1);
}
const handle = createDb(databaseUrlFromEnv(), { max: 1 });
try {
  console.log(await admitWaitlist({ db: handle.db, send: SMS_SENDERS[config.sms.provider], secret: config.phonebookKey, publicBaseUrl: config.publicBaseUrl, count, now: new Date() }));
} finally {
  await handle.close();
}
