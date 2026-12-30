// MCP: 연결·읽기·쓰기 카드·끊기(명세 18 §14, 항목 21). 가짜 MCP·OAuth 서버(dev-mcp) 앞에서만 돈다.
import { createHash, randomBytes } from 'node:crypto';
import { DEV_MCP_TOKEN, DEV_MCP_TOOLS } from '../../server/apps/api/dist/dev/devMcp.js';
import { argumentRows, cardHead } from '../../server/packages/core/dist/mcp/cardRows.js';

/** 이 항목이 초대 코드로 가입하는 사용자 이름. `client(이름)` 으로 쓴다. */
export const users = ['mcp'];

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

const servers = async (c) => (await c.call('GET', '/v1/mcp/servers')).servers;
const statusOf = async (c, id) => (await servers(c)).find((s) => s.id === id)?.status;

/** 리다이렉트 하나를 따라간 주소. */
async function redirected(url, signal, what) {
  const res = await fetch(url, { redirect: 'manual', signal }).catch((e) => {
    throw new Error(`${what}에 닿지 않는다: ${e.cause?.code ?? e.message}`);
  });
  const location = res.headers.get('location');
  check(location, `${what}: ${res.status}`);
  return new URL(location, url);
}

/** 앱이 하듯 승인 화면을 열고 돌아와 끝낸다. 가짜 서버의 주소를 낸다. */
async function authorize(c, { api, signal }, id) {
  const appVerifier = randomBytes(32).toString('base64url');
  const appChallenge = createHash('sha256').update(appVerifier).digest('base64url');
  const consent = new URL((await c.call('POST', `/v1/mcp/${id}/connect`, { appChallenge })).url);
  const callback = await redirected(consent, signal, '가짜 MCP 승인');
  // 돌아오는 주소는 공개 주소다. 받은 api 주소로 잇는다.
  const back = await redirected(`${api}${callback.pathname}${callback.search}`, signal, 'MCP 콜백');
  const ticket = back.searchParams.get('t');
  check(ticket, `MCP 콜백: ${back.searchParams.get('error')}`);
  await c.call('POST', '/v1/mcp/complete', { ticket, appVerifier });
  return consent.origin;
}

/** 읽기는 바로 하고, 쓰기는 허락 카드를 승인한 뒤에만 부른다. */
async function readAndWrite(c, state, serverName) {
  const count = async (tool) => (await state()).calls.filter((x) => x.tool === tool).length;
  const [read, written] = [await count('search_notes'), await count('add_note')];
  const from = c.say('노션에서 회의록 찾아서 오늘 한 일 적어 줘');
  // 카드의 글은 서버가 만드는 함수로 만든다. 따로 적으면 문구가 바뀔 때 시간 한도까지 멈춘다.
  const addNote = DEV_MCP_TOOLS.find((t) => t.name === 'add_note');
  const { title } = cardHead(serverName, addNote);
  const [row] = argumentRows(addNote, { title: '오늘 한 일' });
  const card = await c.created(from, 'permission-card', (s) => s.title === title, 'MCP 쓰기 카드');
  check((await count('search_notes')) > read, '읽기 도구를 부르지 않았다');
  check((await count('add_note')) === written, '허락 전에 썼다');
  check(card.state.rows.some((r) => r.label === row.label && r.value === row.value), '카드에 인자가 없다');
  const seen = c.frames.length;
  c.answer(card.state.requestId, card.state.options[0].id);
  await c.next(seen, (f) => f.type === 'card.patch' && f.payload.ops.some((o) => o.path === '/status' && o.value === 'succeeded'), 'MCP 쓰기 작업의 끝');
  check((await count('add_note')) === written + 1, '승인했는데 쓰지 않았다');
}

/** 받는 것: `{ client, api, signal, prefix, run }`. */
export async function mcpCheck({ client, api, signal }) {
  const c = await client('mcp');
  await c.vault.open();
  const listed = await servers(c);
  if (!listed.length) return { skip: 'MCP 서버 목록이 비었다' };
  for (const s of listed) if (s.status !== 'none') await c.call('DELETE', `/v1/mcp/${s.id}`);

  await c.call('POST', '/v1/mcp/devtoken/connect', { token: DEV_MCP_TOKEN });
  check((await statusOf(c, 'devtoken')) === 'connected', '토큰 연결이 되지 않았다');
  await c.call('DELETE', '/v1/mcp/devtoken');

  const origin = await authorize(c, { api, signal }, 'notion');
  check((await statusOf(c, 'notion')) === 'connected', '연결이 되지 않았다');
  const state = async () => (await fetch(`${origin}/__state`, { signal })).json();
  await readAndWrite(c, state, listed.find((s) => s.id === 'notion').name);
  const revoked = async () => (await state()).revoked;
  const before = await revoked();
  await c.call('DELETE', '/v1/mcp/notion');
  check((await statusOf(c, 'notion')) === 'none', '끊기지 않았다');
  // 철회는 worker 가 뒤에서 한다. 알리는 사건이 없어 가짜 서버에 다시 묻는다.
  while ((await revoked()) <= before) {
    check(!signal.aborted, 'worker 가 토큰을 철회하지 않았다');
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}
