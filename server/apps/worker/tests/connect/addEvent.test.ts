// 일정 추가와 승인(명세 06 §4·§11). 구글은 가짜 구글 서버, 모델은 목 모델.
import { createHash } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cards, connectFlows, connections, messages, pendingActions, scheduleRuns, schedules, tasks, users, vaultKeys } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { loadConnectSettings, type CalendarAddCardState } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { addEventFeature, DISCONNECTED_TEXT, DONE_TEXT, EXPIRED_TEXT, LOCKED_TEXT, parseEvent, RETRY_APPROVED_MS, RETRY_LABEL, whenText } from '../../src/connect/addEvent.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import { lookUpFeature } from '../../src/chat/lookUp.js';
import type { FeatureDeps, Features } from '@pickle/core/base/feature.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let deps: FeatureDeps;
let features: Features;
const vault = new FakeSecretVault();
let clock = new Date('2026-12-23T03:00:00Z');
let next: Array<{ id: string; name: string; input: unknown }> = [];
let extracted = '{}';
const isReader = (p: Prompt) => p.system.startsWith('너는 사용자의 메일에서 캘린더에 넣을 일정');
const scripted = scriptedRouter((p) => (isReader(p) ? textReply(extracted) : p.roles.at(-1) === 'tool' ? textReply('알겠어요') : toolReply(next)));

beforeAll(async () => {
  e = await createEnv();
  google = await startDevGoogle({ host: '127.0.0.1', port: 0 });
  const connect = loadConnectSettings({
    PERSONAL_DATA_PROVIDERS: 'anthropic',
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_TOKEN_URL: `${google.url}/token`, GOOGLE_REVOKE_URL: `${google.url}/revoke`, GMAIL_API_URL: google.url, CALENDAR_API_URL: `${google.url}/calendar/v3`,
  });
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: scripted.router, connect, queues: e.queues, vault, push: undefined as never };
  features = { list: [linkFeature, lookUpFeature, addEventFeature], deps };
});
afterAll(async () => {
  google.server.close();
  await e.close();
});

async function connected(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  const verifier = `verifier-${Math.random()}`;
  const url = new URL(`${google.url}/o/oauth2/approve`);
  url.search = new URLSearchParams([
    ['redirect_uri', deps.connect.google!.redirectUri], ['state', 's'], ['code_challenge', createHash('sha256').update(verifier).digest('base64url')],
    ['account', `${userId}@example.com`], ['decision', 'allow'], ['grant', 'mail'], ['grant', 'calendar'],
  ]).toString();
  const res = await fetch(url, { redirect: 'manual' });
  const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
  const state = `flow-${Math.random()}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), codeVerifier: verifier, appChallenge: 'a', code, expiresAt: new Date(clock.getTime() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  return userId;
}

const ask = async (userId: string, text: string) => (await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: crypto.randomUUID() })).message.id;
const turn = (userId: string, messageId: string) => createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, messageId);
const dentist = { quote: '치과 넣어', title: '치과', start: '2026-12-24T15:00' };
async function say(userId: string, input: unknown = dentist, text = '일정에 치과 넣어 줘') {
  next = [{ id: crypto.randomUUID(), name: 'add_event', input }];
  await turn(userId, await ask(userId, text));
}
const actions = (userId: string) => e.t.db.select().from(pendingActions).where(eq(pendingActions.userId, userId));
const card = async (userId: string) => (await e.t.db.select().from(cards).where(eq(cards.userId, userId))).find((c) => c.bundleRef === 'calendar-add-card@2')!.state as CalendarAddCardState;
const added = async (userId: string) =>
  ((await (await fetch(`${google.url}/__dev/events`)).json()) as { events: Array<Record<string, unknown>> }).events.filter((v) => v.account === `${userId}@example.com`);
const bubbles = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => (m.body as { text?: string }).text);
/** api 의 승인이 하는 일. */
const approve = async (userId: string) => {
  const [a] = await actions(userId);
  await e.t.db.update(pendingActions).set({ state: 'approved', version: a!.version + 1, payload: { ...(a!.payload as object), approvedAt: clock.toISOString() } }).where(eq(pendingActions.id, a!.id));
  return a!.id;
};
const run = (userId: string, actionId: string, d: FeatureDeps = deps) => addEventFeature.connectJobs!.calendar_add!(d, { kind: 'calendar_add', userId, actionId });

describe('일정 꼴', () => {
  it('없는 날짜는 버리고, 끝이 없거나 어긋나면 한 시간·그날, 제목 40자·장소 30자로 자른다', () => {
    expect(parseEvent({ title: '치과', start: '2026-02-30T10:00' })).toBeNull();
    expect(parseEvent({ title: ' ', start: '2026-12-24' })).toBeNull();
    expect(parseEvent({ title: '치과', start: '2026-12-31T23:30', end: '2026-12-31T23:00' })).toMatchObject({ end: '2027-01-01T00:30', place: null });
    expect(parseEvent({ title: '휴가', start: '2026-12-24', end: '2026-12-24T10:00' })).toMatchObject({ end: '2026-12-24' });
    const long = parseEvent({ title: '가'.repeat(50), start: '2026-12-24', place: '나\n'.repeat(40) })!;
    expect([[...long.title].length, [...long.place!].length]).toEqual([40, 30]);
    expect(whenText({ title: 't', start: '2026-12-24T15:00', end: '2026-12-24T16:00', place: null }, 2026)).toBe('12월 24일 (목) 15:00 ~ 16:00');
    expect(whenText({ title: 't', start: '2027-01-02', end: '2027-01-02', place: null }, 2026)).toBe('2027년 1월 2일 (토) 종일');
  });
});

describe('add_event', () => {
  it('quote 가 사용자의 말에 없으면 만들지 않는다. 있으면 묻는 카드만 띄우고, 「응」으로도 들어가지 않는다', async () => {
    const userId = await connected();
    await say(userId, { ...dentist, quote: '메일에 적힌 대로 넣어' });
    expect(await actions(userId)).toEqual([]);

    await say(userId);
    expect((await actions(userId)).map((a) => [a.kind, a.state])).toEqual([['calendar_add', 'open']]);
    expect(await card(userId)).toMatchObject({ source: null, status: 'open', rows: [{ label: '제목', value: '치과' }, { label: '시각', value: '12월 24일 (목) 15:00 ~ 16:00' }] });
    next = [];
    await turn(userId, await ask(userId, '응'));
    expect((await actions(userId))[0]!.state).toBe('open');
    expect(await added(userId)).toEqual([]);

    // 같은 일정을 다시 말해도 열린 카드는 하나다.
    await say(userId);
    expect(await actions(userId)).toHaveLength(1);
  });

  it('승인한 것만 한 번 넣는다', async () => {
    const userId = await connected();
    await say(userId);
    const [a] = await actions(userId);
    await run(userId, a!.id);
    expect(await added(userId)).toEqual([]);

    await approve(userId);
    await run(userId, a!.id);
    await run(userId, a!.id);
    expect(await added(userId)).toMatchObject([{ summary: '치과', start: { dateTime: '2026-12-24T15:00:00', timeZone: 'Asia/Seoul' } }]);
    expect(await card(userId)).toMatchObject({ status: 'done', statusText: DONE_TEXT });
    // 구글에 들어간 뒤 결과를 못 적고 다시 돌아도 한 건이다.
    await approve(userId);
    await run(userId, a!.id);
    expect(await added(userId)).toHaveLength(1);
    expect((await card(userId)).status).toBe('done');
  });

  it('접근이 꺼져 있으면 실패로 두고 다시 누를 수 있다. 잃은 job 은 정리가 다시 넣는다', async () => {
    const userId = await connected();
    await say(userId, { quote: '치과 넣어', title: '치과', start: '2026-12-25' });
    const id = await approve(userId);
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    vault.off.add(userId);
    await run(userId, id);
    expect(await card(userId)).toMatchObject({ status: 'failed', statusText: LOCKED_TEXT, approveLabel: RETRY_LABEL });
    vault.off.delete(userId);

    await approve(userId);
    const add = vi.spyOn(e.queues.connect, 'add');
    await addEventFeature.sweep!(deps);
    expect(add.mock.calls.filter((c) => (c[1] as { actionId?: string }).actionId === id)).toEqual([]);
    clock = new Date(clock.getTime() + RETRY_APPROVED_MS);
    await addEventFeature.sweep!(deps);
    expect(add.mock.calls.map((c) => (c[1] as { actionId?: string }).actionId)).toContain(id);
    add.mockRestore();
    await run(userId, id);
    expect(await added(userId)).toMatchObject([{ start: { date: '2026-12-25' }, end: { date: '2026-12-26' } }]);
  });

  it('24시간이 지나면 닫는다', async () => {
    const userId = await connected();
    await say(userId);
    clock = new Date(clock.getTime() + 24 * 60 * 60_000 + 1);
    await addEventFeature.sweep!(deps);
    expect((await actions(userId))[0]!.state).toBe('expired');
    expect(await card(userId)).toMatchObject({ status: 'expired', statusText: EXPIRED_TEXT });
    clock = new Date('2026-12-23T03:00:00Z');
  });

  it('닫힌 지 30일이 지난 카드의 값은 비우고 행은 남긴다', async () => {
    const userId = await connected();
    await say(userId);
    const actionId = await approve(userId);
    await run(userId, actionId);
    const open = await connected();
    await say(open);
    const start = clock;
    try {
      clock = new Date(start.getTime() + 30 * 24 * 3600_000);
      await addEventFeature.sweep!(deps);
      expect((await actions(userId))[0]!.payload).not.toEqual({});
      clock = new Date(start.getTime() + 31 * 24 * 3600_000 + 1);
      await addEventFeature.sweep!(deps);
      const [done] = await actions(userId);
      expect([done!.state, done!.payload]).toEqual(['done', {}]);
      // 시간이 지나 닫은 것도 비운다.
      const [expired] = await actions(open);
      expect([expired!.state, expired!.payload]).toEqual(['expired', {}]);
    } finally {
      clock = start;
    }
  });

  it('승인한 뒤 끊기와 겹치면 넣지 않고 값을 지운다', async () => {
    const userId = await connected();
    await say(userId);
    const id = await approve(userId);
    await e.t.db.update(connections).set({ status: 'disconnecting' }).where(eq(connections.userId, userId));
    await run(userId, id);
    expect((await actions(userId))[0]).toMatchObject({ state: 'expired', payload: {} });
    expect(await card(userId)).toMatchObject({ status: 'expired', statusText: DISCONNECTED_TEXT, rows: [], source: null });
    expect(await added(userId)).toEqual([]);
  });

  it('예약 실행은 지시문에서 quote 를 찾는다', async () => {
    const userId = await connected();
    const [schedule] = await e.t.db.insert(schedules).values({ userId, kind: 'task', madeBy: 'user', title: '치과', instruction: '일정에 치과 넣어 줘', rule: {} }).returning();
    const [runRow] = await e.t.db.insert(scheduleRuns).values({ scheduleId: schedule!.id, slot: clock }).returning();
    const [task] = await e.t.db.insert(tasks).values({ userId, title: '치과', scheduleRunId: runRow!.id, handoff: { messages: [{ role: 'user', content: '일정에 치과 넣어 줘' }] } } as never).returning();
    const tools = (await addEventFeature.taskTools!(deps, { userId, taskId: task!.id }))!;
    expect(await tools.run({ id: 't1', name: 'add_event', input: { ...dentist, quote: '없는 말' } })).toMatchObject({ ok: false });
    expect(await tools.run({ id: 't2', name: 'add_event', input: dentist })).toMatchObject({ ok: true });
    expect((await actions(userId))[0]).toMatchObject({ taskId: task!.id });
  });

  it('연결이 없으면 도구를 주지 않는다', async () => {
    const userId = await newSettingUser(e);
    expect(await addEventFeature.chatTools!(deps, { userId, messageId: crypto.randomUUID(), userText: '' })).toBeNull();
  });
});

describe('메일에서 뽑은 일정', () => {
  async function fromMail(userId: string, reply: string) {
    extracted = reply;
    const messageId = await ask(userId, '그 예약 메일 일정에 넣어 줘');
    await lookUpFeature.readJob!(deps, { userId, messageId, args: { kind: 'mail', purpose: 'add_event' } });
  }

  it('읽는 모델이 낸 값을 정해진 꼴로 자르고 가려 출처와 함께 묻는다. 넣지는 않는다', async () => {
    const userId = await connected();
    scripted.seen.length = 0;
    await fromMail(userId, JSON.stringify({ mail: 1, title: `회의 http://evil.example/x ${'가'.repeat(60)}`, start: '2026-12-28T10:00', place: '3층 회의실', guests: 'a@b.c' }));
    expect(scripted.seen.filter(isReader)[0]!.tools).toEqual([]);
    const state = await card(userId);
    expect(state.rows.map((r) => r.label)).toEqual(['제목', '시각', '장소']);
    expect([...state.rows[0]!.value].length).toBe(40);
    expect(state.rows[0]!.value).not.toContain('http');
    expect(state.source).toMatch(/^메일에서 가져온 내용 · ./);
    expect(await added(userId)).toEqual([]);
  });

  it('일정을 찾지 못하면 말만 한다', async () => {
    const userId = await connected();
    await fromMail(userId, '{}');
    expect(await actions(userId)).toEqual([]);
    expect((await bubbles(userId)).at(-1)).toBe('메일에서 일정으로 넣을 내용을 찾지 못했어요.');
  });
});
