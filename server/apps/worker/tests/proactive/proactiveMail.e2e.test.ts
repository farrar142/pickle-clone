/**
 * 먼저 말하기의 약속 메일(명세 22 §4·§9): 가짜 구글의 새 메일 → 연결 확인 → 말풍선·일정 카드 → 폰 알림, 밤에는 모아 한 번.
 * 자동화는 끄고 만든 것도 없다. 실제 모델 라우터 + dev-llm, 알림 관문은 진짜이고 발송기만 적는다.
 */
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createModelRouter, loadLlmConfig } from '@pickle/agent';
import { linkFeature } from '@pickle/core/automation/link.js';
import { automationNoticeFeature } from '@pickle/core/automation/notices.js';
import { runAutomationJob, type FeatureDeps, type Features } from '@pickle/core/base/feature.js';
import { gatedPush } from '@pickle/core/notify/gate.js';
import { cards, connectFlows, connections, heldNotices, messages, pendingActions, users, vaultKeys } from '@pickle/db';
import { loadConnectSettings, type NoticePushData } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { DEV_LLM_API_KEY, startDevLlm } from '../../../api/src/dev/devLlm.js';
import { automationFeature } from '../../src/automation/feature.js';
import { mailWatchFeature, mailWatcher } from '../../src/automation/mail.js';
import { proactiveFeature } from '../../src/proactive/feature.js';
import { judgeMails, type Found } from '../../src/proactive/judge.js';
import { saveSuggestions } from '../../src/proactive/suggestions.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let llm: Awaited<ReturnType<typeof startDevLlm>>;
let deps: FeatureDeps;
let features: Features;
let userId: string;
let account: string;
// 서울의 낮 12시에서 시작한다. 밤은 시계를 당긴다.
let clock = new Date();
const pushed: Array<NoticePushData> = [];

const seoulAt = (hour: number, dayAfter = 0) => {
  const day = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  return new Date(Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00+09:00`) + dayAfter * 86_400_000);
};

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
  const push = gatedPush(e.t.db, { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async (_u, data) => void pushed.push(data) }, () => clock);
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router, connect, queues: e.queues, vault: new FakeSecretVault(), push };
  features = { list: [linkFeature, automationFeature({ enabled: false, watchers: [mailWatcher] }), automationNoticeFeature, mailWatchFeature, proactiveFeature], deps };

  userId = await newSettingUser(e);
  account = `${userId}@example.com`;
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x', accessUntil: new Date(Date.now() + 7 * 86_400_000) });
  const verifier = `verifier-${randomUUID()}`;
  const url = new URL(`${google.url}/o/oauth2/approve`);
  url.search = new URLSearchParams([
    ['redirect_uri', connect.google!.redirectUri], ['state', 's'], ['code_challenge', createHash('sha256').update(verifier).digest('base64url')],
    ['account', account], ['decision', 'allow'], ['grant', 'mail'], ['grant', 'calendar'],
  ]).toString();
  const code = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location')!).searchParams.get('code')!;
  const state = `flow-${randomUUID()}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: randomUUID(), codeVerifier: verifier, appChallenge: 'a', code, expiresAt: new Date(Date.now() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  // 지금 위치를 잡는 첫 확인.
  clock = seoulAt(12);
  await check();
  // 가짜 구글의 메일 시각은 진짜 시각이라, 보기 시작한 때를 지금보다 앞으로 둔다.
  await e.t.db.update(connections).set({ proactiveSince: new Date(Date.now() - 60_000) }).where(eq(connections.userId, userId));
});
afterAll(async () => {
  await llm.close();
  google.server.close();
  await e.close();
});

/** 확인 시각을 당기고(`/__dev/proactive/check`) 정리와 확인 job 을 돌린다. */
async function check(): Promise<void> {
  await e.t.db.update(connections).set({ nextWatchAt: null }).where(eq(connections.userId, userId));
  await proactiveFeature.sweep!(deps);
  for (const job of await e.queues.automations.getJobs(['waiting', 'prioritized'])) {
    await job.remove();
    await runAutomationJob(features, job.data);
  }
}

async function mail(from: string, subject: string, body: string, labels?: string[]): Promise<void> {
  await fetch(`${google.url}/__dev/mail`, { method: 'POST', body: JSON.stringify({ account, from, subject, body, ...(labels ? { labels } : {}) }) });
}

const bubbles = async () =>
  (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq)))
    .map((m) => m.body as { text?: string; external?: boolean; record?: string })
    .filter((b) => b.record === '[기록] 제안함');
const calendarCards = () => e.t.db.select().from(cards).where(and(eq(cards.userId, userId), eq(cards.bundleRef, 'calendar-add-card@3')));
const suggestions = () => e.t.db.select().from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'suggestion')));

describe('먼저 말하기: 약속 메일', { timeout: 30_000 }, () => {
  it('약속이 본문 뒤쪽에 있어도 찾는다', async () => {
    const other = await judgeMails(deps, {
      userId, timeZone: 'Asia/Seoul', retry: true,
      mails: [{ id: 'late', from: '강태오 <taeo@example.com>', subject: '미팅 요청', snippet: '새해 인사', date: clock, skip: false, bulk: false, thread: 'late', body: async () => `${'새해 인사드립니다. '.repeat(40)}12월 30일 오후 4시에 미팅 부탁드립니다.` }],
    });
    expect(other).toMatchObject([{ event: { start: expect.stringContaining('T16:00') } }]);
  });

  it('인증번호·결제·광고 메일은 말이 없다', async () => {
    await mail('서비스 <no-reply@example.com>', '회의 인증번호', '인증번호 482913 을 입력해 주세요.');
    await mail('은행 <bank@example.com>', '이번 달 결제 안내', '회의비 결제 내역입니다.');
    await mail('상점 <ad@example.com>', '주말 약속 할인', '내일 3시 약속 전에 들르세요.', ['INBOX', 'CATEGORY_PROMOTIONS']);
    await check();
    expect(await suggestions()).toEqual([]);
    expect(await bubbles()).toEqual([]);
    expect(pushed.filter((p) => p.type === 'suggestion')).toEqual([]);
  });

  it('약속 메일 → 말풍선·일정 카드와 알림 하나, 같은 대화는 다시 말하지 않는다', async () => {
    await mail('김하늘 <haneul@example.com>', '점심 약속', '다음 주에 봐요. 12월 30일 오후 3시 약속 괜찮아요?');
    await check();
    expect(await bubbles()).toMatchObject([{ text: '메일에 약속이 있어요. 캘린더에 넣을까요?', external: true }]);
    const [card] = await calendarCards();
    expect(card!.state).toMatchObject({ status: 'open', source: '메일에서 가져온 내용 · 김하늘 <haneul@example.com>' });
    expect((card!.state as { rows: Array<{ value: string }> }).rows.map((r) => r.value).join(' ')).toContain('15:00');
    expect(pushed).toMatchObject([{ type: 'suggestion', title: '확인해 볼 것이 있어요' }]);
    await check();
    expect(await bubbles()).toHaveLength(1);
    expect(pushed).toHaveLength(1);
  });

  it('밤에 온 것은 말풍선은 바로, 알림은 조용한 시간이 끝난 뒤 한 번', async () => {
    pushed.length = 0;
    clock = seoulAt(23);
    await mail('이서준 <seojun@example.com>', '상담 약속', '내일 오후 2시 상담 약속입니다.');
    await check();
    await mail('박지우 <jiwoo@example.com>', '회의', '모레 오전 10시 회의해요.');
    await check();
    expect(await bubbles()).toHaveLength(3);
    expect(pushed).toEqual([]);
    expect(await e.t.db.select().from(heldNotices).where(eq(heldNotices.userId, userId))).toHaveLength(2);
    clock = seoulAt(9, 1);
    await automationNoticeFeature.sweep!(deps);
    expect(pushed).toEqual([{ type: 'suggestion', title: '밤사이 알려 드릴 일이 2건 있어요' }]);
  });

  it('같은 약속은 모델이 이름을 달리 써도 하나다', async () => {
    const owner = await newSettingUser(e);
    const found = (thread: string, title: string): Found => ({
      mail: { id: thread, from: '김하늘 <haneul@example.com>', subject: '점심', snippet: '', date: clock, skip: false, bulk: false, thread, body: async () => '' },
      event: { title, start: '2026-12-30T15:00', end: '2026-12-30T16:00', place: null },
    });
    const save = (f: Found) => e.t.db.transaction((tx) => saveSuggestions(tx, { userId: owner, connectionId: 'c', found: [f], timeZone: 'Asia/Seoul', now: clock }));
    await save(found('t1', '김하늘과 점심'));
    await save(found('t1', '점심 약속 (김하늘)'));
    await save(found('t2', 'Lunch with 하늘'));
    expect(await e.t.db.select().from(pendingActions).where(and(eq(pendingActions.userId, owner), eq(pendingActions.kind, 'suggestion')))).toHaveLength(1);
  });

  it('하루 상한을 넘으면 더 말하지 않는다', async () => {
    const before = (await bubbles()).length;
    clock = seoulAt(23);
    await mail('최민 <min@example.com>', '방문 약속', '12월 29일 11시 방문 약속이에요.');
    await check();
    expect(await bubbles()).toHaveLength(before);
    expect((await suggestions()).length).toBe(3);
  });
});

