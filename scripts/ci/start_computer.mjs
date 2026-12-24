// start_smoke.sh — 작업 컴퓨터. `report` 는 일 하나가 결과 문서까지 가는지, `off` 는 COMPUTER_ENABLED=0 인 서버가 못 한다고 답하는지 본다.
// api 컨테이너 안에서 돈다.
//   node scripts/ci/start_computer.mjs report|off <api 주소> <로그인 응답 JSON>
import { createClient } from '../staging/client.mjs';

const [mode, api, session] = process.argv.slice(2);
const login = JSON.parse(session);
// 전체 한도. 그 안에서는 사건을 기다린다.
const signal = AbortSignal.timeout(240_000);
const c = await createClient({ api, sub: 'ci', session: login, signal });
const check = (ok, why) => {
  if (!ok) throw new Error(why);
};

const from = c.say('가게 정보 조사해 줘');
if (mode === 'off') {
  // 컴퓨터가 켜져 있으면 작업 카드가 먼저 온다. 작업 카드의 말풍선은 글이 없다.
  const first = await c.next(
    from,
    (f) => (f.type === 'card.created' && f.payload.bundleRef.startsWith('task-card@')) || (f.type === 'message.created' && f.payload.message.role === 'pickle' && f.payload.message.body.text) ? f : null,
    '조사 부탁의 답',
  );
  const said = first.payload.message?.body.text ?? '';
  check(said.includes('할 수 없어요'), `컴퓨터를 끈 서버의 답: ${said || '작업 카드'}`);
  console.log('컴퓨터 끔: 못 한다고 답함');
} else {
  const task = await c.created(from, 'task-card', () => true, '조사 작업');
  const state = await c.finished(task.cardId);
  check(state.status === 'succeeded', `작업 ${state.status}`);
  const report = (await c.call('GET', '/v1/artifacts')).items.find((a) => a.name === 'shop-report.md');
  check(report, '결과 문서가 없다');
  const res = await fetch(`${api}/v1/artifacts/${report.id}/download`, { signal, headers: { authorization: `Bearer ${login.accessToken}` } });
  const body = await res.text();
  check(res.ok && body.startsWith('# 쿠키 가게') && body.includes('머그컵'), `결과 문서: ${res.status} ${body.slice(0, 100)}`);
  console.log('컴퓨터: 결과 문서까지');
}
c.close();
process.exit(0);
