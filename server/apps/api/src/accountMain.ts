import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { createRedis } from '@pickle/events';
import { loadCallSettings } from '@pickle/protocol';
import { LiveKitRooms } from '@pickle/voice';
import { loadMailConfig } from './mail/config.js';
import { SmtpMailSender } from './mail/sender.js';
import { runAccount } from './password/account.js';

const url = process.env.REDIS_URL;
if (!url) {
  console.error('account: REDIS_URL 이 없다');
  process.exit(1);
}
const handle = createDb(databaseUrlFromEnv(), { max: 1 });
const redis = createRedis(url);
// 통화나 메일을 설정하지 않았거나 설정이 틀려도 계정 명령은 돈다.
const optional = <T>(make: () => T | undefined): T | undefined => {
  try {
    return make();
  } catch {
    return undefined;
  }
};
const rooms = optional(() => {
  const { livekit } = loadCallSettings(process.env);
  return livekit ? new LiveKitRooms(livekit) : undefined;
});
const mail = optional(() => new SmtpMailSender(loadMailConfig(process.env)));
let code: number;
try {
  code = await runAccount(process.argv.slice(2), { db: handle.db, redis, now: Date.now, print: (line) => console.log(line), rooms, mail, phonebookKey: process.env.PHONEBOOK_KEY?.trim() || null });
} finally {
  await redis.quit();
  await handle.close();
}
process.exit(code);
