// start_smoke.sh 의 앱 노릇. api 컨테이너 안에서 돈다. 의존성 없음(Node 22+).
//   node scripts/ci/start_smoke.mjs signup <api> <초대 코드>                 이메일 가입·온보딩. 마지막 줄에 로그인 응답(JSON)
//   node scripts/ci/start_smoke.mjs chat <api> <로그인 응답> [답에 있어야 하는 말]
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [mode, base, arg, expect] = process.argv.slice(2);
const fail = (why) => {
  console.error(`실패: ${why}`);
  process.exit(1);
};
// 전체 한도. 그 안에서는 사건을 기다린다.
setTimeout(() => fail('시간 초과'), 90_000).unref();

let token = '';
async function call(path, body, url = base) {
  const res = await fetch(url + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'content-type': 'application/json' }), ...(token && url === base && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) fail(`${path} ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function signup() {
  const device = { id: randomUUID(), model: 'smoke', appVersion: 'smoke' };
  const email = `ci-${randomUUID()}@pickle.test`;
  const { inviteToken } = await call('/v1/invites/check', { code: arg });
  const { flowId } = await call('/v1/auth/password/signup/start', { email, device, inviteToken });
  // 메일은 답한 뒤에 나간다. 메일함에 올 때까지 기다린다.
  const box = 'http://mailpit:8025';
  let mail;
  while (!(mail = (await call('/api/v1/messages', null, box)).messages?.[0])) await new Promise((r) => setTimeout(r, 200));
  const text = (await call(`/api/v1/message/${mail.ID}`, null, box)).Text;
  const code = /\b(\d{4}) ?(\d{4})\b/.exec(text)?.slice(1).join('');
  if (!code) fail('메일에 확인 코드가 없다');
  console.error('가입: 확인 코드 메일 받음');
  const { signupToken } = await call('/v1/auth/password/signup/verify', { flowId, code, device });
  const session = await call('/v1/auth/password/signup/complete', { signupToken, password: `ci-${randomUUID()}`, device });
  token = session.accessToken;

  // 서버의 TERMS_VERSION(routes/onboarding.ts)을 그대로 읽는다.
  const termsVersion = readFileSync(new URL('../../server/apps/api/src/routes/onboarding.ts', import.meta.url), 'utf8').match(/TERMS_VERSION = '([^']+)'/)[1];
  await call('/v1/onboarding/terms', { termsVersion });
  await call('/v1/onboarding/profile', { name: '연습', birthDate: '2000-01-01' });
  await call('/v1/onboarding/pickle-name', { name: '피클' });
  console.error('가입: 끝');
  console.log(JSON.stringify(session));
}

function chat() {
  token = JSON.parse(arg).accessToken;
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/v1/ws?after=0`, { headers: { authorization: `Bearer ${token}` } });
  const clientId = randomUUID();
  let sent = false;
  let mine = null;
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
    if (type !== 'message.created') return;
    const { message } = payload;
    if (message.role === 'user' && message.body.text === '안녕') mine ??= message.id;
    else if (mine && message.role === 'pickle') {
      console.log(`채팅: ${message.body.text ?? message.kind}`);
      // 모델이 안 붙으면 피클이 「답할 수 없어요」로 답한다. 답이 왔다는 것만으로는 모자란다.
      if (String(message.body.text).includes('답할 수 없어요')) fail('모델이 답하지 못했다');
      if (expect && !String(message.body.text).includes(expect)) fail(`답에 「${expect}」가 없다`);
      process.exit(0);
    }
  };
}

if (mode === 'signup') await signup();
else chat();
