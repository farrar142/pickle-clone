// 구글 연결의 worker 쪽: 교환·보관·끊기·다시 연결 필요(명세 06 §4·§5). 구글은 가짜 구글 서버, 비밀 보관은 가짜.
import { createHash } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, connectFlows, connections, events, memories, messages, pendingActions, schedules, syncJobs, vaultKeys } from '@pickle/db';
import { GOOGLE_CALENDAR_SCOPE, loadConnectSettings } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { startDevGoogle } from '../../api/src/devGoogle/index.js';
import { ConnectionClosed, openGoogleAccess } from '../src/connect/google.js';
import { linkFeature } from '../src/connect/link.js';
import type { FeatureDeps } from '../src/feature.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let deps: FeatureDeps;
const vault = new FakeSecretVault();
const notices: unknown[] = [];
let clock = new Date('2026-12-21T00:00:00Z');

beforeAll(async () => {
  e = await createEnv();
  google = await startDevGoogle({ host: '127.0.0.1', port: 0 });
  const connect = loadConnectSettings({
    PERSONAL_DATA_PROVIDERS: 'anthropic',
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_TOKEN_URL: `${google.url}/token`, GOOGLE_REVOKE_URL: `${google.url}/revoke`,
  });
  deps = {
    db: e.t.db, redis: e.redis, now: () => clock, router: {} as never, connect, queues: e.queues, vault,
    push: { sendNotice: async (_u: string, n: unknown) => void notices.push(n) } as never,
  };
});
afterAll(async () => {
  google.server.close();
  await e.close();
});

async function newUser(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  return userId;
}

/** 동의 화면에서 허용한 것처럼 코드를 받아, api 가 끝낸 모양의 흐름 행으로 둔다. */
async function consent(userId: string, account: string, o: { grant?: string[]; connectionId?: string } = {}): Promise<string> {
  const verifier = `verifier-${Math.random()}`;
  const url = new URL(`${google.url}/o/oauth2/approve`);
  url.search = new URLSearchParams([
    ['redirect_uri', deps.connect.google!.redirectUri], ['state', 's'], ['code_challenge', createHash('sha256').update(verifier).digest('base64url')],
    ['account', account], ['decision', 'allow'], ...(o.grant ?? ['mail', 'calendar']).map((g) => ['grant', g]),
  ]).toString();
  const res = await fetch(url, { redirect: 'manual' });
  const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
  const state = `flow-${Math.random()}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), connectionId: o.connectionId ?? null, codeVerifier: verifier, appChallenge: 'a', code, expiresAt: new Date(clock.getTime() + 600_000) });
  return state;
}

const complete = async (userId: string, flowState: string) => linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState });
const rows = (userId: string) => e.t.db.select().from(connections).where(eq(connections.userId, userId));
const failedReason = async (userId: string) => (await e.t.db.select().from(events).where(eq(events.userId, userId)).orderBy(desc(events.seq))).find((v) => v.type === 'connection.failed')?.payload;
const hits = async () => ((await (await fetch(`${google.url}/__hits`)).json()) as { revoke: number }).revoke;

async function connected(account: string): Promise<{ userId: string; id: string }> {
  const userId = await newUser();
  await complete(userId, await consent(userId, account));
  return { userId, id: (await rows(userId))[0]!.id };
}

describe('연결 마무리', () => {
  it('교환해 비밀 보관에 맡기고, 흐름을 지우고, 첫 읽기를 줄 세운다', async () => {
    const userId = await newUser();
    const state = await consent(userId, 'a@example.com');
    await complete(userId, state);
    const [row] = await rows(userId);
    expect(row).toMatchObject({ accountEmail: 'a@example.com', status: 'connected', mailOn: true, calendarOn: true });
    expect(vault.calls.find((c) => c.method === 'store')!.args).toMatchObject({ name: expect.stringMatching(/^CONN_[A-Z0-9]{8}$/), sites: ['googleapis.com'] });
    expect(await e.t.db.select().from(connectFlows).where(eq(connectFlows.state, state))).toEqual([]);
    expect(await e.t.db.select().from(syncJobs).where(eq(syncJobs.connectionId, row!.id))).toMatchObject([{ kind: 'first', status: 'queued' }]);
    expect(await openGoogleAccess(deps, { userId, connectionId: row!.id, context: '시험' })).toMatch(/^access-/);
  });

  it('허용한 것만 켠다. 둘 다 없으면 연결하지 않고 회수한다', async () => {
    const userId = await newUser();
    await complete(userId, await consent(userId, 'b@example.com', { grant: ['calendar'] }));
    expect((await rows(userId))[0]).toMatchObject({ mailOn: false, calendarOn: true, granted: { mail: false, calendar: true } });
    expect(GOOGLE_CALENDAR_SCOPE).toContain('calendar.events.owned');

    const other = await newUser();
    const before = await hits();
    await complete(other, await consent(other, 'none@example.com', { grant: [] }));
    expect(await rows(other)).toEqual([]);
    expect(await failedReason(other)).toEqual({ provider: 'google', reason: 'no_scope' });
    expect(await hits()).toBe(before + 1);
  });

  it('남에게 연결된 계정과 다른 계정으로의 다시 연결은 저장하지 않는다', async () => {
    const first = await connected('c@example.com');
    const before = await hits();
    const other = await newUser();
    await complete(other, await consent(other, 'c@example.com'));
    expect(await failedReason(other)).toEqual({ provider: 'google', reason: 'in_use' });
    expect(await rows(other)).toEqual([]);
    await complete(first.userId, await consent(first.userId, 'c@example.com', { connectionId: first.id }));
    expect(await rows(first.userId)).toHaveLength(1);
    await complete(first.userId, await consent(first.userId, 'd@example.com', { connectionId: first.id }));
    expect(await failedReason(first.userId)).toEqual({ provider: 'google', reason: 'wrong_account' });
    expect((await rows(first.userId))[0]!.accountEmail).toBe('c@example.com');
    // 남의 연결이 있는 계정의 토큰은 회수하지 않고, 아무도 안 쓰는 계정의 것만 회수한다.
    expect(await hits()).toBe(before + 1);
  });

  it('접근이 꺼져 저장하지 못하면 다시 시도하지 않고 알린다', async () => {
    const userId = await newUser();
    vault.failNext('store', 'delegation_absent');
    await complete(userId, await consent(userId, 'e@example.com'));
    expect(await rows(userId)).toEqual([]);
    expect(await failedReason(userId)).toEqual({ provider: 'google', reason: 'access_off' });
  });
});

describe('다시 연결 필요', () => {
  it('invalid_grant 면 연결 정보를 지우고 카드와 알림을 한 번 낸다. 다시 연결하면 카드가 닫힌다', async () => {
    const { userId, id } = await connected('f@example.com');
    await fetch(`${google.url}/__dev/invalid_grant`, { method: 'POST' });
    const open = () => openGoogleAccess(deps, { userId, connectionId: id, context: '시험' });
    notices.length = 0;
    await expect(open()).rejects.toMatchObject({ reason: 'reconnect' });
    await expect(open()).rejects.toBeInstanceOf(ConnectionClosed);
    expect((await rows(userId))[0]).toMatchObject({ status: 'reconnect', keyRecord: null });
    expect(notices).toHaveLength(1);
    await complete(userId, await consent(userId, 'f@example.com', { connectionId: id }));
    expect((await rows(userId))[0]!.status).toBe('connected');
    const [card] = await e.t.db.select().from(cards).innerJoin(pendingActions, eq(cards.actionId, pendingActions.id)).where(eq(pendingActions.userId, userId));
    expect(card!.cards.state).toMatchObject({ status: 'done' });
  });

  it('새 암호화 키를 만든 연결은 정리에서 바뀐다', async () => {
    const { userId } = await connected('g@example.com');
    await e.t.db.update(vaultKeys).set({ keyId: 'new-key' }).where(eq(vaultKeys.userId, userId));
    await linkFeature.sweep!(deps);
    expect((await rows(userId))[0]).toMatchObject({ status: 'reconnect', keyRecord: null });
  });

  it('접근이 꺼져 있으면 상태를 바꾸지 않는다', async () => {
    const { userId, id } = await connected('h@example.com');
    vault.off.add(userId);
    await expect(openGoogleAccess(deps, { userId, connectionId: id, context: '시험' })).rejects.toMatchObject({ reason: 'locked' });
    expect((await rows(userId))[0]!.status).toBe('connected');
  });
});

describe('끊기', () => {
  async function closing(account: string, deleteMemories: boolean) {
    const c = await connected(account);
    await e.t.db.insert(memories).values({ userId: c.userId, kind: 'fact', text: '기억', textHash: c.id, connectionId: c.id, source: 'mail' } as typeof memories.$inferInsert);
    await e.t.db.update(connections).set({ status: 'disconnecting', cursors: { disconnect: { at: clock.toISOString(), deleteMemories } } }).where(eq(connections.id, c.id));
    return c;
  }
  const run = (c: { userId: string; id: string }, deleteMemories: boolean) => linkFeature.connectJobs!.disconnect!(deps, { kind: 'disconnect', userId: c.userId, connectionId: c.id, deleteMemories });

  it('회수하고 지운다. 그 연결의 일정 카드는 만료되고 값이 비며 답장 확인 예약이 사라진다. 기억은 남는다', async () => {
    const c = await closing('i@example.com', false);
    const [action] = await e.t.db.insert(pendingActions).values({ userId: c.userId, kind: 'calendar_add', payload: { connectionId: c.id, title: '치과' } }).returning();
    await e.t.db.insert(schedules).values({ userId: c.userId, kind: 'check_reply', madeBy: 'user', title: '답장 확인', instruction: '확인', rule: {}, target: { connectionId: c.id } } as never as typeof schedules.$inferInsert);
    const before = await hits();
    await run(c, false);
    expect(await hits()).toBe(before + 1);
    expect(await rows(c.userId)).toEqual([]);
    expect((await e.t.db.select().from(pendingActions).where(eq(pendingActions.id, action!.id)))[0]).toMatchObject({ state: 'expired', payload: {} });
    expect((await e.t.db.select().from(schedules).where(eq(schedules.userId, c.userId)))[0]).toMatchObject({ state: 'ended', instruction: '' });
    expect(await e.t.db.select().from(memories).where(eq(memories.userId, c.userId))).toHaveLength(1);
  });

  it('회수에 실패해도 지우고 직접 확인하라고 안내한다. memories=delete 면 기억도 지운다', async () => {
    const c = await closing('j@example.com', true);
    vault.failNext('release', 'record_invalid');
    await run(c, true);
    expect(await rows(c.userId)).toEqual([]);
    expect(await e.t.db.select().from(memories).where(eq(memories.userId, c.userId))).toEqual([]);
    const said = await e.t.db.select().from(messages).where(eq(messages.userId, c.userId));
    expect(JSON.stringify(said.map((m) => m.body))).toContain('타사 앱');
  });

  it('1분 넘게 남은 「끊는중」은 정리가 다시 넣는다', async () => {
    const c = await closing('k@example.com', true);
    await linkFeature.sweep!(deps);
    expect(await e.queues.connect.getJob(`disconnect-${c.id}`)).toBeUndefined();
    clock = new Date(clock.getTime() + 61_000);
    await linkFeature.sweep!(deps);
    expect((await e.queues.connect.getJob(`disconnect-${c.id}`))!.data).toMatchObject({ deleteMemories: true });
  });
});

describe('request_connection', () => {
  it('연결 카드를 띄우고 차례를 끝낸다. 구글이 다 연결돼 있으면 네이버만 띄운다', async () => {
    const userId = await newUser();
    const tools = (await linkFeature.chatTools!(deps, { userId, messageId: crypto.randomUUID(), userText: '메일 확인해 줘' }))!;
    expect(await tools.run([{ toolCallId: '1', toolName: 'request_connection', input: { service: 'mail' } }] as never)).toMatchObject([{ ok: true, endsTurn: true }]);
    const [card] = await e.t.db.select({ state: cards.state }).from(cards).innerJoin(pendingActions, eq(cards.actionId, pendingActions.id)).where(eq(pendingActions.userId, userId));
    expect(card!.state).toMatchObject({ provider: 'google', status: 'open' });
    const c = await connected('l@example.com');
    const rest = (await linkFeature.chatTools!(deps, { userId: c.userId, messageId: crypto.randomUUID(), userText: '' }))!;
    const run = (input: object) => rest.run([{ id: '2', name: 'request_connection', input }]);
    expect(await run({ service: 'calendar' })).toMatchObject([{ ok: false }]);
    expect(await run({ service: 'mail', provider: 'naver' })).toMatchObject([{ ok: true }]);
    const [naver] = await e.t.db.select({ state: cards.state }).from(cards).innerJoin(pendingActions, eq(cards.actionId, pendingActions.id)).where(and(eq(pendingActions.userId, c.userId), eq(pendingActions.state, 'open')));
    expect(naver!.state).toMatchObject({ provider: 'naver', buttonLabel: '네이버 메일 연결' });
  });
});
