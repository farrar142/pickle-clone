/**
 * 여섯째 조각의 핵심 흐름(명세 06 §15): 가짜 구글 연결 → 첫 읽기 → 메일 묻기 → 일정 카드 승인 → 예약 당겨 실행 → 브리핑.
 * worker 의 기능 전부 + 실제 모델 라우터 + dev-llm + 가짜 구글. 큐에 든 job 은 시험이 꺼내 돌린다.
 */
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createModelRouter, loadLlmConfig, withUsageCharge } from '@pickle/agent';
import { cards, connectFlows, connections, messages, pendingActions, scheduleRuns, schedules, users, vaultKeys } from '@pickle/db';
import { postMessage, pullSchedule } from '@pickle/events';
import { loadConnectSettings, type BriefingCardState, type CalendarAddCardState } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { startDevGoogle } from '../../api/src/dev/devGoogle/index.js';
import { DEV_LLM_API_KEY, startDevLlm } from '../../api/src/dev/devLlm.js';
import { addEventFeature } from '../src/connect/addEvent.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import type { FeatureDeps, Features } from '@pickle/core/base/feature.js';
import { FEATURES } from '../src/features.js';
import { sweepSchedules } from '../src/schedule/engine.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let llm: Awaited<ReturnType<typeof startDevLlm>>;
let deps: FeatureDeps;
let features: Features;
let userId: string;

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
  deps = { db: e.t.db, redis: e.redis, now: () => new Date(), router, connect, queues: e.queues, vault: new FakeSecretVault(), push: {} as never };
  features = { list: FEATURES, deps };
});
afterAll(async () => {
  await llm.close();
  google.server.close();
  await e.close();
});

/** 지금 돌 수 있는 첫 읽기·예약 job 을 다 돌린다. 지연 job 은 남는다. */
async function drain(): Promise<void> {
  for (;;) {
    const found = (await Promise.all([e.queues.sync, e.queues.read, e.queues.schedule].map((q) => q.getJobs(['waiting', 'prioritized'])))).flat();
    if (found.length === 0) return;
    for (const job of found) {
      await job.remove();
      const data = job.data as { kind?: string };
      await withUsageCharge(async () => {}, async () => {
      for (const f of FEATURES) {
        if (job.queueName === e.queues.sync.name) await f.syncJob?.(deps, job.data as never);
        else if (job.queueName === e.queues.read.name) await f.readJob?.(deps, job.data as never);
        else await f.scheduleJobs?.[data.kind as 'reminder']?.(deps, job.data as never);
      }
      });
    }
  }
}

async function say(text: string): Promise<void> {
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: randomUUID() });
  await withUsageCharge(async () => {}, () => createTurnRunner(deps.router, { features })({ db: e.t.db, redis: e.redis }, userId, message.id));
}
const bubbles = async () => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => (m.body as { text?: string }).text ?? '');
const cardOf = async <T>(ref: string) => (await e.t.db.select().from(cards).where(and(eq(cards.userId, userId), eq(cards.bundleRef, ref))))[0]?.state as T | undefined;
const scheduleOf = async (kind: 'reminder' | 'briefing' | 'check_reply') => (await e.t.db.select().from(schedules).where(and(eq(schedules.userId, userId), eq(schedules.kind, kind))))[0]!;
/** 시험용 시각 당기기(`/__dev/schedules/:id/due`) 뒤의 30초 정리. */
async function due(id: string): Promise<void> {
  await pullSchedule(e.t.db, userId, id, deps.now());
  await sweepSchedules(deps);
  await drain();
}

describe('능동형 핵심 흐름', { timeout: 30_000 }, () => {
  it('가짜 구글 연결 → 첫 읽기', async () => {
    userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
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
    await drain();
    expect((await e.t.db.select().from(connections).where(eq(connections.userId, userId)))[0]).toMatchObject({ status: 'connected', mailOn: true, calendarOn: true });
    expect((await bubbles()).some((t) => t.startsWith('메일과 일정을 읽었어요.'))).toBe(true);
  });

  it('메일 묻기: 제목을 답하고, 답장을 말하면 답장 확인을 잡는다', async () => {
    await say('답장 왔는지 메일 확인해 줘');
    await drain();
    expect((await bubbles()).join('\n')).toContain('다음 주 회의 시간');
    expect((await bubbles()).join('\n')).not.toContain('[답장확인]');
    expect(await scheduleOf('check_reply')).toMatchObject({ state: 'on', madeBy: 'pickle' });
  });

  it('일정 카드 승인', async () => {
    // 가짜 구글의 「치과」는 지금(정시)+20시간이라, 19시(KST)대에는 내일 15시와 겹쳐 「같은 일정」이 된다. 다른 제목을 쓴다.
    // 처음 값은 카드 없이 넣으므로 「먼저 묻기」로 둔다.
    await e.t.db.update(connections).set({ actions: { eventAdd: 'ask' } }).where(eq(connections.userId, userId));
    await say('일정에 안과 넣어 줘');
    expect(await cardOf<CalendarAddCardState>('calendar-add-card@3')).toBeDefined();
    const [action] = await e.t.db.select().from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'calendar_add')));
    // api 의 승인이 하는 일.
    await e.t.db.update(pendingActions).set({ state: 'approved', version: action!.version + 1, payload: { ...(action!.payload as object), approvedAt: new Date().toISOString() } }).where(eq(pendingActions.id, action!.id));
    await addEventFeature.connectJobs!.calendar_add!(deps, { kind: 'calendar_add', userId, actionId: action!.id });
    const { events } = (await (await fetch(`${google.url}/__dev/events`)).json()) as { events: Array<{ summary: string; account: string }> };
    expect(events.filter((v) => v.account === `${userId}@example.com`)).toMatchObject([{ summary: '안과' }]);
  });

  it('예약 당겨 실행', async () => {
    await say('치과 가기 내일 알려 줘');
    const reminder = await scheduleOf('reminder');
    const before = (await bubbles()).length;
    await due(reminder.id);
    expect((await e.t.db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, reminder.id)))[0]).toMatchObject({ status: 'succeeded' });
    expect((await bubbles()).length).toBeGreaterThan(before);
  });

  it('당긴 브리핑은 요약까지 담아 한 번 나간다', async () => {
    await say('아침 브리핑 켜 줘');
    await due((await scheduleOf('briefing')).id);
    const card = await cardOf<BriefingCardState>('briefing-card@2');
    expect(card?.sections.map((s) => s.title)).toContain('메일 요약');
  });
});
