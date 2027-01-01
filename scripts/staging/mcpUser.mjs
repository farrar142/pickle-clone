// MCP 직접 추가: 말한 주소 → 카드 → 기기 승인 → 읽기 허락 → 끊기(명세 19 §4, 항목 24). 가짜 MCP 서버(dev-mcp) 앞에서만 돈다.
import { createHash, randomBytes } from 'node:crypto';
import { DEV_MCP_TOOLS } from '../../server/apps/api/dist/dev/devMcp.js';

/** 이 항목이 초대 코드로 가입하는 사용자 이름. 둘째는 남의 목록을 본다. */
export const users = ['mcp-user', 'mcp-user-other'];

/** 서버가 부르는 가짜 MCP 주소. 가짜 MCP 가 제 출처로 알리는 것(`DEV_MCP_URL`)과 같아야 api 의 출처 검사를 지난다. */
const ADDRESS = 'https://dev-mcp.test/mcp';
const REPLY = '서버에서 확인했어요';
/** 카드 제목에 실리는 도구의 제목. */
const titleOf = (name) => DEV_MCP_TOOLS.find((t) => t.name === name).title;

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

const replied = (f) => f.type === 'message.created' && f.payload.message.role === 'pickle' && f.payload.message.body.text?.includes(REPLY);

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
  return got.card;
}

/** 받는 것: `{ client, signal }`. */
export async function mcpUserCheck({ client, signal }) {
  const c = await client('mcp-user');
  if (!(await c.call('GET', '/v1/features')).mcpUserServers) return { skip: 'MCP 직접 추가가 꺼져 있다' };
  await c.vault.open();
  for (const s of await mine(c)) await c.call('DELETE', `/v1/mcp/${s.id}`);

  const from = c.say(`${ADDRESS} 연결해 줘`);
  const card = await c.created(from, 'mcp-add-card', (s) => s.url === ADDRESS, 'MCP 추가 카드');
  check((await mine(c)).length === 0, '누르기 전에 서버가 생겼다');

  const appChallenge = createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url');
  const started = await c.call('POST', '/v1/mcp/user-servers', { actionId: card.state.actionId, appChallenge });
  check(started.kind === 'device', `기기 승인이 아니다: ${started.kind}`);
  // 가짜 서버는 승인 화면을 열면 승인한다.
  const approved = await fetch(started.verificationUri, { signal });
  check(approved.ok, `가짜 MCP 승인: ${approved.status}`);
  await c.until(card.cardId, (s) => s.status === 'done', '연결된 카드');

  const [server] = await mine(c);
  check(server?.status === 'connected', '연결이 되지 않았다');
  check(server.readTools.length > 0 && server.readTools.every((t) => !t.allowed), '읽기 도구가 허락 전 상태가 아니다');
  const other = await client('mcp-user-other');
  check((await mine(other)).length === 0, '남의 목록에 보인다');

  const allow = (tools) => c.call('PUT', `/v1/mcp/user-servers/${server.id}/allowed`, { tools });
  await allow(server.readTools.map(({ name, hash }) => ({ name, hash })));
  check((await read(c)) === null, '허락한 읽기에 카드가 떴다');

  const writing = c.say('더한 서버에서 회의록 적어 줘');
  const write = await c.created(writing, 'permission-card', (s) => s.title.includes(titleOf('add_note')), 'MCP 쓰기 카드');
  const seen = c.frames.length;
  c.answer(write.state.requestId, write.state.options[0].id);
  // 허락 카드는 `answered` 가 끝이다. 끝나는 것은 작업 카드다.
  await c.next(seen, (f) => f.type === 'card.patch' && f.payload.ops.some((o) => o.path === '/status' && o.value === 'succeeded'), 'MCP 쓰기 작업의 끝');
  // 답은 일이 끝나야 온다. 받고 넘어가야 다음 읽기의 답과 섞이지 않는다.
  await c.next(writing, replied, '쓰기를 시킨 말의 답');

  await allow([]);
  const asked = await read(c);
  check(asked?.state.title.includes(titleOf('search_notes')), '허락을 끈 읽기에 카드가 없다');

  await c.call('DELETE', `/v1/mcp/${server.id}`);
  check((await mine(c)).length === 0, '끊기지 않았다');
}
