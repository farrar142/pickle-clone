// 스테이징 확인용 가짜 PC: `PICKLE_SERVER_URL=https://… pnpm --filter @pickle/pc-protocol fake-pc`
// 창에 뜬 코드를 앱의 「PC 추가」에 넣으면 켜짐으로 보인다. 끄면 꺼짐, 앱에서 끊으면 끝난다. 열쇠는 저장하지 않는다.
import { setTimeout as sleep } from 'node:timers/promises';
import { FakePc } from './testing.js';

const baseUrl = process.env.PICKLE_SERVER_URL?.replace(/\/+$/, '');
if (!baseUrl) throw new Error('PICKLE_SERVER_URL 이 없다');

const pc = new FakePc();
const pairing = await pc.startPairing(baseUrl);
console.log(`등록 코드: ${pairing.code.replace(/(.{4})(?!$)/g, '$1-')}`);
let registration = await pairing.poll();
while (!registration && Date.now() < pairing.expiresAt) {
  await sleep(2000);
  registration = await pairing.poll();
}
if (!registration) throw new Error('코드의 시간이 지났다. 다시 실행한다');
pc.register(registration);
console.log(`등록됨: ${registration.name}(${registration.displayName})`);

for (;;) {
  try {
    const link = await pc.connect();
    console.log('켜짐');
    const { code, revoked } = await link.closed;
    console.log(`끊김 ${code}`);
    if (revoked) break;
  } catch (e) {
    console.log((e as Error).message);
  }
  await sleep(2000);
}
console.log('앱에서 끊었다');
