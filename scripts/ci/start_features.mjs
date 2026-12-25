// start_smoke.sh — 자율 수준 정하기, PC 등록과 명령 하나(가짜 PC), 예약한 작업, 켜져 있는 앱의 알림, 자동화 하나. api 컨테이너 안에서 돈다.
// 예약은 `/__dev/schedules/{id}/due`(start_vault.yaml 의 DEV_CLOCK_ALLOW)로 당기고 worker 의 다음 정리를 기다린다.
//   node scripts/ci/start_features.mjs <api 주소> <로그인 응답 JSON>
import { pairCodeHash } from '../../server/packages/pc-protocol/dist/index.js';
import { FakePc, FakePhone } from '../../server/packages/pc-protocol/dist/testing.js';
import { createClient } from '../staging/client.mjs';

const [api, session] = process.argv.slice(2);
// 전체 한도. 그 안에서는 사건을 기다린다.
const c = await createClient({ api, sub: 'ci', session: JSON.parse(session), signal: AbortSignal.timeout(90_000) });
const check = (ok, why) => {
  if (!ok) throw new Error(why);
};
const said = (from, text) => c.next(from, (f) => f.type === 'message.created' && f.payload.message.body.text?.includes(text), text);

// 자율 수준: 말로 바꾸면 서버의 값이 바뀐다.
let from = c.say('매번 허락받아');
await c.next(from, (f) => f.type === 'message.created' && f.payload.message.role === 'pickle', '자율 수준의 답');
const { autonomy } = (await c.call('GET', '/v1/me')).pickle;
check(autonomy === 'ask_always', `자율 수준이 ${autonomy}`);
console.log('자율 수준: 바뀜');

// 내 PC: 등록 → 채팅 → 허락 → 실행 → 답.
const pc = new FakePc();
const phone = new FakePhone('확인');
const pairing = await pc.startPairing(api);
const found = await c.call('POST', '/v1/pcs/pair/lookup', { codeHash: pairCodeHash(pairing.code) });
await c.call('POST', '/v1/pcs/pair/confirm', phone.confirm(pairing.code, found, '확인', 'ask_when_needed'));
pc.register(await pairing.poll());
await pc.connect();
console.log('PC: 등록');
from = c.say('PC 에서 `echo hi` 실행해');
const task = await c.created(from, 'task-card', () => true, 'PC 작업');
const card = await c.own(from, task.cardId, (p) => p.bundleRef.startsWith('permission-card@') && p.state.pc?.tool === 'pc_run', 'PC 명령 카드');
const { requestId, pc: request } = card.state;
await c.call('POST', `/v1/pc/approvals/${requestId}`, { nonce: request.nonce, signature: phone.approve(request.pcId, request, request).signature });
check((await c.finished(task.cardId)).status === 'succeeded', 'PC 작업이 끝나지 않았다');
await said(from, '가짜 PC 에서 실행: echo hi');
console.log('PC: 명령 실행');
await pc.disconnect();
await c.call('DELETE', `/v1/pcs/${pairing.pcId}`);

// 예약: 하나는 작업(매일), 하나는 알림(내일). 둘을 함께 당겨 같은 정리에서 돌게 한다.
async function reserve(text) {
  const at = c.say(text);
  return c.next(at, (f) => f.type === 'message.created' && f.payload.message.body.text?.startsWith('예약했어요:') && f.payload.message.body.scheduleId, `「${text}」 예약`);
}
const job = await reserve('매일 아침 9시에 오늘 날씨 알려 줘');
const reminder = await reserve('약 챙기기 내일 알려 줘');
from = c.frames.length;
await Promise.all([job, reminder].map((id) => c.call('POST', `/__dev/schedules/${id}/due`)));
const run = await c.created(from, 'task-card', () => true, '예약한 작업');
const { status } = await c.finished(run.cardId);
check(status === 'succeeded', `예약한 작업 ${status}`);
console.log('예약한 작업: 끝남');
await c.next(from, (f) => f.type === 'push' && f.payload.data.type === 'schedule' && f.payload.data.scheduleId === reminder, '켜져 있는 앱의 알림');
console.log('알림: 받음');
for (const id of [job, reminder]) await c.call('DELETE', `/v1/schedules/${id}`).catch(() => {});

// 자동화: 채팅으로 만들고 당기면 그 자동화의 말풍선이 온다. 밤에는 폰 알림을 모으므로 말풍선만 본다.
from = c.say('2시간마다 물 마시라고 알려 줘');
const made = await c.next(from, (f) => f.type === 'message.created' && f.payload.message.body.automationCard === 'made' && f.payload.message.body, '자동화 만들기');
from = c.frames.length;
await c.call('POST', `/__dev/automations/${made.automationId}/due`);
await c.next(from, (f) => f.type === 'message.created' && f.payload.message.body.automationId === made.automationId, '자동화의 알림');
console.log('자동화: 알림');
await c.call('DELETE', `/v1/automations/${made.automationId}`);
c.close();
process.exit(0);
