// 스테이징 확인용 가짜 PC: `PICKLE_SERVER_URL=https://… pnpm --filter @pickle/pc-protocol fake-pc`
// 창에 뜬 코드를 앱의 「PC 추가」에 넣으면 켜짐으로 보인다. 창에 `끄기`·`켜기` 를 쳐서 바꾸고, 앱에서 끊으면 끝난다. 열쇠는 저장하지 않는다.
// 채팅의 「PC 에서 `sleep 30` 실행해」는 30초 걸리고 「PC 에서 `exit 3` 실행해」는 실패한다.
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { FakePc, reviewExecute } from './testing.js';

const baseUrl = process.env.PICKLE_SERVER_URL?.replace(/\/+$/, '');
if (!baseUrl) throw new Error('PICKLE_SERVER_URL 이 없다');

const pc = new FakePc({ execute: reviewExecute });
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

let on = true;
let turnOn = (): void => {};
createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() === '끄기') {
    on = false;
    void pc.disconnect();
  } else if (line.trim() === '켜기') {
    on = true;
    turnOn();
  }
});

for (;;) {
  if (!on) {
    console.log('꺼짐');
    await new Promise<void>((resolve) => (turnOn = resolve));
  }
  try {
    const link = await pc.connect();
    console.log('켜짐');
    const { code, revoked } = await link.closed;
    console.log(`끊김 ${code}`);
    if (revoked) break;
  } catch (e) {
    console.log((e as Error).message);
  }
  if (on) await sleep(2000);
}
console.log('앱에서 끊었다');
process.exit(0);
