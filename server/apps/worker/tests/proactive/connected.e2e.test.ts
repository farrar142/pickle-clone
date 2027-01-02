/** 연결 직후 먼저 짚기(명세 22 §4, §11 사례 25): 가짜 구글 연결만으로 일정 말·마감 알림·제안이 온다. 실제 모델 라우터 + dev-llm. */
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createModelRouter, loadLlmConfig } from '@pickle/agent';
import { linkFeature } from '@pickle/core/automation/link.js';
import { runAutomationJob, type FeatureDeps, type Features } from '@pickle/core/base/feature.js';
import { connectFlows, connections, heldNotices, messages, pendingActions, schedules, syncJobs, users, vaultKeys } from '@pickle/db';
import { loadConnectSettings } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { DEV_LLM_API_KEY, startDevLlm } from '../../../api/src/dev/devLlm.js';
import { automationFeature } from '../../src/automation/feature.js';
import { calendarWatcher } from '../../src/automation/calendar.js';
import { mailWatcher } from '../../src/automation/mail.js';
import { syncFeature } from '../../src/connect/sync.js';
import { proactiveFeature } from '../../src/proactive/feature.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let llm: Awaited<ReturnType<typeof startDevLlm>>;
let deps: FeatureDeps;
let features: Features;
// 서울의 낮 12시.
const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const clock = new Date(`${today}T12:00:00+09:00`);
const dayAfter = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const korean = (day: string) => `${Number(day.slice(5, 7))}월 ${Number(day.slice(8, 10))}일`;

beforeAll(async () => {
  e = await createEnv();
  google = await startDevGoogle({ host: '127.0.0.1', port: 0 });
  llm = await startDevLlm({ port: 0, shopUrl: 'http://shop.invalid', otherShopUrl: 'http://shop.invalid' });
  const connect = loadConnectSettings({
    PERSONAL_DATA_PROVIDERS: 'anthropic',
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_TOKEN_URL: `${google.url}/token`, GOOGLE_REVOKE_URL: `${google.url}/revoke`, GMAIL_API_URL: google.url, CALENDAR_API_URL: `${google.url}/calendar/v3`,
  });
  const router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: DEV_LLM_API_KEY, ANTHROPIC_BASE_URL: llm.url }), { log: () => {} });
  const push = { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async () => {} };
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router, connect, queues: e.queues, vault: new FakeSecretVault(), push };
  features = { list: [linkFeature, automationFeature({ enabled: false, watchers: [mailWatcher, calendarWatcher] }), proactiveFeature], deps };
});
afterAll(async () => {
  await llm.close();
  google.server.close();
  await e.close();
});

const dev = (path: string, body: object) => fetch(`${google.url}/__dev/${path}`, { method: 'POST', body: JSON.stringify(body) });

async function link(userId: string): Promise<void> {
  const verifier = `verifier-${randomUUID()}`;
  const url = new URL(`${google.url}/o/oauth2/approve`);
  url.search = new URLSearchParams([
    ['redirect_uri', deps.connect.google!.redirectUri], ['state', 's'], ['code_challenge', createHash('sha256').update(verifier).digest('base64url')],
    ['account', `${userId}@example.com`], ['decision', 'allow'], ['grant', 'mail'], ['grant', 'calendar'],
  ]).toString();
  const code = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location')!).searchParams.get('code')!;
  const state = `flow-${randomUUID()}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: randomUUID(), codeVerifier: verifier, appChallenge: 'a', code, expiresAt: new Date(Date.now() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
}

async function check(): Promise<void> {
  for (let pass = 0; pass < 2; pass++) {
    await proactiveFeature.sweep!(deps);
    for (const job of await e.queues.automations.getJobs(['waiting', 'prioritized'])) {
      await job.remove();
      await runAutomationJob(features, job.data);
    }
  }
}

/** 첫 읽기를 끝까지 돌린다. */
async function firstRead(userId: string): Promise<void> {
  const [job] = await e.t.db.select({ id: syncJobs.id }).from(syncJobs).innerJoin(connections, eq(connections.id, syncJobs.connectionId)).where(eq(connections.userId, userId));
  for (let turn = 0; turn < 10; turn++) {
    const [row] = await e.t.db.select({ status: syncJobs.status }).from(syncJobs).where(eq(syncJobs.id, job!.id));
    if (row!.status === 'done') return;
    await syncFeature.syncJob!(deps, { userId, syncJobId: job!.id });
  }
  throw new Error('first read not done');
}

const said = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => m.body as { text?: string; external?: boolean; record?: string });
const deadlines = (userId: string) => e.t.db.select().from(schedules).where(and(eq(schedules.userId, userId), eq(schedules.madeBy, 'pickle')));
const suggested = (userId: string) => e.t.db.select().from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'suggestion')));

describe('먼저 말하기: 연결 직후', { timeout: 30_000 }, () => {
  it('일정 말과 일정의 마감은 첫 읽기를 기다리지 않고, 메일의 마감과 제안은 첫 읽기 뒤에 온다', async () => {
    const userId = await newSettingUser(e);
    const account = `${userId}@example.com`;
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x', accessUntil: new Date(Date.now() + 7 * 86_400_000) });
    const at = (hour: number) => ({ dateTime: `${today}T${hour}:00:00+09:00` });
    const created = new Date(Date.now() - 86_400_000).toISOString();
    // 가짜의 고정 일정 치과(지금 + 20시간)는 KST 0~1시에 「오늘」로 들어와 운동을 밀어낸다.
    await dev('calendar', { account, id: 'e1', status: 'cancelled' });
    await dev('calendar', { account, id: 'dinner', summary: '저녁 약속', start: at(19), end: at(20), created });
    await dev('calendar', { account, id: 'gym', summary: '운동', start: at(21), end: at(22), created });
    await dev('calendar', { account, id: 'insurance', summary: '보험 갱신', start: { date: dayAfter(10) }, end: { date: dayAfter(11) }, created });
    await dev('mail', { account, from: '관리사무소 <office@example.com>', subject: '관리비 납부 안내', body: `${korean(dayAfter(20))}까지 납부해 주세요.` });
    await dev('mail', { account, from: '김하늘 <haneul@example.com>', subject: '점심 약속', body: `${korean(dayAfter(3))} 오후 3시 약속 괜찮아요?` });

    await link(userId);
    await check();
    const today_ = (await said(userId)).find((b) => b.record === '[기록] 오늘 일정을 알림');
    expect(today_).toMatchObject({ text: '오늘 남은 일정이에요\n19:00 저녁 약속\n21:00 운동', external: true });
    expect((await deadlines(userId)).map((s) => (s.target as { subject: string }).subject)).toEqual(['보험 갱신']);
    expect(await suggested(userId)).toEqual([]);

    await firstRead(userId);
    await check();
    expect((await deadlines(userId)).map((s) => (s.target as { subject: string }).subject).sort()).toEqual(['관리비 납부 안내', '보험 갱신']);
    expect((await suggested(userId)).map((s) => (s.payload as { subject?: string }).subject)).toContain('점심 약속');
    const [conn] = await e.t.db.select({ cursors: connections.cursors }).from(connections).where(eq(connections.userId, userId));
    expect((conn!.cursors as { greet?: object }).greet).toEqual({});

    // 다시 확인하거나 다시 연결해도 또 짚지 않는다.
    const spoken = async () => (await said(userId)).filter((b) => b.record);
    const count = (await spoken()).length;
    await e.t.db.update(connections).set({ nextWatchAt: null, nextCalendarWatchAt: null }).where(eq(connections.userId, userId));
    await link(userId);
    await check();
    expect(await spoken()).toHaveLength(count);
  });

  it('연결을 끊으면 그 연결의 제안·마감 알림·모아 둔 알림을 거두고, 다시 연결해도 같은 메일을 다시 제안하지 않는다', async () => {
    const userId = await newSettingUser(e);
    const account = `${userId}@example.com`;
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x', accessUntil: new Date(Date.now() + 7 * 86_400_000) });
    await dev('mail', { account, from: '관리사무소 <office@example.com>', subject: '관리비 납부 안내', body: `${korean(dayAfter(20))}까지 납부해 주세요.` });
    await dev('mail', { account, from: '김하늘 <haneul@example.com>', subject: '점심 약속', body: `${korean(dayAfter(3))} 오후 3시 약속 괜찮아요?` });
    await link(userId);
    await check();
    await firstRead(userId);
    await check();
    const before = await suggested(userId);
    expect(before.map((s) => s.state)).not.toContain('expired');
    expect(before.length).toBeGreaterThan(0);
    const [reminder] = await deadlines(userId);
    await e.t.db.insert(heldNotices).values([
      { userId, kind: 'suggestion', refId: before[0]!.id, createdAt: clock },
      { userId, kind: 'proactive', refId: reminder!.id, createdAt: clock },
    ]);

    const [conn] = await e.t.db.update(connections).set({ status: 'disconnecting' }).where(eq(connections.userId, userId)).returning();
    await linkFeature.connectJobs!.disconnect!(deps, { kind: 'disconnect', userId, connectionId: conn!.id, deleteMemories: false });
    expect((await suggested(userId)).map((s) => [s.state, s.payload])).toEqual(before.map(() => ['expired', {}]));
    expect(await deadlines(userId)).toEqual([]);
    expect(await e.t.db.select().from(heldNotices).where(eq(heldNotices.userId, userId))).toEqual([]);

    await link(userId);
    await check();
    await firstRead(userId);
    await check();
    expect(await suggested(userId)).toHaveLength(before.length);
    expect((await deadlines(userId)).map((s) => s.state)).toEqual(['on']);
  });

  it('짚을 것이 없으면 아무 말도 더하지 않는다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done', proactiveOff: { calendar: { off: true }, deadline: { off: true }, mail: { off: true } } }).where(eq(users.id, userId));
    await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x', accessUntil: new Date(Date.now() + 7 * 86_400_000) });
    await link(userId);
    await check();
    await firstRead(userId);
    await check();
    expect((await said(userId)).filter((b) => b.record)).toEqual([]);
    expect(await deadlines(userId)).toEqual([]);
    expect(await suggested(userId)).toEqual([]);
  });
});
