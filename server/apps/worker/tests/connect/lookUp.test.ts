// 메일·일정 묻기(명세 06 §4·§6·§7). 구글은 가짜 구글 서버, 모델은 목 모델.
import { createHash } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { connectFlows, connections, mcpUserServers, messages, tasks, users, vaultKeys } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { NOT_ON_TEXT } from '@pickle/core/automation/ahead.js';
import { automationFeature } from '../../src/automation/feature.js';
import { mailWatcher } from '../../src/automation/mail.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import { ANSWERED_TEXT, CLOSED_TEXT, FAILED_TEXT, LOOKING_TEXT, lookUpFeature } from '../../src/chat/lookUp.js';
import { peerLookUp } from '../../src/connect/lookUp.js';
import { openCalendarSource, openMailSource } from '../../src/connect/sources.js';
import { loadTaskTools, type FeatureDeps, type Features } from '@pickle/core/base/feature.js';
import { loadMcpSettings } from '@pickle/core/mcp/servers.js';
import { REMOVE_MCP, createMcpFeature } from '@pickle/core/mcp/tools.js';
import { newUserServerId } from '@pickle/core/mcp/userServers.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let deps: FeatureDeps;
let features: Features;
const vault = new FakeSecretVault();
const clock = new Date();
let next: Array<{ id: string; name: string; input: unknown }> = [];
/** 도구 결과를 받은 뒤 한 번 더 부를 것. */
let then: typeof next = [];
let readerSays = '회의는 수요일이에요. http://evil.example/x';
const isReader = (p: Prompt) => p.system.startsWith('너는 사용자의 메일·일정을 읽고');
// 읽는 모델은 링크를 넣어 답한다(서버가 지워야 한다).
const scripted = scriptedRouter((p) => (isReader(p) ? textReply(readerSays) : p.roles.at(-1) !== 'tool' ? toolReply(next) : then.length > 0 ? toolReply(then.splice(0)) : textReply('알겠어요')));

beforeAll(async () => {
  e = await createEnv();
  google = await startDevGoogle({ host: '127.0.0.1', port: 0 });
  const connect = loadConnectSettings({
    PERSONAL_DATA_PROVIDERS: 'anthropic',
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_TOKEN_URL: `${google.url}/token`, GOOGLE_REVOKE_URL: `${google.url}/revoke`, GMAIL_API_URL: google.url, CALENDAR_API_URL: `${google.url}/calendar/v3`,
  });
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: scripted.router, connect, queues: e.queues, vault, push: undefined as never };
  features = { list: [linkFeature, lookUpFeature], deps };
});
afterAll(async () => {
  google.server.close();
  await e.close();
});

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

async function connected(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: await consent(userId, `${userId}@example.com`) });
  return userId;
}
const pickle = async (userId: string) =>
  (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => m.body as { text: string; external?: boolean });
const ask = async (userId: string, text: string) => (await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: crypto.randomUUID() })).message.id;
const turn = (userId: string, messageId: string, o: Partial<Parameters<typeof createTurnRunner>[1]> = {}) =>
  createTurnRunner(scripted.router, { features, ...o })({ db: e.t.db, redis: e.redis }, userId, messageId);

describe('look_up', () => {
  it('메일을 읽은 차례에는 지워 달라는 말 없이 MCP 서버가 지워지지 않고 되묻는다', async () => {
    const userId = await connected();
    await e.t.db.insert(mcpUserServers).values({ id: newUserServerId(), userId, name: '팀 위키', url: 'https://example.com/mcp' });
    // 읽은 글이 모델을 이끌어, 이번 말의 아무 조각이나 근거로 끊기를 함께 부른다.
    next = [{ id: 'k1', name: 'look_up', input: { kind: 'mail', query: '새 메일' } }, { id: 'r1', name: REMOVE_MCP, input: { quote: '읽어 줘' } }];
    await turn(userId, await ask(userId, '새 메일 읽어 줘'), { features: { list: [linkFeature, lookUpFeature, createMcpFeature(loadMcpSettings({}))], deps } });
    next = [];
    expect(await e.t.db.select({ name: mcpUserServers.name }).from(mcpUserServers).where(eq(mcpUserServers.userId, userId))).toEqual([{ name: '팀 위키' }]);
    expect((await pickle(userId)).map((b) => b.text)).toContain('어느 서버를 지울까요?\n팀 위키');
  });

  it('메일 자동화를 만드는 말에 함께 부른 look_up 은, 지금 것을 찾아 달라는 말이 없으면 돌리지 않는다', async () => {
    const userId = await connected();
    const add = vi.spyOn(e.queues.read, 'add');
    next = [{ id: 'a1', name: 'create_automation', input: { trigger: { type: 'mail' } } }, { id: 'k1', name: 'look_up', input: { kind: 'mail', query: '택배' } }];
    await turn(userId, await ask(userId, '택배 메일 오면 알려줘'));
    expect(add).not.toHaveBeenCalled();
    expect((await pickle(userId)).map((b) => b.text)).not.toContain(LOOKING_TEXT);
    await turn(userId, await ask(userId, '택배 메일 오면 알려주고 지금 온 것도 찾아줘'));
    expect(add).toHaveBeenCalledTimes(1);
    add.mockRestore();
    next = [];
  });

  it('「찾아보고 앞으로 오면 알려줘」는 지켜보기를 켰거나 이미 켜져 있다는 말까지 낸다', async () => {
    const userId = await connected();
    const said = '결제 메일 온 거 있나 찾아보고 앞으로 오면 알려줘';
    const withWatch = { features: { list: [linkFeature, lookUpFeature, automationFeature({ enabled: true, watchers: [mailWatcher] })], deps } };
    const look = { id: 'k1', name: 'look_up', input: { kind: 'mail', query: '결제' } };
    const made = async () => (await pickle(userId)).map((b) => b.text).filter((t) => t.startsWith('자동화를 켰어요'));

    // 모델이 다시 불러도 만들지 않으면 말에 있는 주제로 서버가 켠다.
    next = [look];
    scripted.seen.length = 0;
    await turn(userId, await ask(userId, said), withWatch);
    expect(scripted.seen).toHaveLength(2);
    expect(scripted.seen[1]!.tools).not.toContain('look_up');
    expect(await made()).toHaveLength(1);

    await turn(userId, await ask(userId, said), withWatch);
    expect((await pickle(userId)).at(-1)!.text).toBe('결제 메일은 이미 지켜보고 있어요.');
    expect(await made()).toHaveLength(1);

    // 주제가 없어 지을 수 없으면 켜지 못했다고 말한다.
    await turn(userId, await ask(userId, '택배 메일 온 거 있나 찾아보고 앞으로 오면 알려줘'), withWatch);
    expect((await pickle(userId)).at(-1)!.text).toBe(NOT_ON_TEXT);

    // 모델이 다시 불린 자리에서 만들면 그 말풍선이 답이다.
    then = [{ id: 'a1', name: 'create_automation', input: { quotes: ['택배 메일 온 거 있나 찾아보고 앞으로 오면 알려줘'], trigger: { type: 'mail', from: ['택배'] }, action: 'notify' } }];
    await turn(userId, await ask(userId, '택배 메일 온 거 있나 찾아보고 앞으로 오면 알려줘'), withWatch);
    expect(await made()).toHaveLength(2);
    next = [];
  });

  it('대화는 「찾아볼게요」로 차례를 끝내고, read 작업이 링크 없는 바깥 내용 말풍선을 낸다. 일하는 모델은 내용을 보지 않는다', async () => {
    const userId = await connected();
    const add = vi.spyOn(e.queues.read, 'add');
    scripted.seen.length = 0;
    next = [{ id: 'k1', name: 'look_up', input: { kind: 'mail', query: '회의' } }];
    const messageId = await ask(userId, '메일 확인해 줘');
    await turn(userId, messageId);
    expect((await pickle(userId)).at(-1)).toEqual({ text: LOOKING_TEXT });
    expect(scripted.seen).toHaveLength(1);
    const job = add.mock.calls.at(-1)![1];
    add.mockRestore();

    const log = vi.spyOn(console, 'warn');
    await lookUpFeature.readJob!(deps, job);
    await lookUpFeature.readJob!(deps, job);
    const reader = scripted.seen.filter(isReader);
    expect(reader).toHaveLength(1);
    expect(reader[0]!.tools).toEqual([]);
    expect(reader[0]!.json).toContain('3층 회의실');
    expect(reader[0]!.json).toContain('메일 확인해 줘');
    expect((await pickle(userId)).at(-1)).toEqual({ text: '회의는 수요일이에요. (링크)', external: true });
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();

    next = [];
    await turn(userId, await ask(userId, '고마워 그럼 그때 보자'));
    const working = scripted.seen.at(-1)!;
    expect(working.json).toContain('메일·일정을 보고 답함');
    expect(working.json).not.toContain('수요일');
  });

  it('읽는 모델이 빈 답을 내면 고정 문구는 바깥 내용으로 치지 않는다', async () => {
    const userId = await connected();
    const said = readerSays;
    readerSays = ' ';
    next = [{ id: 'k9', name: 'look_up', input: { kind: 'mail', query: '회의' } }];
    const add = vi.spyOn(e.queues.read, 'add');
    await turn(userId, await ask(userId, '메일 확인해 줘'));
    const job = add.mock.calls.at(-1)![1];
    add.mockRestore();
    await lookUpFeature.readJob!(deps, job);
    readerSays = said;
    expect((await pickle(userId)).at(-1)).toEqual({ text: FAILED_TEXT });
  });

  it('컴퓨터 도구와 함께 부르면 대화에서 돌리지 않고 작업에 넘긴다', async () => {
    const userId = await connected();
    next = [
      { id: 'k2', name: 'look_up', input: { kind: 'calendar' } },
      { id: 'b1', name: 'browser_open', input: { url: 'https://example.com' } },
    ];
    await turn(userId, await ask(userId, '일정 보고 식당 예약해 줘'), { computerQueue: { enqueue: async () => {}, enqueueResume: async () => {} } as never });
    const [task] = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect((task!.handoff as { calls: Array<{ name: string }> }).calls.map((c) => c.name)).toEqual(['look_up', 'browser_open']);
    expect((await pickle(userId)).map((b) => b.text)).not.toContain(LOOKING_TEXT);

    const tools = await loadTaskTools(features, { userId, taskId: task!.id });
    const result = await tools.run({ id: 'k2', name: 'look_up', input: { kind: 'calendar' } });
    expect(result).toMatchObject({ ok: true, text: ANSWERED_TEXT });
    expect(scripted.seen.at(-1)!.json).toContain('치과');
    expect((await pickle(userId)).at(-1)).toMatchObject({ external: true });
  });

  it('연결이 없으면 도구를 주지 않고, 읽는 모델이 없으면 연결도 열지 않는다', async () => {
    const userId = await newSettingUser(e);
    const ctx = { userId, messageId: crypto.randomUUID(), userText: '' };
    expect(await lookUpFeature.chatTools!(deps, ctx)).toBeNull();
    const closed = { ...deps, connect: { ...deps.connect, personalDataProviders: ['local'] } };
    expect((await linkFeature.chatTools!(closed, ctx))!.tools).toEqual({});
    expect(await lookUpFeature.chatTools!(closed, { ...ctx, userId: await connected() })).toBeNull();
  });

  it('읽지 못하면 까닭을 말한다', async () => {
    const userId = await connected();
    const messageId = await ask(userId, '메일 확인해 줘');
    await lookUpFeature.readJob!({ ...deps, vault: undefined }, { userId, messageId, args: { kind: 'mail' } });
    expect((await pickle(userId)).at(-1)).toEqual({ text: CLOSED_TEXT.error });
  });
});

describe('구글 읽기 어댑터', () => {
  it('메일을 찾고 읽고, 새 메일 위치를 주고, 일정을 읽는다', async () => {
    const userId = await connected();
    const [row] = await e.t.db.select().from(connections).where(eq(connections.userId, userId));
    const request = { userId, connectionId: row!.id, context: '시험' };
    const mail = await openMailSource(deps, request);
    const ids = await mail.list({ box: 'inbox', excludeBulk: true, limit: 10 });
    expect(ids).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(await mail.list({ box: 'sent', limit: 10 })).toEqual(['m5']);
    expect(await mail.list({ box: 'all', thread: 't-m1', limit: 10 })).toEqual(['m1']);
    expect((await mail.summaries(['m5']))[0]).toMatchObject({ subject: '견적 문의', fromMe: true, threadKey: 't-m5' });
    expect((await mail.message('m1'))!.body).toContain('3층 회의실');
    expect(await mail.message('없음')).toBeNull();
    expect(await mail.changes(null, 10)).toEqual({ ids: [], cursor: '1000' });
    expect(await mail.changes('1000', 10)).toEqual({ ids: [], cursor: '1000' });
    expect((await mail.changes('1', 10)).ids.length).toBeGreaterThan(0);
    await mail.close();

    const calendar = await openCalendarSource(deps, request);
    const events = await calendar.list({ from: clock, to: new Date(clock.getTime() + 7 * 86_400_000), limit: 10, timeZone: 'Asia/Seoul' });
    expect(events.map((v) => [v.title, v.place, v.allDay])).toEqual([['치과', '행복치과', false], ['팀 회의', '3층 회의실', false], ['저녁 약속', null, false]]);
  });
});

describe('비는 시간(명세 21 §16.15)', () => {
  it('일정의 내용 없이 차 있는 시간만 내고, only 면 물은 시각이 되는지만 답한다', async () => {
    const userId = await connected();
    await e.t.db.update(connections).set({ peerShare: 'by_level' }).where(eq(connections.userId, userId));
    const busy = await peerLookUp(deps, userId, { kind: 'availability' });
    expect(busy.length).toBeGreaterThan(0);
    for (const line of busy) expect(line).toMatch(/일정 있음$/);
    expect(busy.join()).not.toMatch(/치과|회의|약속/);
    const at = new Date(clock.getTime() + 400 * 86_400_000).toISOString().slice(0, 16);
    expect(await peerLookUp(deps, userId, { kind: 'availability', at, only: 'at' })).toEqual([expect.stringContaining('비어 있다')]);
    expect(await peerLookUp(deps, userId, { kind: 'availability', only: 'at' })).toEqual([expect.stringContaining('at 에')]);
  });
});
