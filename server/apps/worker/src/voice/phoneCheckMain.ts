// `deploy/check-phone.sh` 의 voice 컨테이너 쪽. 종료 코드: 0 모두 통과, 1 실패.
import { SipClient } from 'livekit-server-sdk';
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { phoneMinutes } from '@pickle/events';
import { loadCallSettings } from '@pickle/protocol';
import { checkPhone } from './phoneCheck.js';

const settings = loadCallSettings(process.env);
const handle = createDb(databaseUrlFromEnv(), { max: 1 });
const { livekit } = settings;
if (!livekit) {
  console.log('✗ 떠 있는 voice 의 통화가 꺼져 있다');
  process.exit(1);
}
const { ok, lines } = await checkPhone({
  settings,
  sip: new SipClient(livekit.url, livekit.apiKey, livekit.apiSecret),
  minutesLeft: async () => (await phoneMinutes(handle.db, settings.phonePlan, new Date())).left,
});
console.log(lines.join('\n'));
// 시간 제한에 걸린 요청이 남아 있어도 끝낸다.
process.exit(ok ? 0 : 1);
