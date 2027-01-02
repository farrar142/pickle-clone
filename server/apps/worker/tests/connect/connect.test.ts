// 구글 연결의 worker 쪽: 교환·보관·끊기·다시 연결 필요(명세 06 §4·§5). 구글은 가짜 구글 서버, 비밀 보관은 가짜.
import { createHash } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, connectFlows, connections, events, facts, memories, memorySources, messages, pendingActions, schedules, syncJobs, vaultKeys } from '@pickle/db';
import { createAutomation, listAutomations, postMessage, updateAutomation } from '@pickle/events';
import { loadConnectSettings, type AutomationTrigger } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { automationChatTools } from '@pickle/core/automation/tools.js';
import { ConnectionClosed, openOAuth } from '@pickle/core/connect/google.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import { mergeMemories } from '../../src/connect/memory.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { NO_MARKS } from '@pickle/core/base/marks.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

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
    expect(await openOAuth(deps, { userId, connectionId: row!.id, context: '시험' })).toBeTypeOf('function');
  });

  it('요청한 권한을 모두 허용하지 않으면 연결하지 않고 회수한다', async () => {
    const userId = await newUser();
    await complete(userId, await consent(userId, 'b@example.com', { grant: ['calendar'] }));
    expect(await rows(userId)).toEqual([]);
    expect(await failedReason(userId)).toEqual({ provider: 'google', reason: 'no_scope' });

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
    const open = () => openOAuth(deps, { userId, connectionId: id, context: '시험' });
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
    await expect(openOAuth(deps, { userId, connectionId: id, context: '시험' })).rejects.toMatchObject({ reason: 'locked' });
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

  it('「말하지 않음」 연결을 끊어도 거기서도 본 기억은 말할 수 있게 되지 않는다', async () => {
    const c = await closing('m@example.com', false);
    const [open] = await e.t.db.insert(connections).values({ userId: c.userId, provider: 'naver', accountEmail: 'n@example.test', accountKey: `open-${c.userId}`, peerShare: 'by_level' }).returning({ id: connections.id });
    const [both] = await e.t.db.insert(memories).values({ userId: c.userId, kind: 'interest', source: 'naver', text: '두 곳', textHash: 'both', category: 'general', connectionId: open!.id }).returning({ id: memories.id });
    await e.t.db.insert(memorySources).values([{ memoryId: both!.id, connectionId: c.id }, { memoryId: both!.id, connectionId: open!.id }]);
    await run(c, false);
    expect((await e.t.db.select().from(memories).where(eq(memories.id, both!.id)))[0]!.category).toBeNull();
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

  /** 첫 읽기가 남기는 것과 같은 길로 기억을 만든다. */
  const read = (c: { userId: string; id: string }, source: 'gmail' | 'calendar' | 'naver', text: string) =>
    e.t.db.transaction((tx) => mergeMemories(tx, { userId: c.userId, connectionId: c.id, source, candidates: [{ kind: 'interest', text, expiresAt: null }], shown: [], now: clock }));
  const cut = async (c: { userId: string; id: string }, deleteMemories: boolean) => {
    await e.t.db.update(connections).set({ status: 'disconnecting' }).where(eq(connections.id, c.id));
    await run(c, deleteMemories);
  };
  const left = async (userId: string) => (await e.t.db.select({ text: memories.text }).from(memories).where(eq(memories.userId, userId))).map((m) => m.text).sort();

  it('앞 연결에서 생긴 기억도, 다시 연결해 지우며 끊으면 지운다. 다른 제공자의 것과 「사실」은 남는다', async () => {
    const first = await connected('orphan@example.com');
    const { userId } = first;
    await read(first, 'gmail', '아침에 운동한다');
    await read(first, 'calendar', '금요일마다 회의가 있다');
    await read(first, 'naver', '네이버에서 안 것');
    await e.t.db.update(memories).set({ connectionId: null }).where(and(eq(memories.userId, userId), eq(memories.source, 'naver')));
    await e.t.db.insert(facts).values({ userId, text: '땅콩 알레르기', category: 'other', minLevel: 'all' } as typeof facts.$inferInsert);
    await cut(first, false);
    await complete(userId, await consent(userId, 'orphan@example.com'));
    await cut({ userId, id: (await rows(userId))[0]!.id }, true);
    expect(await left(userId)).toEqual(['네이버에서 안 것']);
    expect(await e.t.db.select().from(facts).where(eq(facts.userId, userId))).toHaveLength(1);
  });

  it('같은 제공자의 다른 연결이 남으면 주인 없는 기억과 그 연결의 기억은 두고, 마지막을 지우며 끊을 때 지운다', async () => {
    const first = await connected('left@example.com');
    const { userId } = first;
    await read(first, 'gmail', '앞 계정에서 안 것');
    await cut(first, false);
    await complete(userId, await consent(userId, 'left1@example.com'));
    await complete(userId, await consent(userId, 'left2@example.com'));
    const [a, b] = (await rows(userId)).map((r) => ({ userId, id: r.id }));
    await read(a!, 'gmail', '첫째 계정에서 안 것');
    await read(b!, 'gmail', '둘째 계정에서 안 것');
    await cut(a!, true);
    expect(await left(userId)).toEqual(['둘째 계정에서 안 것', '앞 계정에서 안 것']);
    await cut(b!, true);
    expect(await left(userId)).toEqual([]);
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

  it('서비스 이름으로 부른 카드는 그 제공자의 계정이 이미 있어도 띄운다(명세 23 §3)', async () => {
    const c = await connected('second@example.com');
    expect(await linkFeature.accountCard!(deps, { userId: c.userId, messageId: crypto.randomUUID(), provider: 'google' })).toBe(true);
    const [card] = await e.t.db.select({ state: cards.state }).from(cards).innerJoin(pendingActions, eq(cards.actionId, pendingActions.id)).where(and(eq(pendingActions.userId, c.userId), eq(pendingActions.state, 'open')));
    expect(card!.state).toMatchObject({ provider: 'google', status: 'open' });
  });
});

describe('자동화와 연결', () => {
  const trigger = { type: 'mail' as const, from: [] };
  const bodies = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.kind, 'text'), eq(messages.role, 'pickle'))).orderBy(messages.seq)).map((m) => (m.body as { text: string }).text);
  const list = (userId: string) => listAutomations(e.t.db, userId);
  /** 연결이 없는 채로 채팅에서 부탁해 연결 카드를 띄운다. */
  async function ask(userId: string, words: string, input: Record<string, unknown>): Promise<void> {
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: words } });
    const chat = (await automationChatTools(deps, { userId, messageId: message.id, userText: words, marks: NO_MARKS }, ['cycle', 'mail', 'calendar']))!;
    const [out] = await chat.run([{ id: 'c1', name: 'create_automation', input: { quotes: [words], ...input } }]);
    expect(out).toMatchObject({ endsTurn: true });
  }
  const mailAsk = (userId: string) => ask(userId, '새 메일이 오면 알려 줘', { trigger, action: 'notify' });

  it('연결 전에 한 부탁은 그 카드로 연결을 마치면 한 번만 만든다', async () => {
    const userId = await newUser();
    await mailAsk(userId);
    expect(await list(userId)).toEqual([]);
    await complete(userId, await consent(userId, 'auto1@example.com'));
    expect(await list(userId)).toMatchObject([{ instruction: '새 메일이 오면 알려 줘', state: 'on' }]);
    const said = await bodies(userId);
    expect(said).toHaveLength(2);
    expect(said[1]).toMatch(/^자동화를 켰어요: 새 메일 · /);
    await complete(userId, await consent(userId, 'auto1@example.com', { connectionId: (await rows(userId))[0]!.id }));
    expect(await list(userId)).toHaveLength(1);
  });

  it('열린 연결 카드가 있으면 새 카드를 만들지 않고 부탁을 모두 맡긴다', async () => {
    const userId = await newUser();
    await mailAsk(userId);
    await ask(userId, '김부장 메일이 오면 알려 줘', { trigger: { type: 'mail', from: ['김부장'] }, action: 'notify' });
    const open = await e.t.db.select().from(cards).innerJoin(pendingActions, eq(cards.actionId, pendingActions.id)).where(eq(pendingActions.userId, userId));
    expect(open).toHaveLength(1);
    expect((await bodies(userId)).at(-1)).toContain('위 연결 카드');
    await complete(userId, await consent(userId, 'auto2@example.com'));
    expect((await list(userId)).map((a) => a.instruction).sort()).toEqual(['김부장 메일이 오면 알려 줘', '새 메일이 오면 알려 줘']);
  });

  it('닫은 카드와 하루가 지난 카드의 부탁은 버린다', async () => {
    const closed = await newUser();
    const late = await newUser();
    await mailAsk(closed);
    await mailAsk(late);
    await e.t.db.update(pendingActions).set({ state: 'dismissed' }).where(eq(pendingActions.userId, closed));
    const before = clock;
    clock = new Date(before.getTime() + 24 * 60 * 60_000 + 1);
    await linkFeature.sweep!(deps);
    const payloads = await e.t.db.select({ payload: pendingActions.payload }).from(pendingActions).where(inArray(pendingActions.userId, [closed, late]));
    expect(payloads.map((p) => p.payload)).toEqual([{ provider: 'google' }, { provider: 'google' }]);
    await complete(late, await consent(late, 'auto2@example.com'));
    clock = before;
    await complete(closed, await consent(closed, 'auto3@example.com'));
    expect([...(await list(late)), ...(await list(closed))]).toEqual([]);
  });

  it('필요한 읽기에 동의하지 않았으면 연결되지 않아 자동화도 만들지 않는다', async () => {
    const userId = await newUser();
    await mailAsk(userId);
    await complete(userId, await consent(userId, 'auto4@example.com', { grant: ['calendar'] }));
    expect(await list(userId)).toEqual([]);
    expect((await bodies(userId)).at(-1)).toBe('요청한 권한을 모두 허용하지 않아 연결하지 않았어요.');
  });

  it('끊는 순간 필요한 자동화가 멈추고, 연결이 없으면 다시 켜지 않는다', async () => {
    const userId = await newUser();
    await complete(userId, await consent(userId, 'auto5@example.com'));
    const id = (await rows(userId))[0]!.id;
    const make = (t: AutomationTrigger) => createAutomation(e.t.db, e.redis, { userId, title: '할 일', instruction: '할 일', trigger: t, action: 'notify', options: { repeat: 'every', ringAtNight: false } }, clock);
    const mail = await make(trigger);
    const cycle = await make({ type: 'cycle', every: 'hours', hours: 4 });
    await e.t.db.update(connections).set({ status: 'disconnecting' }).where(eq(connections.id, id));
    await linkFeature.connectJobs!.disconnect!(deps, { kind: 'disconnect', userId, connectionId: id, deleteMemories: false });
    const paused = (await list(userId)).find((a) => a.id === mail.id)!;
    expect(paused).toMatchObject({ state: 'paused', pausedReason: 'disconnected' });
    expect((await list(userId)).find((a) => a.id === cycle.id)).toMatchObject({ state: 'on' });
    await expect(updateAutomation(e.t.db, e.redis, { userId, id: mail.id, state: 'on' }, clock)).rejects.toMatchObject({ code: 'disconnected' });

    const words = `「할 일」 자동화 다시 켜`;
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: words } });
    const chat = (await automationChatTools(deps, { userId, messageId: message.id, userText: words, marks: NO_MARKS }, ['cycle', 'mail']))!;
    const [out] = await chat.run([{ id: 'c1', name: 'update_automation', input: { id: mail.id, quote: words, state: 'on' } }]);
    expect(out).toMatchObject({ ok: false, endsTurn: true });
    expect((await bodies(userId)).at(-1)).toBe('다시 켜지 못했어요. 연결이 없어요. 「연결된 앱 및 서비스」에서 연결한 뒤 다시 켜 주세요.');
    expect((await list(userId)).find((a) => a.id === mail.id)).toMatchObject({ state: 'paused' });
  });
});
