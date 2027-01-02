// start_smoke.sh — 가짜 Google 연결 → 아침 브리핑 → 약속 메일의 먼저 말하기(start_google.yaml). 브리핑 시각은 `/__dev/schedules/{id}/due` 로 당기고
// worker 의 다음 정리를 기다린다. api 컨테이너 안에서 돈다.
//   node scripts/ci/start_briefing.mjs <api 주소> <로그인 응답 JSON>
import { createClient } from '../staging/client.mjs';
import { freshBriefing, disconnect } from '../staging/connect.mjs';
import { speakFirst } from '../staging/proactiveMail.mjs';

const [api, session] = process.argv.slice(2);
// 전체 한도. 그 안에서는 사건을 기다린다.
const signal = AbortSignal.timeout(180_000);
const c = await createClient({ api, sub: 'ci', session: JSON.parse(session), signal });
const check = (ok, why) => {
  if (!ok) throw new Error(why);
};
const schedules = async () => (await c.call('GET', '/v1/schedules')).schedules;

await c.vault.open();
for (const s of await schedules()) await c.call('DELETE', `/v1/schedules/${s.id}`);
const origin = await freshBriefing(c, { api, signal, account: 'ci@example.com' });
console.log('가짜 Google: 연결하고 브리핑 켜짐');
const { id } = (await schedules()).find((s) => s.kind === 'briefing');
const from = c.frames.length;
await c.call('POST', `/__dev/schedules/${id}/due`);
const { state } = await c.next(from, (f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('briefing-card@') && f.payload, '아침 브리핑');
// 「오늘 일정」은 돌리는 시각에 따라 비어 있다. 일정을 못 읽었으면 note 가 남는다.
const summary = state.sections.find((s) => s.title === '메일 요약');
check(summary?.lines.some((l) => l.includes('회의')) && state.note === null, `브리핑: ${state.note} / ${state.sections.map((s) => s.title)}`);
console.log('아침 브리핑: 메일 요약');
// 여기서는 첫 읽기가 첫 확인보다 빨라 메일 훑기가 이미 끝나 있다. 읽기가 늦은 서버의 순서로 되돌려 놓고 본다.
await c.call('POST', '/__dev/proactive/greet');
await speakFirst(c, { api, origin, signal, account: 'ci@example.com' });
console.log('아침 브리핑: 08:54, 날씨 줄, 제안');
console.log('먼저 말하기: 약속 메일의 제안·알림, 밤에 온 것은 모아서');
console.log('먼저 말하기: 다시 꺼내기, 답장이 없다는 말 한 번');
console.log('먼저 말하기: 연결 직후의 일정 말·마감 알림·제안');
await disconnect(c);
await c.vault.off();
c.close();
process.exit(0);
