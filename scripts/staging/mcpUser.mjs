// 채팅 기기 승인: 말한 주소 → 채팅의 승인 주소·코드 → 「했어」 → 도구 나열 → 카드 없이 읽기 → 쓰기는 카드 → 말로 끊기(명세 23, 항목 24).
// 키: 키 칸이 열린 카드 → 채팅에 적은 키는 안 씀 → 카드 입력 → 도구 호출, 저장한 비밀 정보로 연결 → 삭제 → 「다시 연결」.
// 로그인 OAuth: 말한 주소 → 로그인·인증번호 카드 → 허락 카드 → 연결·읽기·도구 나열, 「취소」면 연결 없음(명세 23 §6).
// 가짜 MCP 서버(dev-mcp) 앞에서만 돈다.
import { DEV_MCP_LOGIN, DEV_MCP_TOKEN, DEV_MCP_TOOLS } from '../../server/apps/api/dist/dev/devMcp.js';

/** 이 항목이 초대 코드로 가입하는 사용자 이름. 둘째는 남의 목록을 본다. */
export const users = ['mcp-user', 'mcp-user-other'];

/** 서버가 부르는 가짜 MCP 주소. 가짜 MCP 가 제 출처로 알리는 것(`DEV_MCP_URL`)과 같아야 api 의 출처 검사를 지난다. */
const ADDRESS = 'https://dev-mcp.test/mcp';
/** 키만 받는 가짜 서버. */
const KEY_ADDRESS = new URL('/key/mcp', ADDRESS).href;
/** 로그인 화면을 지나야 하는 가짜 서버. */
const LOGIN_ADDRESS = new URL('/login/mcp', ADDRESS).href;
const REPLY = '서버에서 확인했어요';
/** 카드 제목에 실리는 도구의 제목. */
const titleOf = (name) => DEV_MCP_TOOLS.find((t) => t.name === name).title;

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

const said = (f) => (f.type === 'message.created' && f.payload.message.role === 'pickle' ? (f.payload.message.body.text ?? '') : '');
const replied = (f) => said(f).includes(REPLY);
/** `from` 뒤에 피클이 `part` 를 담아 한 말. */
const spoken = (c, from, part, what = part) => c.next(from, (f) => said(f).includes(part) && said(f), what);

const servers = async (c) => (await c.call('GET', '/v1/mcp/servers')).servers;
const mine = async (c) => (await servers(c)).filter((s) => s.user);

/** 읽기를 시키고 허락 카드 없이 답이 오는지, 아니면 허락 카드가 뜨는지 본다. */
async function read(c) {
  const from = c.say('더한 서버에서 회의록 찾아 줘');
  const got = await c.next(
    from,
    (f) =>
      (f.type === 'card.created' && f.payload.bundleRef.startsWith('permission-card@') && { card: f.payload }) ||
      (replied(f) && { card: null }),
    '더한 서버의 읽기',
  );
  return { card: got.card, from };
}

async function keyCheck(c) {
  const asked = c.say(`${KEY_ADDRESS} 연결해 줘`);
  await spoken(c, asked, '키가 필요해요', '키를 카드에 넣어 달라는 말');
  const card = await c.created(asked, 'mcp-add-card', (s) => s.key === true, '키 칸이 열린 카드');
  await spoken(c, c.say('키는 sk-staging-typed 야'), '채팅에 적은 키는 쓰지 않아요', '채팅에 적은 키');
  check(!(await mine(c)).some((s) => s.status === 'connected'), '채팅에 적은 키로 연결됐다');

  const typing = c.frames.length;
  const typed = await c.call('POST', '/v1/mcp/user-servers', { actionId: card.state.actionId, token: DEV_MCP_TOKEN });
  check(typed.kind === 'connected', `카드에 넣은 키: ${typed.kind}`);
  await spoken(c, typing, '에 연결했어요', '키로 연결한 뒤의 도구 나열');
  check((await read(c)).card === null, '읽기에 카드가 떴다');
  for (const s of await mine(c)) await c.call('DELETE', `/v1/mcp/${s.id}`);

  const itemId = await c.vault.saveSecret('가짜 MCP 키', DEV_MCP_TOKEN, [new URL(KEY_ADDRESS).hostname]);
  const saved = c.say(`비밀 값에 넣어 둔 키로 ${KEY_ADDRESS} 연결해 줘`);
  const picked = await c.created(saved, 'mcp-add-card', (s) => s.secretId === itemId, '저장한 것을 고른 카드');
  const checking = c.frames.length;
  const pressed = await c.call('POST', '/v1/mcp/user-servers', { actionId: picked.state.actionId, secretId: itemId });
  check(pressed.kind === 'pending', `저장한 비밀 정보로 연결: ${pressed.kind}`);
  await spoken(c, checking, '에 연결했어요', '저장한 비밀 정보로 연결');
  await c.call('DELETE', `/v1/vault/items/${itemId}`);
  const [server] = await mine(c);
  check(server?.status === 'reconnect', `비밀 정보를 지웠는데 「다시 연결」이 아니다: ${server?.status}`);
  await c.call('DELETE', `/v1/mcp/${server.id}`);
}

/** 로그인 OAuth 한 번. 허락 카드까지 가서 [approve] 면 「허락」, 아니면 「취소」를 누른다. */
async function loginConnect(c, approve) {
  // 서버 브라우저 로그인은 그렇게 할 수 있다고 알린 앱의 말에서만 시작한다.
  const from = c.say(`${LOGIN_ADDRESS} 연결해 줘`, undefined, { browser: 'server' });
  const vaultCard = (form) => (f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('vault-card@') && f.payload.state.form === form && f.payload;
  // 앞선 판에서 저장한 로그인이 있으면 로그인 카드 없이 인증번호 카드가 먼저 온다.
  const first = await c.next(from, (f) => vaultCard('login')(f) || vaultCard('code')(f), '로그인 카드나 인증번호 카드');
  if (first.state.form === 'login') await c.vault.saveLogin(first.state.requestId, { site: first.state.site, username: DEV_MCP_LOGIN.username, password: DEV_MCP_LOGIN.password });
  const code = first.state.form === 'code' ? first : await c.next(from, vaultCard('code'), '인증번호 카드');
  await c.vault.handOver(code.state.requestId, code.state.site, DEV_MCP_LOGIN.otp);
  const { state } = await c.created(from, 'permission-card', (s) => Boolean(s.consent), '허락 카드');
  const { account, resource, scopes } = state.consent;
  check(account === DEV_MCP_LOGIN.username && resource === LOGIN_ADDRESS && scopes.map((s) => s.name).join() === 'notes.read,notes.write', `허락 카드의 칸: ${JSON.stringify(state.consent)}`);
  check(!(await mine(c)).some((s) => s.status === 'connected'), '허락하기 전에 연결됐다');
  const pressed = c.frames.length;
  c.answer(state.requestId, state.options[approve ? 0 : 1].id);
  return pressed;
}

async function loginOauth(c) {
  const allowed = await loginConnect(c, true);
  const listed = await spoken(c, allowed, '에 연결했어요', '허락한 뒤의 읽기와 도구 나열');
  check(listed.includes('`search_notes`') && listed.includes('`add_note`'), `도구 이름이 없다: ${listed}`);
  for (const s of await mine(c)) await c.call('DELETE', `/v1/mcp/${s.id}`);

  const declined = await loginConnect(c, false);
  await spoken(c, declined, '휴대폰에서 로그인', '「취소」 뒤의 안내');
  check(!(await mine(c)).some((s) => s.status === 'connected'), '「취소」했는데 연결됐다');
  for (const s of await mine(c)) await c.call('DELETE', `/v1/mcp/${s.id}`);

  await c.call('GET', '/v1/messages?limit=100');
  check(!c.received.join('\n').includes(DEV_MCP_LOGIN.password), '비밀번호가 api 의 답에 섞였다');
}

/** 받는 것: `{ client, signal }`. */
export async function mcpUserCheck({ client, signal }) {
  const c = await client('mcp-user');
  if (!(await c.call('GET', '/v1/features')).mcpUserServers) return { skip: 'MCP 직접 추가가 꺼져 있다' };
  await c.vault.open();
  for (const s of await mine(c)) await c.call('DELETE', `/v1/mcp/${s.id}`);

  const from = c.say(`${ADDRESS} 연결해 줘`);
  const guide = await spoken(c, from, '확인 코드:', '채팅의 승인 주소와 확인 코드');
  const url = guide.split('\n').find((line) => /^https?:\/\//.test(line));
  check(url, `승인 주소가 없다: ${guide}`);
  check(!c.frames.slice(from).some((f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('mcp-add-card@')), '말한 주소에 카드가 떴다');
  await spoken(c, c.say('했어'), '아직이에요', '승인 전의 「했어」');

  const approving = c.frames.length;
  // 가짜 서버는 승인 화면을 열면 승인한다.
  const approved = await fetch(url, { signal });
  check(approved.ok, `가짜 MCP 승인: ${approved.status}`);
  c.say('했어');
  const listed = await spoken(c, approving, '에 연결했어요', '연결과 도구 나열');
  check(listed.includes('`search_notes`') && listed.includes('`add_note`'), `도구 이름이 없다: ${listed}`);

  const [server] = await mine(c);
  check(server?.status === 'connected', '연결이 되지 않았다');
  check(server.readTools.length > 0 && server.readTools.every((t) => t.allowed), '읽기 도구를 바로 쓸 수 있는 상태가 아니다');
  const other = await client('mcp-user-other');
  check((await mine(other)).length === 0, '남의 목록에 보인다');
  check((await read(c)).card === null, '읽기에 카드가 떴다');

  const writing = c.say('더한 서버에서 회의록 적어 줘');
  const write = await c.created(writing, 'permission-card', (s) => s.title.includes(titleOf('add_note')), 'MCP 쓰기 카드');
  const seen = c.frames.length;
  c.answer(write.state.requestId, write.state.options[0].id);
  // 허락 카드는 `answered` 가 끝이다. 끝나는 것은 작업 카드다.
  await c.next(seen, (f) => f.type === 'card.patch' && f.payload.ops.some((o) => o.path === '/status' && o.value === 'succeeded'), 'MCP 쓰기 작업의 끝');
  // 답은 일이 끝나야 온다. 받고 넘어가야 다음 읽기의 답과 섞이지 않는다.
  await c.next(writing, replied, '쓰기를 시킨 말의 답');

  await c.call('PUT', `/v1/mcp/user-servers/${server.id}/allowed`, { tools: [] });
  const asked = await read(c);
  check(asked.card?.state.title.includes(titleOf('search_notes')), '「읽기는 묻지 않기」를 끈 읽기에 카드가 없다');
  c.answer(asked.card.state.requestId, asked.card.state.options[0].id);
  await c.next(asked.from, replied, '허락한 읽기의 답');

  await spoken(c, c.say('연결을 끊고 저장한 설정도 지워 줘'), '지웠어요', '말로 끊기');
  check((await mine(c)).length === 0, '끊기지 않았다');

  await keyCheck(c);
  await byName(c);
  await loginOauth(c);
}

/** 이름(명세 23 §3): 「연결 추가」의 말 → 되묻기, 레지스트리에 있는 이름 → 호스트가 보이는 카드, 없는 이름 → 사이트 주소를 묻는다. */
async function byName(c) {
  await spoken(c, c.say('내가 쓰는 서비스를 연결하고 싶어.'), '어떤 앱이나 서비스', '무엇을 연결할지 되묻기');
  const card = await c.created(c.say('devmcp 연결해 줘'), 'mcp-add-card', (s) => s.host === 'dev-mcp.test', '이름으로 찾은 연결 카드');
  check(card.state.source === 'registry', `카드의 출처: ${card.state.source}`);
  check((await mine(c)).length === 0, '누르기 전에 접속했다');
  const answer = await spoken(c, c.say('nowhere 연결해 줘'), '사이트 주소를 알려 주세요', '모르는 이름');
  check(!answer.includes('MCP'), `MCP 주소를 물었다: ${answer}`);
}
