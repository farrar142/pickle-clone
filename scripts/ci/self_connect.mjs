// self_smoke.sh SELF_CONNECT=1 — 셀프 서버의 메일·일정 연결(가짜 Google·네이버)과 예약·브리핑. api 컨테이너 안에서 돈다.
//   node scripts/ci/self_connect.mjs <api 주소> <접속 코드>
import { createClient } from '../staging/client.mjs';
import { connections } from '../staging/connect.mjs';
import { briefings } from '../staging/proactive.mjs';

const [api, code] = process.argv.slice(2);
// 전체 한도. 그 안에서는 사건을 기다린다.
const signal = AbortSignal.timeout(240_000);
const c = await createClient({ api, sub: 'self', selfCode: code, signal });
const account = 'self-connect@example.com';
await connections({ client: c, api, signal, account });
console.log('연결: 가짜 Google·네이버');
await briefings(c, { api, signal, run: 'self', account });
console.log('예약: 브리핑·멈춤·삭제·접근 끔');
// 둘러보기 「제안」은 처음 열 때 부탁이 들어가고 worker 의 30초 정리가 만든다. 알리는 사건이 없어 다시 읽는다.
let cards = [];
while (!cards.some((x) => x.group === 'suggestion')) {
  ({ cards } = await c.call('GET', '/v1/explore'));
  await new Promise((resolve) => setTimeout(resolve, 2_000));
}
console.log(`둘러보기: 카드 ${cards.length}장`);
c.close();
process.exit(0);
