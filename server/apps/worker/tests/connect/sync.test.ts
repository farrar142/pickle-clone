// 첫 읽기·따라잡기·기억(명세 06 §4·§5·§6). 구글은 가짜 구글 서버, 읽는 모델은 dev-llm 의 규칙.
import { createHash } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { connectFlows, connections, contacts, memories, memorySources, messages, pickles, syncJobs, users, vaultKeys } from '@pickle/db';
import { beginTurn, openErrand, postMessage, type PeerDeps } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { memoriesFrom } from '../../../api/src/dev/devLlmSync.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import { MEMORY_MAX, mergeMemories, parseCandidates, textHash } from '../../src/connect/memory.js';
import { runSync, saveBatch, syncFeature, SYNC_SYSTEM } from '../../src/connect/sync.js';
import type { FeatureDeps, Features } from '@pickle/core/base/feature.js';
import { createSpeaker } from '@pickle/core/peer/speaker.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';
import { narrowGrant } from './narrowGrant.js';

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let deps: FeatureDeps;
let features: Features;
const vault = new FakeSecretVault();
let clock = new Date();
const queued: Array<{ userId: string; syncJobId: string; jobId: string }> = [];
/** 다음 읽는 호출의 답. 없으면 dev-llm 규칙. */
let broken: (() => unknown) | null = null;
const isReader = (p: Prompt) => p.system.startsWith(SYNC_SYSTEM.slice(0, 30));
const scripted = scriptedRouter((p) => {
  if (!isReader(p)) return textReply('네');
  if (broken) return broken();
  const prompt = (JSON.parse(p.json) as Array<{ content: Array<{ text?: string }> | string }>)[1]!.content;
  return textReply(JSON.stringify({ memories: memoriesFrom(typeof prompt === 'string' ? prompt : prompt.map((c) => c.text ?? '').join('')) }));
});

beforeAll(async () => {
  e = await createEnv();
  google = await startDevGoogle({ host: '127.0.0.1', port: 0 });
  const connect = loadConnectSettings({
    PERSONAL_DATA_PROVIDERS: 'anthropic',
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_TOKEN_URL: `${google.url}/token`, GOOGLE_REVOKE_URL: `${google.url}/revoke`, GMAIL_API_URL: google.url, CALENDAR_API_URL: `${google.url}/calendar/v3`,
  });
  const sync = { add: async (_n: string, data: { userId: string; syncJobId: string }, o: { jobId: string }) => void queued.push({ ...data, jobId: o.jobId }) };
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: scripted.router, connect, queues: { ...e.queues, sync: sync as never }, vault, push: undefined as never };
  features = { list: [syncFeature], deps };
});
afterAll(async () => {
  google.server.close();
  await e.close();
});

/** 구글 동의를 거쳐 연결(또는 `connectionId` 다시 연결)을 마친다. */
async function link(userId: string, grants: Array<'mail' | 'calendar'>, connectionId?: string): Promise<void> {
  const verifier = `verifier-${userId}`;
  const url = new URL(`${google.url}/o/oauth2/approve`);
  url.search = new URLSearchParams([
    ['redirect_uri', deps.connect.google!.redirectUri], ['state', 's'], ['code_challenge', createHash('sha256').update(verifier).digest('base64url')],
    ['account', `${userId}@example.com`], ['decision', 'allow'], ['grant', 'mail'], ['grant', 'calendar'],
  ]).toString();
  const code = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location')!).searchParams.get('code')!;
  const state = `flow-${crypto.randomUUID()}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), codeVerifier: verifier, appChallenge: 'a', code, connectionId, expiresAt: new Date(clock.getTime() + 600_000) });
  queued.length = 0;
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  if (grants.length < 2) await narrowGrant(e.t.db, userId, grants);
}

async function connected(grants: Array<'mail' | 'calendar'> = ['mail', 'calendar']): Promise<{ userId: string; connectionId: string; syncJobId: string }> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  await link(userId, grants);
  return { userId, connectionId: (await rows(userId))[0]!.id, syncJobId: queued[0]!.syncJobId };
}

const rows = (userId: string) => e.t.db.select().from(connections).where(eq(connections.userId, userId));
const jobs = (connectionId: string) => e.t.db.select().from(syncJobs).where(eq(syncJobs.connectionId, connectionId)).orderBy(asc(syncJobs.createdAt));
const known = (userId: string) => e.t.db.select().from(memories).where(eq(memories.userId, userId));
const said = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
/** 줄 세운 job 을 빌 때까지 돌린다. */
async function drain(): Promise<number> {
  let n = 0;
  for (let job = queued.shift(); job; job = queued.shift(), n += 1) await runSync(deps, job);
  return n;
}

describe('첫 읽기', () => {
  it('묶음마다 job 하나로 읽고, 민감한 메일은 빼고, 거른 기억만 남긴 뒤 한 줄로 알린다', async () => {
    const { userId, connectionId, syncJobId } = await connected();
    scripted.seen.length = 0;
    expect(await drain()).toBe(2); // 메일 한 묶음, 일정 한 묶음

    const calls = scripted.seen.filter(isReader);
    expect(calls).toHaveLength(2);
    expect(calls.flatMap((c) => c.tools)).toEqual([]);
    expect(calls[0]!.json).not.toMatch(/482913|주말 할인|parcel\.example\.com\/track/);
    expect(calls[0]!.json).toContain('견적서를 받을 수 있을까요?');
    expect(calls[1]!.json).toContain('치과');

    const found = await known(userId);
    expect(found.map((m) => m.text)).toEqual(expect.arrayContaining(['김하늘님과 메일을 주고받음', '치과 일정이 있음']));
    expect(found.filter((m) => /evil/.test(m.text))).toEqual([]);
    expect(found.every((m) => m.confirmedAt === null)).toBe(true);
    expect(new Set(found.map((m) => m.source))).toEqual(new Set(['gmail', 'calendar']));

    expect((await jobs(connectionId))[0]).toMatchObject({ id: syncJobId, status: 'done', pendingIds: null, done: 8, total: 8 });
    expect((await said(userId)).at(-1)).toContain(`${found.length}개`);
    const [conn] = await rows(userId);
    expect(conn!.nextSyncAt!.getTime()).toBeGreaterThan(clock.getTime());
    expect(conn!.cursors).toEqual({ mail: '1000', read: { mail: true, calendar: true }, greet: { mail: true, calendar: true } });

    // 새벽이 되면 따라잡기가 한 번 돈다.
    clock = new Date(conn!.nextSyncAt!.getTime() + 1);
    scripted.seen.length = 0;
    await syncFeature.sweep!(deps);
    await syncFeature.sweep!(deps);
    await drain();
    expect((await jobs(connectionId)).map((j) => [j.kind, j.status])).toEqual([['first', 'done'], ['catchup', 'done']]);
    // 새 메일이 없어 일정만 다시 읽고, 같은 글은 늘지 않는다.
    expect(scripted.seen.filter(isReader)).toHaveLength(1);
    expect(await known(userId)).toHaveLength(found.length);
    clock = new Date();
  });

  it('모델이 죽으면 멈췄다가 때가 되면 끊긴 자리에서 잇고, 7일이 지나면 읽은 데까지로 끝낸다', async () => {
    const { connectionId } = await connected();
    broken = () => new Error('down');
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await drain();
    expect((await jobs(connectionId))[0]).toMatchObject({ status: 'stopped', done: 0 });
    await syncFeature.sweep!(deps);
    expect(queued.filter((q) => q.jobId.includes('-r'))).toEqual([]);

    clock = new Date(clock.getTime() + 6 * 60_000);
    await syncFeature.sweep!(deps);
    const retry = queued.find((q) => q.jobId.endsWith('-r1'))!;
    broken = null;
    queued.length = 0;
    await runSync(deps, retry); // 메일 묶음
    expect((await jobs(connectionId))[0]).toMatchObject({ status: 'reading', done: 5, total: 8 });

    broken = () => new Error('down');
    await drain();
    clock = new Date(clock.getTime() + 7 * 24 * 3_600_000);
    await syncFeature.sweep!(deps);
    expect((await jobs(connectionId))[0]).toMatchObject({ status: 'done', done: 5, pendingIds: null });
    broken = null;
    log.mockRestore();
    clock = new Date();
  });

  it('꼴이 틀린 답이 세 번이면 그 묶음만 건너뛴다', async () => {
    const { userId, connectionId } = await connected();
    let n = 0;
    broken = () => (++n <= 3 ? textReply('모르겠어요') : textReply('{"memories":[]}'));
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await drain();
    expect((await jobs(connectionId))[0]).toMatchObject({ status: 'done', done: 8, failures: 0 });
    expect(n).toBe(4);
    expect(await known(userId)).toEqual([]);
    broken = null;
    log.mockRestore();
  });

  it('끊는 중이거나 그만둔 읽기의 묶음 저장은 거절한다', async () => {
    const { userId, connectionId, syncJobId } = await connected();
    await e.t.db.update(syncJobs).set({ status: 'reading' }).where(eq(syncJobs.id, syncJobId));
    const batch = {
      userId, connectionId, syncJobId, kind: 'mail' as const, size: 1, source: 'gmail' as const, shown: [], now: clock,
      plan: { mail: [], events: [], cursor: null, calls: 1 }, candidates: [{ kind: 'interest' as const, text: '달리기를 좋아함', expiresAt: null }],
    };
    await e.t.db.update(connections).set({ status: 'disconnecting' }).where(eq(connections.id, connectionId));
    expect(await saveBatch(deps, batch)).toBe(false);
    await e.t.db.update(connections).set({ status: 'connected' }).where(eq(connections.id, connectionId));
    await e.t.db.update(syncJobs).set({ status: 'cancelled' }).where(eq(syncJobs.id, syncJobId));
    expect(await saveBatch(deps, batch)).toBe(false);
    expect(await known(userId)).toEqual([]);
  });
});

describe('뒤늦게 허락한 몫', () => {
  it('일정만 읽은 뒤 메일을 허락하면 메일만 첫 읽기를 하고, 시작과 끝을 말한다', async () => {
    const { userId, connectionId } = await connected(['calendar']);
    await drain();
    const events = await known(userId);
    expect(events.length).toBeGreaterThan(0);

    scripted.seen.length = 0;
    await link(userId, ['mail', 'calendar'], connectionId);
    expect((await said(userId)).at(-1)).toContain('메일을 읽고 있어요');
    await drain();

    expect(scripted.seen.filter(isReader)).toHaveLength(1);
    const mail = (await known(userId)).filter((m) => m.source === 'gmail');
    expect(mail.length).toBeGreaterThan(0);
    expect(await known(userId)).toHaveLength(events.length + mail.length);
    expect((await said(userId)).at(-1)).toBe(`메일을 읽었어요. 알게 된 것 ${mail.length}개는 「피클이 아는 것」에서 확인해 주세요.`);

    // 다 읽은 뒤의 다시 연결은 다시 읽지 않는다.
    const before = await jobs(connectionId);
    await link(userId, ['mail', 'calendar'], connectionId);
    expect(queued).toEqual([]);
    expect(await jobs(connectionId)).toHaveLength(before.length);
    expect((await said(userId)).at(-1)).not.toContain('읽고 있어요');
  });

  it('끊긴 읽기가 있으면 그 자리에서 잇고, 새로 허락한 몫은 그 뒤에 읽는다', async () => {
    const { userId, connectionId, syncJobId } = await connected(['calendar']);
    broken = () => new Error('down');
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await drain();
    broken = null;
    log.mockRestore();

    await link(userId, ['mail', 'calendar'], connectionId);
    expect(queued.map((q) => q.syncJobId)).toEqual([syncJobId]);
    await drain();
    expect((await jobs(connectionId)).map((j) => j.status)).toEqual(['done', 'done']);
    expect(new Set((await known(userId)).map((m) => m.source))).toEqual(new Set(['calendar', 'gmail']));
    expect((await said(userId)).slice(-2).map((t) => t.split(' ')[0])).toEqual(['일정을', '메일을']);
  });
});

describe('기억', () => {
  it('뽑을 때 분류를 매기고 본 연결을 모두 남긴다. 분류 없는 옛 줄은 다시 봐도 그대로다', async () => {
    const { userId, connectionId } = await connected();
    const [other] = await e.t.db.insert(connections).values({ userId, provider: 'naver', accountEmail: 'o@example.test', accountKey: `other-${userId}` }).returning({ id: connections.id });
    const merge = (from: string, text: string, category: string | null, o: { shown?: string[]; same?: number } = {}) =>
      e.t.db.transaction((tx) =>
        mergeMemories(tx, { userId, connectionId: from, source: 'gmail', shown: o.shown ?? [], now: clock, candidates: parseCandidates({ memories: [{ kind: 'interest', text, category, same: o.same }] }, clock)! }),
      );
    const row = async (text: string) => (await known(userId)).find((m) => m.text === text)!;
    const sources = async (id: string) => (await e.t.db.select().from(memorySources).where(eq(memorySources.memoryId, id))).map((r) => r.connectionId).sort();

    await e.t.db.insert(memories).values({ userId, kind: 'interest', source: 'gmail', text: '옛 줄', textHash: textHash('옛 줄'), connectionId: other!.id });
    await merge(connectionId, '옛 줄', 'general');
    expect((await row('옛 줄')).category).toBeNull();
    expect(await sources((await row('옛 줄')).id)).toEqual([connectionId, other!.id].sort());

    await merge(connectionId, '등산을 좋아함', 'hobby');
    await merge(connectionId, '없는 분류', 'secret');
    expect((await row('등산을 좋아함')).category).toBe('hobby');
    expect((await row('없는 분류')).category).toBeNull();
    // 다시 볼 때는 더 좁은 분류를 따른다.
    await merge(other!.id, '등산을 좋아함', 'health');
    await merge(connectionId, '등산을 좋아함', 'general');
    expect((await row('등산을 좋아함')).category).toBe('health');

    const target = (await row('등산을 좋아함')).id;
    await merge(connectionId, '주말마다 등산을 함', 'hobby', { shown: [target], same: 1 });
    expect(await sources((await row('주말마다 등산을 함')).id)).toEqual([connectionId, other!.id].sort());
    expect((await row('주말마다 등산을 함')).category).toBe('health');
  });

  it('지운 글은 다시 뽑지 않고, 합쳐 글이 바뀌면 다시 확인 전이며, 100개를 넘으면 오래된 확인 전부터 지운다', async () => {
    const { userId, connectionId } = await connected();
    const merge = (texts: string[], o: { shown?: string[]; same?: number; at?: number } = {}) =>
      e.t.db.transaction((tx) =>
        mergeMemories(tx, { userId, connectionId, source: 'gmail', shown: o.shown ?? [], now: new Date(clock.getTime() + (o.at ?? 0)), candidates: texts.map((text) => ({ kind: 'interest', text, expiresAt: null, ...(o.same ? { same: o.same } : {}) })) }),
      );
    await merge(['지운 것', '확인한 것', '바뀔 것']);
    const id = async (text: string) => (await known(userId)).find((m) => m.text === text)!.id;
    await e.t.db.update(memories).set({ deletedAt: clock, text: '' }).where(eq(memories.id, await id('지운 것')));
    await e.t.db.update(memories).set({ confirmedAt: clock }).where(and(eq(memories.userId, userId), eq(memories.text, '확인한 것')));
    const target = await id('바뀔 것');
    await e.t.db.update(memories).set({ confirmedAt: clock }).where(eq(memories.id, target));

    await merge(['지운  것']);
    await merge(['바뀐 것'], { shown: [target], same: 1 });
    expect((await known(userId)).filter((m) => !m.deletedAt).map((m) => m.text).sort()).toEqual(['바뀐 것', '확인한 것']);
    // 글이 바뀐 것은 새 id 의 확인 전 행이다.
    expect((await known(userId)).find((m) => m.text === '바뀐 것')).toMatchObject({ confirmedAt: null });
    expect((await known(userId)).some((m) => m.id === target)).toBe(false);

    await merge(Array.from({ length: MEMORY_MAX }, (_, n) => `새 것 ${n}`), { at: 1000 });
    const live = (await known(userId)).filter((m) => !m.deletedAt);
    expect(live).toHaveLength(MEMORY_MAX);
    expect(live.map((m) => m.text)).toContain('확인한 것');
    expect(live.map((m) => m.text)).not.toContain('바뀐 것');
  });

  it('확인한 기억만 일하는 모델에 「」 자료로 들어가고, 다른 피클과의 대화에는 없다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    const row = { userId, kind: 'interest', source: 'gmail' };
    await e.t.db.insert(memories).values([
      { ...row, text: '「확인」한 취미', textHash: 'a', confirmedAt: clock },
      { ...row, text: '확인 안 한 취미', textHash: 'b' },
    ]);
    scripted.seen.length = 0;
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '안녕' }, clientId: 'm1' });
    await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, message.id);
    expect(scripted.seen[0]!.system).toContain('「『확인』한 취미」');
    expect(scripted.seen[0]!.system).not.toContain('확인 안 한 취미');

    const other = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done', name: '민수' }).where(eq(users.id, other));
    await e.t.db.insert(pickles).values({ userId: other, name: '민수피클' }).onConflictDoNothing();
    await e.t.db.insert(contacts).values([{ userId: other, peerUserId: userId, alias: '지은' }, { userId, peerUserId: other, alias: '민수', level: 'all' }]);
    const peer: PeerDeps = { db: e.t.db, redis: e.redis, now: () => clock, transport: { deliver: async () => {} }, tasks: { create: async () => {}, cancel: async () => {} } };
    // 기억의 주인(userId)이 말하는 쪽이 되는 차례까지 간다.
    const opened = await openErrand(peer, { requesterId: userId, responderId: other, quote: '민수한테 저녁 되는지 물어봐' });
    if (!opened.ok) throw new Error(opened.reason);
    const speaking = scriptedRouter(() => toolReply([{ id: 'c', name: 'reply', input: { text: '저녁 되세요?' } }]), () => JSON.stringify({ blocked: 'none' }));
    await createSpeaker({ db: e.t.db, redis: e.redis, router: speaking.router, log: () => {} }).speak((await beginTurn(peer, opened.errandId))!, clock);
    expect(speaking.seen[0]!.json).not.toContain('취미');
  });
});
