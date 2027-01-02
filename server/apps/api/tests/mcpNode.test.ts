// 금고가 켜진 서버의 OAuth 앱(명세 03 §11): 로그인·교환은 노드가, 도구 읽기와 요청은 worker 가 노드를 거쳐 한다.
import { createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cards, mcpConnections, mcpFlows, mcpUserServers, pendingActions, tasks, vaultKeys } from '@pickle/db';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { callMcp } from '@pickle/core/mcp/calls.js';
import { listUserTools, withMcpClient } from '@pickle/core/mcp/client.js';
import { openMcp, saveConnection, sealSecret } from '@pickle/core/mcp/connection.js';
import { loadMcpSettings } from '@pickle/core/mcp/servers.js';
import { ADD_MCP_SERVER, createMcpFeature } from '@pickle/core/mcp/tools.js';
import { findUserServer, newUserServerId, userServerConfig } from '@pickle/core/mcp/userServers.js';
import { loadConnectSettings, type McpUserConnectResponse } from '@pickle/protocol';
import type { ConnectJob } from '@pickle/queues';
import { VaultError, type VaultErrorCode } from '@pickle/vault';
import { FakeConnectedVault, FakeLoginStateStore, FakeUseLogReader } from '@pickle/vault/testing';
import { startDevMcp, type DevMcp } from '../src/dev/devMcp.js';
import { bearer, newSession, type Harness } from './helpers.js';

const APP = 'https://mcp.node.example';
const dev = { url: '' };
// 노드는 포트 없는 https 만 받는다: 그 주소로 부른 것을 가짜 서버로 돌리고, 답의 주소도 되돌려 적는다.
const rerouted = async (original: () => Promise<unknown>) => {
  const real = (await original()) as typeof import('@pickle/core/mcp/fetch.js');
  return {
    ...real,
    guardedFetch: (o: Parameters<typeof real.guardedFetch>[0]) => {
      const send = real.guardedFetch(o);
      return async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (!url.startsWith(APP)) return send(input, init);
        const res = await fetch(url.replace(APP, dev.url), init);
        return new Response((await res.text()).replaceAll(dev.url, APP), { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' } });
      };
    },
  };
};

let h: Harness;
let mcp: DevMcp;
const secrets = new FakeConnectedVault();
const jobs: ConnectJob[] = [];
const env = { MCP_USER_ALLOW_HOSTS: '127.0.0.1' };
const saved = process.env.MCP_USER_ALLOW_HOSTS;
const settings = loadMcpSettings(env);
Object.assign(settings.user, { resolve: async () => [[93, 184, 216, 34].join('.')] });
const feature = createMcpFeature(settings);

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mcp = await startDevMcp({ port: 0, mode: 'oauth' });
  dev.url = mcp.url;
  Object.assign(process.env, env);
  // 시험 파일이 모듈을 나눠 쓰므로(isolate: false) 앱을 새로 불러와야 바꾼 fetch 를 쓴다.
  vi.resetModules();
  vi.doMock('@pickle/core/mcp/fetch.js', rerouted);
  const { createHarness } = await import('./helpers.js');
  h = await createHarness({}, {
    vault: { secrets, loginStates: new FakeLoginStateStore(), logs: new FakeUseLogReader() },
    connect: loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c' }),
    connectQueue: { add: (async (_n: string, data: ConnectJob) => void jobs.push(data)) as never },
  });
});
afterAll(async () => {
  if (saved === undefined) delete process.env.MCP_USER_ALLOW_HOSTS;
  else process.env.MCP_USER_ALLOW_HOSTS = saved;
  await h.close();
  await mcp.close();
  vi.restoreAllMocks();
  vi.doUnmock('@pickle/core/mcp/fetch.js');
  vi.resetModules();
});

/** 가짜 MCP 서버의 노릇(노드 너머). */
let unauthorized = 0;
secrets.serve = (request) => {
  if (unauthorized > 0) return { status: (unauthorized--, 401) };
  const asked = JSON.parse(request.body || '{}') as { id?: number; method?: string; params?: { protocolVersion?: string } };
  if (asked.id === undefined) return { status: 202 };
  const result = asked.method === 'initialize' ? { protocolVersion: asked.params!.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } : { tools: [{ name: 'search_notes', inputSchema: { type: 'object' } }] };
  return { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: asked.id, result }) };
};

const deps = (): FeatureDeps => ({ db: h.t.db, redis: h.redis, vault: secrets, now: () => new Date(h.clock.now), queues: { computerQueue: {}, connect: { add: async (_n: string, data: ConnectJob) => void jobs.push(data) } } }) as never;
const runJob = (job: ConnectJob) => feature.connectJobs![job.kind]!(deps(), job as never);

async function connected(o: { follow?: boolean } = {}) {
  const s = await newSession(h);
  const userId = s.user.id;
  await h.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  const call = (method: 'POST' | 'DELETE', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
  const chat = (await feature.chatTools!(deps(), { userId, messageId: '00000000-0000-0000-0000-000000000000', userText: `이 주소야\n${APP}/mcp 연결해 줘` }))!;
  await chat.run([{ id: 'a', name: ADD_MCP_SERVER, input: { url: `${APP}/mcp` } }]);
  const [action] = await h.t.db.select().from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'mcp_add')));
  const appVerifier = randomBytes(32).toString('base64url');
  const res = (await call('POST', '/v1/mcp/user-servers', { actionId: action!.id, appChallenge: createHash('sha256').update(appVerifier).digest('base64url') })).json<McpUserConnectResponse>();
  if (res.kind !== 'oauth') throw new Error(JSON.stringify(res));
  let code = `fake-code-${userId}`;
  let state = new URL(res.url).searchParams.get('state')!;
  if (o.follow) {
    // 노드를 거치지 않는 동의: 가짜 서버의 승인 화면이 코드를 돌려준다.
    const approved = await fetch(res.url.replace(APP, dev.url), { redirect: 'manual' });
    const returned = new URL(approved.headers.get('location')!);
    code = returned.searchParams.get('code')!;
    state = returned.searchParams.get('state')!;
  } else secrets.grants.set(code, { sub: 'fake-sub', email: 'fake@provider.example', scope: 'notes' });
  const back = await h.app.inject({ method: 'GET', url: `/v1/mcp/callback?${new URLSearchParams({ code, state })}` });
  jobs.length = 0;
  const done = await call('POST', '/v1/mcp/complete', { ticket: new URL(back.headers.location as string).searchParams.get('t'), appVerifier });
  expect(done.statusCode).toBe(204);
  const row = async () => (await h.t.db.select().from(mcpConnections).where(eq(mcpConnections.userId, userId)))[0];
  const serverId = (await row())!.serverId;
  const server = userServerConfig((await findUserServer(h.t.db, userId, serverId))!);
  const card = async () => (await h.t.db.select().from(cards).where(eq(cards.actionId, action!.id)))[0]!.state as Record<string, unknown>;
  const use = async () => {
    const access = await openMcp(deps() as never, { userId, server, fetch: () => Promise.reject(new Error('직접 보내지 않는다')), guard: settings.user, context: `${server.name} search_notes` });
    return withMcpClient(server, access.token, access.fetch, listUserTools);
  };
  return { userId, call, row, server, card, use };
}

describe('노드를 거치는 MCP 앱', () => {
  it('교환은 노드가 하고, worker 가 노드를 거쳐 도구를 읽은 뒤 카드가 끝난다. 끊으면 노드가 회수한다', async () => {
    const c = await connected();
    expect((await c.row())!.keyRecord).toMatchObject({ kind: 'oauth', mcp: { refresh: true } });
    expect(await c.card()).not.toMatchObject({ status: 'done' });
    for (const job of jobs.splice(0)) await runJob(job);
    expect((await c.row())!.tools).toMatchObject([{ name: 'search_notes' }]);
    expect(await c.card()).toMatchObject({ status: 'done' });
    expect(secrets.forwarded.every((r) => r.url === `${APP}/mcp` && !r.headers.some(([name]) => name.toLowerCase() === 'authorization'))).toBe(true);

    const before = secrets.nodeCalls.filter((n) => n === 'refresh').length;
    unauthorized = 1;
    await expect(c.use()).resolves.toHaveLength(1);
    expect(secrets.nodeCalls.filter((n) => n === 'refresh')).toHaveLength(before + 1);

    expect((await c.call('DELETE', `/v1/mcp/${c.server.id}`)).statusCode).toBeLessThan(300);
    for (const job of jobs.splice(0)) await runJob(job);
    expect(secrets.revoked).toHaveLength(1);
  });

  it('접근이 꺼지면 쓰지 않고, 갱신이 거절되면 다시 연결하게 한다', async () => {
    const c = await connected();
    for (const job of jobs.splice(0)) await runJob(job);
    secrets.off.add(c.userId);
    const sent = secrets.forwarded.length;
    await expect(c.use()).rejects.toMatchObject({ reason: 'locked' });
    expect(secrets.forwarded).toHaveLength(sent);
    expect((await c.row())!.status).not.toBe('reconnect');
    secrets.off.delete(c.userId);
    unauthorized = 1;
    secrets.refuseRefresh = 'invalid_grant';
    await expect(c.use()).rejects.toMatchObject({ reason: 'reconnect' });
    expect((await c.row())!.status).toBe('reconnect');
  });

  it('잠깐의 갱신 실패는 연결을 남기고, 함께 온 401 은 한 번만 갱신한다', async () => {
    const c = await connected();
    for (const job of jobs.splice(0)) await runJob(job);
    unauthorized = 1;
    secrets.refuseRefresh = 'temporarily_unavailable';
    await expect(c.use()).rejects.toMatchObject({ reason: 'error' });
    expect((await c.row())!.status).not.toBe('reconnect');

    const before = secrets.nodeCalls.filter((n) => n === 'refresh').length;
    unauthorized = 2;
    await expect(Promise.all([c.use(), c.use()])).resolves.toHaveLength(2);
    expect(secrets.nodeCalls.filter((n) => n === 'refresh')).toHaveLength(before + 1);
  });

  it('우리 정의를 받지 않는 노드면 토큰을 봉해 두고 요청마다 꺼내 쓴다', async () => {
    // 다시 불러온 앱과 같은 모듈의 오류여야 알아본다.
    const { VaultError } = await import('@pickle/vault');
    vi.spyOn(secrets.connected, 'oauthBegin').mockRejectedValueOnce(new VaultError('not_allowed'));
    const c = await connected({ follow: true });
    expect((await c.row())!.keyRecord).not.toMatchObject({ kind: 'oauth' });
    const released = () => secrets.calls.filter((x) => x.method === 'release').length;
    const before = released();
    const open = () => openMcp(deps() as never, { userId: c.userId, server: c.server, fetch: () => Promise.reject(new Error('갱신하지 않는다')), guard: settings.user, context: '시험' });
    expect((await open()).token).not.toBe('');
    await open();
    expect(released()).toBe(before + 2);
    expect((await c.row())!.status).not.toBe('reconnect');
  });

  it('쓰기는 보내지 않은 것이 확실할 때만 부르지 못했다고 말한다', async () => {
    const c = await connected();
    for (const job of jobs.splice(0)) await runJob(job);
    const forward = secrets.connected.forward.bind(secrets.connected);
    let failed: VaultError | null = null;
    let calls = 0;
    const spy = vi.spyOn(secrets.connected, 'forward').mockImplementation((request) => {
      if (!Buffer.from(request.body).toString().includes('tools/call')) return forward(request);
      calls++;
      return Promise.reject(failed);
    });
    const write = () => callMcp({ ...deps(), env, fetch: () => Promise.reject(new Error('직접 보내지 않는다')), guard: settings.user }, { userId: c.userId, server: c.server, tool: 'search_notes', args: {}, read: false });
    for (const code of ['unreachable', 'outcome_unknown', 'response_withheld'] satisfies VaultErrorCode[]) {
      failed = new VaultError(code);
      expect((await write()).text).toContain('다시 부르지 않는다');
    }
    failed = new VaultError('not_booted');
    expect((await write()).text).toContain('부르지 못했다');
    expect(calls).toBe(4);
    spy.mockRestore();
  });

  it('도구를 읽지 못한 채 남은 연결은 정리가 다시 읽는다', async () => {
    const c = await connected();
    jobs.length = 0;
    await feature.sweep!(deps());
    const mine = () => jobs.filter((j) => j.kind === 'mcp_probe' && j.userId === c.userId);
    expect(mine()).toHaveLength(1);
    for (const job of mine()) await runJob(job);
    expect((await c.row())!.tools).toMatchObject([{ name: 'search_notes' }]);
    jobs.length = 0;
    await feature.sweep!(deps());
    expect(mine()).toHaveLength(0);
  });

  it('도구를 읽지 못하면 연결을 지운다', async () => {
    const c = await connected();
    unauthorized = 9;
    secrets.refuseRefresh = 'invalid_grant';
    for (const job of jobs.splice(0)) await runJob(job);
    unauthorized = 0;
    expect(await c.row()).toBeUndefined();
  });

  it('여기서 토큰을 봉해 둔 옛 연결은 다시 연결하게 한다', async () => {
    const c = await connected();
    const secret = { access: 'fake-access', oauth: { metadata: { issuer: APP, authorization_endpoint: `${APP}/authorize`, token_endpoint: `${APP}/token`, response_types_supported: ['code'] }, client: { client_id: 'fake' } } };
    const record = await sealSecret(secrets, { userId: c.userId, keyId: `fake-${c.userId}`, server: c.server, secret, context: '시험' });
    await saveConnection(h.t.db, { userId: c.userId, serverId: c.server.id, record, tools: [] });
    await expect(c.use()).rejects.toMatchObject({ reason: 'reconnect' });
  });
});

/** 사용자가 더한 서버와 그 연결 작업. 로그인 걸음은 worker 가 이 값으로 부른다(명세 23 §6). */
async function connectTask() {
  const s = await newSession(h);
  const userId = s.user.id;
  await h.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  const serverId = newUserServerId();
  await h.t.db.insert(mcpUserServers).values({ id: serverId, userId, name: 'node app', url: `${APP}/mcp` });
  const [task] = await h.t.db.insert(tasks).values({ userId, title: '연결', status: 'running', mcpServerId: serverId }).returning({ id: tasks.id });
  // 바꾼 fetch 를 쓰도록 새로 불러온 모듈로 만든다.
  const fresh = (await import('@pickle/core/mcp/tools.js')).createMcpFeature(settings);
  const login = (await fresh.loginTask!(deps(), { userId, taskId: task!.id, serverId }))!;
  return { userId, serverId, taskId: task!.id, login };
}

describe('연결 작업의 노드 흐름', () => {
  it('worker 가 노드에서 시작해 잡은 code 를 노드가 바꾸고, 다른 사용자의 작업은 그 흐름을 쓰지 못한다', async () => {
    const mine = await connectTask();
    const other = await connectTask();
    const { state } = await mine.login.start();
    const code = `fake-code-${mine.userId}`;
    secrets.grants.set(code, { sub: 'fake-sub', email: 'fake@provider.example', scope: 'notes' });
    secrets.nodeCalls.length = 0;
    expect(await other.login.finish({ state, code })).toBe('no_flow');
    expect(secrets.nodeCalls).toEqual([]);
    expect(await h.t.db.select().from(mcpFlows).where(eq(mcpFlows.state, state))).toMatchObject([{ userId: mine.userId, taskId: mine.taskId }]);

    expect(await mine.login.finish({ state, code })).toBe('connected');
    expect(secrets.nodeCalls).toContain('oauthComplete');
    const [connection] = await h.t.db.select().from(mcpConnections).where(eq(mcpConnections.userId, mine.userId));
    expect(connection).toMatchObject({ serverId: mine.serverId, status: 'connected', tools: [{ name: 'search_notes' }] });
    expect(await h.t.db.select().from(mcpConnections).where(eq(mcpConnections.userId, other.userId))).toEqual([]);
  });

  it('게이트가 옛 판이라 worker 의 begin 을 거절하면 휴대폰 브라우저 길의 카드를 올린다', async () => {
    const c = await connectTask();
    // 허용 목록에 없는 경로에 게이트가 답하는 404 는 `internal` 로 읽힌다.
    // 새로 불러온 모듈이 알아보도록 오류 클래스도 거기서 가져온다.
    const Refused = (await import('@pickle/vault')).VaultError;
    vi.spyOn(secrets.connected, 'oauthBegin').mockRejectedValueOnce(new Refused('internal'));
    const failed = await c.login.start().catch((e: unknown) => e);
    expect(await c.login.failedText(failed)).toContain('휴대폰에서 로그인');
    const open = await h.t.db.select().from(pendingActions).where(and(eq(pendingActions.userId, c.userId), eq(pendingActions.kind, 'mcp_add'), eq(pendingActions.state, 'open')));
    expect(open).toHaveLength(1);
    expect(await h.t.db.select().from(mcpFlows).where(eq(mcpFlows.userId, c.userId))).toEqual([]);
  });
});
