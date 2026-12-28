// 차단 목록을 쓰고 푸는 운영 스크립트(명세 14 §14). 번호는 남기지 않고 해시만 저장한다.
// 사용: phone-block block|unblock <번호> (entrypoint.sh)
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { blockPhoneNumber, phoneNumberHash, unblockPhoneNumber } from '@pickle/events';
import { normalizePhoneNumber } from '@pickle/protocol';

const [action, ...rest] = process.argv.slice(2);
const number = normalizePhoneNumber(rest.join(' '));
const key = process.env.PHONE_NUMBER_HASH_KEY?.trim();
if ((action !== 'block' && action !== 'unblock') || !number || !key) {
  console.error('사용: phone-block block|unblock <번호> (PHONE_NUMBER_HASH_KEY 필요)');
  process.exit(1);
}
const handle = createDb(databaseUrlFromEnv(), { max: 1 });
try {
  const hash = phoneNumberHash(number, key);
  if (action === 'block') {
    await blockPhoneNumber(handle.db, hash, null, new Date());
    console.log('차단했어요');
  } else {
    console.log((await unblockPhoneNumber(handle.db, hash)) ? '풀었어요' : '차단 목록에 없어요');
  }
} finally {
  await handle.close();
}
