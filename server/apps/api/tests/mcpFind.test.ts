// 이름이나 사이트로 MCP 주소 찾기(명세 23 §3). 레지스트리와 사이트는 모두 가짜다.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectionRequests, messages, pendingActions, tasks, vaultKeys, users } from '@pickle/db';
import type { ChatToolContext, FeatureDeps } from '@pickle/core/base/feature.js';
import { registryDirectory, verifyFound } from '@pickle/core/mcp/directory.js';
import { loadMcpSettings } from '@pickle/core/mcp/servers.js';
import { ADD_MCP_SERVER, FIND_MCP, REQUEST_SERVICE, createMcpFeature } from '@pickle/core/mcp/tools.js';
import { FakeSecretVault } from '@pickle/vault/testing';
import { createHarness, newSession, type Harness } from './helpers.js';
import { postMessage } from '@pickle/events';

/** 레지스트리 항목. 이름공간 `test.<이름>` 은 `<이름>.test` 의 것이다. */
const entry = (name: string, title: string, url: string, status = 'active') => ({
  server: { name, title, remotes: [{ type: 'streamable-http', url }] },
  _meta: { 'io.modelcontextprotocol.registry/official': { status } },
});
const ENTRIES = [
  entry('test.memoland/mcp', 'Memoland', 'https://mcp.memoland.test/mcp'),
  entry('test.memoland-fan/mcp', 'Memoland', 'https://mcp.elsewhere.test/mcp'),
  entry('test.retired/mcp', 'Memoland', 'https://mcp.retired.test/mcp', 'deleted'),
  entry('test.noteon/mcp', 'Noteon', 'https://mcp.noteon.test/mcp'),
];

/** 레지스트리이자, `/mcp` 에 OAuth 정보 없는 401 을 주는 보통 사이트. */
const searched: string[] = [];
const fake = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://fake');
  if (url.pathname !== '/v0.1/servers') return void res.writeHead(url.pathname === '/' ? 401 : 404).end();
  const q = url.searchParams.get('search')!.toLowerCase();
  searched.push(q);
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ servers: ENTRIES.filter((e) => `${e.server.name} ${e.server.title}`.toLowerCase().includes(q)) }));
});

let h: Harness;
let port: number;
let env: Record<string, string>;
const secrets = new FakeSecretVault();
const queued: string[] = [];

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await new Promise<void>((resolve) => fake.listen(0, resolve));
  port = (fake.address() as AddressInfo).port;
  env = { MCP_USER_ALLOW_HOSTS: '127.0.0.1,site.localhost', MCP_REGISTRY_URL: `http://127.0.0.1:${port}` };
  h = await createHarness({});
});
afterAll(async () => {
  await h.close();
  fake.close();
  vi.restoreAllMocks();
});
beforeEach(() => void (searched.length = 0));

async function newUser(): Promise<string> {
  const { user } = await newSession(h);
  await h.t.db.insert(vaultKeys).values({ userId: user.id, keyId: `fake-${user.id}`, signPk: 'x', logPk: 'x' });
  return user.id;
}

const deps = (): FeatureDeps =>
  ({
    db: h.t.db,
    redis: h.redis,
    vault: secrets,
    now: () => new Date(h.clock.now),
    queues: { computerQueue: { enqueue: async (taskId: string) => void queued.push(taskId) }, connect: { add: async () => {} } },
  }) as never;

/** 이번 말 `said` 에 대한 채팅 도구 하나를 부른다. */
async function use(userId: string, said: string, name: string, input: object, over: Partial<ChatToolContext> = {}) {
  const feature = createMcpFeature(loadMcpSettings(env));
  const chat = (await feature.chatTools!(deps(), { userId, messageId: crypto.randomUUID(), userText: said, ...over }))!;
  const [result] = await chat.run([{ id: 'a', name, input }]);
  return { result: result!, tools: Object.keys(chat.tools) };
}
const find = (userId: string, said: string, input: object, over: Partial<ChatToolContext> = {}) => use(userId, said, FIND_MCP, input, over);

const cardsOf = async (userId: string) =>
  (await h.t.db.select().from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'mcp_add')))).map((c) => c.payload as { url: string; source?: string });
const lastSaid = async (userId: string) => {
  const [m] = await h.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'), eq(messages.kind, 'text'))).orderBy(desc(messages.seq)).limit(1);
  return (m?.body as { text: string } | undefined)?.text;
};

describe('후보 검사', () => {
  it('레지스트리는 이름이 맞고 도메인이 이름공간과 같은 것만 낸다. 한글 이름은 로마자 표기로 맞춘다', async () => {
    const directory = registryDirectory(loadMcpSettings(env));
    expect(await directory.find({ name: '메모랜드', spelling: 'Memoland' })).toEqual([{ url: 'https://mcp.memoland.test/mcp', host: 'mcp.memoland.test', source: 'registry' }]);
    expect(await directory.find({ name: '메모랜드' })).toEqual([]);
    expect(await registryDirectory(loadMcpSettings({ MCP_REGISTRY_URL: '' })).find({ name: 'Memoland' })).toEqual([]);
  });

  it('작업이 읽은 페이지에 글자 그대로 있고 그 페이지와 같은 도메인인 주소만 받는다', () => {
    const pages = [
      { url: 'https://docs.memoland.test/mcp', text: '주소는 https://mcp.memoland.test/mcp 입니다. 다른 곳 https://mcp.elsewhere.test/mcp' },
      { url: 'https://blog.example.com/memoland', text: 'https://mcp.memoland.test/sse' },
    ];
    const ok = (urls: string[], wanted: { name: string; spelling?: string; domain?: string }) => verifyFound(urls, pages, wanted, new Set()).map((c) => [c.url, c.source]);
    const wanted = { name: '메모랜드', spelling: 'memoland' };
    expect(ok(['https://mcp.memoland.test/mcp'], wanted)).toEqual([['https://mcp.memoland.test/mcp', 'docs.memoland.test']]);
    // 지어낸 주소, 남의 페이지에서만 본 주소, 도메인 이름이 다른 주소.
    expect(ok(['https://mcp.memoland.test/other', 'https://mcp.memoland.test/sse', 'https://mcp.elsewhere.test/mcp'], wanted)).toEqual([]);
    expect(ok(['https://mcp.memoland.test/mcp'], { name: 'x', domain: 'elsewhere.test' })).toEqual([]);
  });
});

describe('이름으로 찾기', () => {
  it('이번 말에 없는 이름은 거절하고, 로마자 표기만으로는 지나가지 않는다', async () => {
    const userId = await newUser();
    for (const input of [
      { name: 'Memoland', quote: '연결해 줘' },
      { name: '메모랜드', quote: '연결해 줘', spelling: 'Memoland' },
      { name: '회의록', quote: '지어낸 토막' },
    ]) {
      expect((await find(userId, '회의록 정리하고 연결해 줘', input)).result).toMatchObject({ ok: false });
    }
    expect(searched).toEqual([]);
    expect(await cardsOf(userId)).toEqual([]);
  });

  it('이름을 따옴표로 감싼 말은 따옴표 없는 이름과 말 전체를 토막으로 받는다', async () => {
    // 연결 화면이 대신 보내는 말의 꼴이다(명세 25 §5).
    for (const said of ['Please connect "Memoland"', '「Memoland」を連携して']) {
      const userId = await newUser();
      expect((await find(userId, said, { name: 'Memoland', quote: said })).result).toMatchObject({ ok: true, endsTurn: true });
      expect(await cardsOf(userId)).toEqual([expect.objectContaining({ url: 'https://mcp.memoland.test/mcp' })]);
    }
  });

  it('레지스트리에 있으면 접속하지 않고 출처를 적은 카드를 띄운다', async () => {
    const userId = await newUser();
    const { result } = await find(userId, '메모랜드 연결해 줘', { name: '메모랜드', quote: '메모랜드 연결해 줘', spelling: 'Memoland' });
    expect(result).toMatchObject({ ok: true, endsTurn: true });
    expect(await cardsOf(userId)).toEqual([expect.objectContaining({ url: 'https://mcp.memoland.test/mcp', source: 'registry' })]);
  });

  it('기본 연결의 이름은 그 연결 카드로 보낸다', async () => {
    const userId = await newUser();
    const accountCard = vi.fn(async () => true);
    const { result } = await find(userId, '구글 하나 더 연결해 줘', { name: '구글', quote: '연결해 줘' }, { accountCard });
    expect(result).toMatchObject({ ok: true, endsTurn: true });
    expect(accountCard).toHaveBeenCalledWith('google');
    expect(searched).toEqual([]);
  });

  it('작업 컴퓨터가 없고 못 찾으면 연결 요청을 물어 남긴다. MCP 라고 말했을 때만 MCP 주소를 묻는다', async () => {
    const userId = await newUser();
    const noComputer = { noComputer: true } as const;
    const first = await find(userId, '별빛장부 연결해 줘', { name: '별빛장부', quote: '연결해 줘' }, noComputer);
    expect(first.tools).not.toContain(REQUEST_SERVICE);
    expect(await lastSaid(userId)).toBe('「별빛장부」의 주소를 찾지 못했어요. 연결 요청을 남겨 둘까요?');
    await find(userId, '별빛장부 mcp 붙어 봐', { name: '별빛장부', quote: 'mcp 붙어 봐' }, noComputer);
    expect(await lastSaid(userId)).toContain('MCP 주소를 알고 있으면');

    const yes = await use(userId, '응 남겨 줘', REQUEST_SERVICE, {}, noComputer);
    expect(yes.tools).toContain(REQUEST_SERVICE);
    expect(yes.result).toMatchObject({ ok: true });
    expect(await h.t.db.select({ name: connectionRequests.name }).from(connectionRequests).where(eq(connectionRequests.userId, userId))).toEqual([{ name: '별빛장부' }]);
  });

  it('레지스트리에 없고 작업 컴퓨터가 있으면 찾기 작업을 만든다', async () => {
    const userId = await newUser();
    // 작업은 말한 메시지에 달린다.
    const { message } = await postMessage(h.t.db, h.redis, { userId, role: 'user', kind: 'text', body: { text: '별빛장부 연결해 줘' } });
    await find(userId, '별빛장부 연결해 줘', { name: '별빛장부', quote: '연결해 줘' }, { messageId: message.id });
    const [task] = await h.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect(task!.handoff).toMatchObject({ find: { name: '별빛장부', saidMcp: false } });
    expect(queued).toContain(task!.id);
    expect(await lastSaid(userId)).toBe('「별빛장부」의 주소를 찾아볼게요.');
  });

  it('찾기 작업의 제목은 만들 때 사용자의 말로 저장한다', async () => {
    const userId = await newUser();
    await h.t.db.update(users).set({ locale: 'en' }).where(eq(users.id, userId));
    const { message } = await postMessage(h.t.db, h.redis, { userId, role: 'user', kind: 'text', body: { text: 'connect Starledger' } });
    await find(userId, 'connect Starledger', { name: 'Starledger', quote: 'connect' }, { messageId: message.id });
    const [task] = await h.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect(task!.title).toContain('Starledger');
    expect(task!.title).not.toMatch(/[가-힣]/);
  });
});

describe('확인한 주소가 MCP 가 아니면 그 도메인으로 찾는다', () => {
  const add = (userId: string, said: string, url: string) => use(userId, said, ADD_MCP_SERVER, { url }, { noComputer: true });

  it('레지스트리에 그 도메인의 서버가 있으면 확인 카드를 띄운다', async () => {
    const userId = await newUser();
    expect((await add(userId, 'noteon.test 이요', 'noteon.test')).result).toMatchObject({ ok: true, endsTurn: true });
    expect(await cardsOf(userId)).toEqual([expect.objectContaining({ url: 'https://mcp.noteon.test/mcp' })]);
  });

  it('없으면 연결 실패로 끝내지 않고 안내하며, 같은 도메인은 다시 찾지 않는다', async () => {
    const userId = await newUser();
    await add(userId, 'nothing.test 이요', 'nothing.test');
    await add(userId, 'nothing.test 이요', 'nothing.test');
    expect(searched).toEqual(['nothing']);
    expect(await lastSaid(userId)).toBe('이 사이트는 MCP 가 없어요. 연결 요청을 남겨 둘까요?');
    expect(await cardsOf(userId)).toEqual([]);
  });

  it('OAuth 정보 없이 401 인 사이트에는 키 칸을 띄우지 않는다. MCP 라고 말했으면 띄운다', async () => {
    const site = `http://site.localhost:${port}`;
    const plain = await newUser();
    await add(plain, `${site} 이요`, site);
    expect(await cardsOf(plain)).toEqual([]);
    expect(await lastSaid(plain)).toBe('이 사이트는 MCP 가 없어요. 연결 요청을 남겨 둘까요?');

    // 앞 사용자가 찾아본 것은 남에게 옮지 않는다.
    const said = await newUser();
    await add(said, `${site} mcp 붙여 줘`, site);
    expect(await cardsOf(said)).toEqual([expect.objectContaining({ url: `${site}/`, key: true })]);
    expect(await lastSaid(said)).toMatch(/연결에는 키가 필요해요\. 카드에 키를 넣어 주세요\.$/);
  });
});
