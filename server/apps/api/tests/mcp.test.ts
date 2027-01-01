// MCP 서버 연결과 끊기(명세 18 §9·§14 7): 가짜 MCP·OAuth 서버로 연결·갱신·끊기, 남의 세션 거절, 주소 검사, 목록 파일.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mcpConnections, mcpFlows, vaultKeys, users } from '@pickle/db';
import { openMcpAccess } from '@pickle/core/mcp/connection.js';
import { guardedFetch } from '@pickle/core/mcp/fetch.js';
import { loadMcpSettings } from '@pickle/core/mcp/servers.js';
import { createMcpFeature } from '@pickle/core/mcp/tools.js';
import { loadConnectSettings } from '@pickle/protocol';
import type { ConnectJob } from '@pickle/queues';
import { FakeLoginStateStore, FakeSecretVault, FakeUseLogReader } from '@pickle/vault/testing';
import { DEV_MCP_TOKEN, startDevMcp, type DevMcp } from '../src/dev/devMcp.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
let mcp: DevMcp;
let dir: string;
let env: Record<string, string>;
const secrets = new FakeSecretVault();
const jobs: ConnectJob[] = [];
const logged: string[] = [];
const saved = { file: process.env.MCP_SERVERS_FILE, hosts: process.env.MCP_ALLOW_HOSTS };

beforeAll(async () => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args) => void logged.push(JSON.stringify(args)));
  mcp = await startDevMcp({ port: 0 });
  dir = mkdtempSync(join(tmpdir(), 'mcp-'));
  const file = join(dir, 'servers.json');
  writeFileSync(file, JSON.stringify([
    { id: 'notion', name: 'Notion', url: `${mcp.url}/mcp`, auth: 'oauth' },
    { id: 'devtoken', name: 'Token', url: `${mcp.url}/mcp`, auth: 'token' },
  ]));
  env = { MCP_SERVERS_FILE: file, MCP_ALLOW_HOSTS: '127.0.0.1' };
  Object.assign(process.env, env);
  h = await createHarness({}, {
    vault: { secrets, loginStates: new FakeLoginStateStore(), logs: new FakeUseLogReader() },
    connect: loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c' }),
    connectQueue: { add: (async (_n: string, data: ConnectJob) => void jobs.push(data)) as never },
  });
});
afterAll(async () => {
  for (const [key, value] of [['MCP_SERVERS_FILE', saved.file], ['MCP_ALLOW_HOSTS', saved.hosts]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await h.close();
  await mcp.close();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const verifier = () => randomBytes(32).toString('base64url');
const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');

async function newUser({ key = true } = {}) {
  const s = await newSession(h);
  if (key) await h.t.db.insert(vaultKeys).values({ userId: s.user.id, keyId: `fake-${s.user.id}`, signPk: 'x', logPk: 'x' });
  return s;
}
type Session = Awaited<ReturnType<typeof newUser>>;
const post = (s: Session, url: string, payload: object) => h.app.inject({ method: 'POST', url, headers: bearer(s), payload });
const statuses = async (s: Session) =>
  Object.fromEntries((await h.app.inject({ method: 'GET', url: '/v1/mcp/servers', headers: bearer(s) })).json<{ servers: { id: string; status: string }[] }>().servers.map((x) => [x.id, x.status]));
const callback = async (q: Record<string, string>) => new URL((await h.app.inject({ method: 'GET', url: `/v1/mcp/callback?${new URLSearchParams(q)}` })).headers.location as string);
const rows = (s: Session) => h.t.db.select().from(mcpConnections).where(eq(mcpConnections.userId, s.user.id));

/** 연결을 시작하고 가짜 승인 화면을 지나 콜백까지 온다. */
async function approved(s: Session) {
  const appVerifier = verifier();
  const res = await post(s, '/v1/mcp/notion/connect', { appChallenge: s256(appVerifier) });
  const consent = await fetch(res.json<{ url: string }>().url, { redirect: 'manual' });
  const q = Object.fromEntries(new URL(consent.headers.get('location')!).searchParams);
  const back = await callback(q);
  return { appVerifier, state: q.state!, ticket: back.searchParams.get('t')!, back };
}

const runJob = async (job: ConnectJob) =>
  createMcpFeature(loadMcpSettings(env)).connectJobs![job.kind]!({ db: h.t.db, vault: secrets, now: () => new Date() } as never, job as never);

describe('OAuth 연결', () => {
  it('callback 은 표만 내고, 시작한 세션만 한 번 끝낸다. 토큰은 봉한 기록에만 있다', async () => {
    const s = await newUser();
    expect(await statuses(s)).toEqual({ notion: 'none', devtoken: 'none' });
    const { appVerifier, ticket, state, back } = await approved(s);
    expect(back.pathname).toBe('/app/connect');
    expect(ticket).toMatch(/^mcp\./);
    expect(await rows(s)).toEqual([]);
    expect((await callback({ state, code: 'again' })).searchParams.get('error')).toBe('mcp_state_expired');

    const other = await newUser();
    expect((await post(other, '/v1/mcp/complete', { ticket, appVerifier })).statusCode).toBe(404);
    expect((await post(s, '/v1/mcp/complete', { ticket, appVerifier: verifier() })).statusCode).toBe(404);
    expect((await post(s, '/v1/mcp/complete', { ticket, appVerifier })).statusCode).toBe(204);
    expect((await post(s, '/v1/mcp/complete', { ticket, appVerifier })).statusCode).toBe(404);

    expect((await statuses(s)).notion).toBe('connected');
    const [row] = await rows(s);
    expect((row!.tools as { name: string }[]).map((t) => t.name)).toEqual(['search_notes', 'add_note']);
    const { access, refresh } = mcp.state();
    for (const token of [...access, ...refresh]) expect(JSON.stringify([row, logged])).not.toContain(token);
    expect(await h.t.db.select().from(mcpFlows).where(eq(mcpFlows.userId, s.user.id))).toEqual([]);
  });

  it('만료가 가까우면 갱신하고, 갱신이 거절되면 「다시 연결」이다. 끊으면 행을 지우고 worker 가 철회한다', async () => {
    const s = await newUser();
    const { appVerifier, ticket } = await approved(s);
    await post(s, '/v1/mcp/complete', { ticket, appVerifier });
    const settings = loadMcpSettings(env);
    const open = (now: Date) => openMcpAccess({ db: h.t.db, vault: secrets, now: () => now }, { userId: s.user.id, server: settings.servers[0]!, fetch: guardedFetch(settings), context: '시험' });
    const first = await open(new Date());
    const before = mcp.state().refreshed;
    const next = await open(new Date(Date.now() + 3_600_000));
    expect([next === first, mcp.state().refreshed - before]).toEqual([false, 1]);
    expect(await open(new Date())).toBe(next);

    jobs.length = 0;
    const revoked = mcp.state().revoked;
    const share = (peerShare: string) => h.app.inject({ method: 'PATCH', url: '/v1/mcp/notion', headers: bearer(s), payload: { peerShare } });
    expect((await rows(s))[0]!.peerShare).toBe('never');
    expect([(await share('friends')).statusCode, (await share('by_level')).statusCode]).toEqual([400, 204]);
    expect((await rows(s))[0]!.peerShare).toBe('by_level');
    const version = async () => (await h.t.db.select({ v: users.shareVersion }).from(users).where(eq(users.id, s.user.id)))[0]!.v;
    const versionBefore = await version();
    expect((await share('never')).statusCode).toBe(204);
    // 말해도 되게 둔 채 끊어도 보내려던 답은 다시 본다.
    await share('by_level');
    expect((await h.app.inject({ method: 'DELETE', url: '/v1/mcp/notion', headers: bearer(s) })).statusCode).toBe(204);
    expect(await version()).toBe(versionBefore + 2);
    expect(await rows(s)).toEqual([]);
    expect(jobs).toMatchObject([{ kind: 'mcp_release', userId: s.user.id, serverId: 'notion', revoke: true }]);
    await runJob(jobs[0]!);
    expect(mcp.state().revoked).toBe(revoked + 1);
    expect(secrets.calls.at(-1)!.method).toBe('discard');

    const again = await approved(s);
    await post(s, '/v1/mcp/complete', { ticket: again.ticket, appVerifier: again.appVerifier });
    mcp.forget();
    await expect(open(new Date(Date.now() + 3_600_000))).rejects.toMatchObject({ reason: 'reconnect' });
    expect((await statuses(s)).notion).toBe('reconnect');
  });

  it('거절과 issuer 불일치는 흐름을 버린다', async () => {
    const s = await newUser();
    for (const [q, error] of [[{ error: 'access_denied' }, 'mcp_access_denied'], [{ code: 'c', iss: 'https://evil.test' }, 'mcp_server_error']] as const) {
      const res = await post(s, '/v1/mcp/notion/connect', { appChallenge: s256(verifier()) });
      const state = new URL(res.json<{ url: string }>().url).searchParams.get('state')!;
      expect((await callback({ state, ...q })).searchParams.get('error')).toBe(error);
    }
    expect(await h.t.db.select().from(mcpFlows).where(eq(mcpFlows.userId, s.user.id))).toEqual([]);
  });
});

describe('token 연결과 거절', () => {
  it('initialize 가 되는 토큰만 저장한다', async () => {
    const s = await newUser();
    const bad = await post(s, '/v1/mcp/devtoken/connect', { token: 'wrong-token' });
    expect([bad.statusCode, bad.json<{ error: { code: string } }>().error.code]).toEqual([400, 'mcp_token_rejected']);
    expect(await rows(s)).toEqual([]);
    expect((await post(s, '/v1/mcp/devtoken/connect', { token: DEV_MCP_TOKEN })).json()).toEqual({});
    expect((await statuses(s)).devtoken).toBe('connected');
    expect(JSON.stringify([await rows(s), logged])).not.toContain(DEV_MCP_TOKEN);
  });

  it('암호화 키가 없거나 접근이 꺼졌으면 잇지 않고, 목록에 없는 서버는 404 다', async () => {
    const bare = await newUser({ key: false });
    expect((await post(bare, '/v1/mcp/devtoken/connect', { token: DEV_MCP_TOKEN })).json()).toMatchObject({ error: { code: 'key_required' } });
    const s = await newUser();
    secrets.off.add(s.user.id);
    expect((await post(s, '/v1/mcp/devtoken/connect', { token: DEV_MCP_TOKEN })).json()).toMatchObject({ error: { code: 'access_off' } });
    expect((await post(s, '/v1/mcp/slack/connect', { token: 'x' })).statusCode).toBe(404);
  });
});

describe('주소 검사와 서버 목록', () => {
  it('https 가 아니거나 안쪽 주소면 보내지 않는다. 허용 호스트의 리다이렉트도 다시 검사한다', async () => {
    const fetchOf = (addresses: string[]) => guardedFetch({ allowHosts: new Set(['127.0.0.1']), resolve: async () => addresses });
    await expect(fetchOf(['fd00::1'])('https://mcp.example.com/mcp')).rejects.toThrow('address');
    await expect(fetchOf(['2606:4700::1', '::1'])('https://mcp.example.com/mcp')).rejects.toThrow('address');
    await expect(fetchOf([])('https://[::1]/mcp')).rejects.toThrow('address');
    await expect(fetchOf(['2606:4700::1'])('http://mcp.example.com/mcp')).rejects.toThrow('scheme');
    const redirect = await fetch(`${mcp.url}/.well-known/oauth-authorization-server`);
    expect(redirect.ok).toBe(true);
    const hop = createHash('sha256').update('x').digest('base64url');
    const away = `${mcp.url}/authorize?${new URLSearchParams({ client_id: 'c', code_challenge: hop, redirect_uri: 'http://inside.example.test/', state: 's' })}`;
    await expect(fetchOf([])(away)).rejects.toThrow('scheme');
  });

  it('파일이 없거나 비었으면 빈 목록이고, 틀린 파일은 이유를 알리고 던진다', () => {
    expect(loadMcpSettings({}).servers).toEqual([]);
    expect(loadMcpSettings({ MCP_SERVERS_FILE: '/dev/null' }).servers).toEqual([]);
    const file = join(dir, 'bad.json');
    for (const [body, why] of [
      ['{', 'JSON'],
      ['[{"id":"Bad","name":"a","url":"https://a.example","auth":"oauth"}]', 'id'],
      ['[{"id":"a","name":"a","url":"http://a.example","auth":"oauth"}]', 'https'],
      ['[{"id":"a","name":"a","url":"https://a.example","auth":"basic"}]', 'auth'],
    ]) {
      writeFileSync(file, body!);
      expect(() => loadMcpSettings({ MCP_SERVERS_FILE: file })).toThrow(why);
    }
  });
});
