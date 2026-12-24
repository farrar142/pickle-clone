// self_smoke.sh 의 앱 노릇 — 접속 코드 로그인 → 온보딩 → 채팅 한 번. 의존성 없음(Node 22+).
//   node scripts/ci/self_smoke.mjs <주소> <접속 코드> [답에 있어야 하는 말] [작업 컴퓨터에 시킬 말]
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [base, code, expect, task] = process.argv.slice(2);
const fail = (why) => {
  console.error(`실패: ${why}`);
  process.exit(1);
};
// 전체 한도. 그 안에서는 사건을 기다린다.
setTimeout(() => fail('시간 초과'), task ? 240_000 : 90_000).unref();

let token = '';
async function call(path, body) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) fail(`${path} ${res.status} ${JSON.stringify(json)}`);
  return json;
}

const login = await call('/v1/auth/self', { code, device: { id: randomUUID(), model: 'smoke', appVersion: 'smoke' } });
token = login.accessToken;
console.log('로그인');

const step = (await call('/v1/me')).onboardingStep;
// 서버의 TERMS_VERSION(routes/onboarding.ts)을 그대로 읽는다.
const TERMS_VERSION = readFileSync(new URL('../../server/apps/api/src/routes/onboarding.ts', import.meta.url), 'utf8').match(/TERMS_VERSION = '([^']+)'/)[1];
if (step === 'terms') await call('/v1/onboarding/terms', { termsVersion: TERMS_VERSION });
if (['terms', 'profile'].includes(step)) await call('/v1/onboarding/profile', { name: '연습', birthDate: '2000-01-01' });
if (['terms', 'profile', 'pickle_name'].includes(step)) await call('/v1/onboarding/pickle-name', { name: '피클' });

const ws = new WebSocket(`${base.replace(/^https/, 'wss')}/v1/ws?after=0`, { headers: { authorization: `Bearer ${token}` } });
const clientId = randomUUID();
let sent = false;
let mine = null;
let asked = false;
const send = () => {
  if (sent) return;
  sent = true;
  ws.send(JSON.stringify({ type: 'message.send', payload: { clientId, text: '안녕' } }));
};
ws.onerror = () => fail('WebSocket 오류');
ws.onclose = (e) => fail(`WebSocket 닫힘 ${e.code} ${e.reason}`);
ws.onmessage = async ({ data }) => {
  const { type, payload } = JSON.parse(data);
  if (type === 'error') fail(`error ${payload.code}`);
  // 세팅이 끝난 뒤에 말을 건다(이미 끝난 서버면 바로).
  if (type === 'pickle.ready') send();
  if (type === 'hello' && (await call('/v1/me')).pickle?.readyAt) send();
  if (type === 'message.ack' && payload.clientId === clientId) mine = payload.messageId;
  // 문서를 다 쓴 일만 「<파일>에 남겼어요」로 끝난다(docs/dev-llm.md).
  if (asked && /shop-report\.md 에 남겼어요/.test(data)) {
    console.log('작업 컴퓨터: 결과 문서');
    process.exit(0);
  }
  if (type !== 'message.created') return;
  const { message } = payload;
  if (message.role === 'user' && message.body.text === '안녕') mine ??= message.id;
  else if (mine && message.role === 'pickle') {
    console.log(`채팅: ${message.body.text ?? message.kind}`);
    if (expect && !String(message.body.text).includes(expect)) fail(`답에 「${expect}」가 없다`);
    if (!task) process.exit(0);
    if (asked) return;
    asked = true;
    ws.send(JSON.stringify({ type: 'message.send', payload: { clientId: randomUUID(), text: task } }));
  }
};
