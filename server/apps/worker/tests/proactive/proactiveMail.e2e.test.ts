/**
 * 먼저 말하기의 약속 메일(명세 22 §4·§9): 가짜 구글의 새 메일 → 연결 확인 → 말풍선·일정 카드 → 폰 알림, 밤에는 모아 한 번.
 * 자동화는 끄고 만든 것도 없다. 실제 모델 라우터 + dev-llm, 알림 관문은 진짜이고 발송기만 적는다.
 */
import { localize } from '@pickle/protocol';
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createModelRouter, loadLlmConfig } from '@pickle/agent';
import { linkFeature } from '@pickle/core/automation/link.js';
import { watchCursor } from '../../src/automation/cursor.js';
import { automationNoticeFeature } from '@pickle/core/automation/notices.js';
import { runAutomationJob, runConnectJob, type FeatureDeps, type Features } from '@pickle/core/base/feature.js';
import { gatedPush } from '@pickle/core/notify/gate.js';
import { automationUsage, cards, connectFlows, connections, heldNotices, messages, pendingActions, schedules, suggestionSeen, tasks, users, vaultKeys } from '@pickle/db';
import { createSchedule, removeSchedule, updateSchedule } from '@pickle/events';
import { loadConnectSettings, type NoticePushData } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { DEV_LLM_API_KEY, startDevLlm } from '../../../api/src/dev/devLlm.js';
import { automationFeature } from '../../src/automation/feature.js';
import { calendarWatcher } from '../../src/automation/calendar.js';
import { mailWatchFeature, mailWatcher } from '../../src/automation/mail.js';
import { sendMailFeature } from '../../src/connect/sendMail.js';
import * as sources from '../../src/connect/sources.js';
import { createDeadlines, ringAt } from '../../src/proactive/deadline.js';
import { proactiveFeature } from '../../src/proactive/feature.js';
import { applyProactive } from '../../src/proactive/off.js';
import { changeOf, proactiveOffFeature } from '../../src/proactive/offTools.js';
import { judgeMails, type Found } from '../../src/proactive/judge.js';
import { suggestionTools } from '../../src/proactive/tool.js';
import { closeReplied, moveSuggestion, postSuggestions, saveSuggestions, type SuggestionPayload } from '../../src/proactive/suggestions.js';
import { scheduleEngineFeature, sweepSchedules } from '../../src/schedule/engine.js';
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
  features = { list: [linkFeature, automationFeature({ enabled: false, watchers: [mailWatcher, calendarWatcher] }), automationNoticeFeature, mailWatchFeature, sendMailFeature, proactiveFeature], deps };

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
  await e.t.db.update(connections).set({ nextWatchAt: null, nextCalendarWatchAt: null }).where(eq(connections.userId, userId));
  // 메일과 일정은 임대를 나눠 써서 훑기 두 번에 걸쳐 잡힌다.
  for (let pass = 0; pass < 2; pass++) {
    await proactiveFeature.sweep!(deps);
    for (const job of await e.queues.automations.getJobs(['waiting', 'prioritized'])) {
      await job.remove();
      await runAutomationJob(features, job.data);
    }
  }
}

async function mail(from: string, subject: string, body: string, labels?: string[]): Promise<void> {
  await fetch(`${google.url}/__dev/mail`, { method: 'POST', body: JSON.stringify({ account, from, subject, body, ...(labels ? { labels } : {}) }) });
}

/** 때가 된 예약의 30초 정리와 그 job. */
async function schedulePass(): Promise<void> {
  await sweepSchedules(deps);
  for (const job of await e.queues.schedule.getJobs(['waiting', 'prioritized'])) {
    await job.remove();
    await scheduleEngineFeature.scheduleJobs!.reminder!(deps, job.data as never);
  }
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
    expect(other.found).toMatchObject([{ event: { start: expect.stringContaining('T16:00') } }]);
  });

  it('인증번호·광고 메일은 말이 없다', async () => {
    await mail('서비스 <no-reply@example.com>', '회의 인증번호', '인증번호 482913 을 입력해 주세요.');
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
      kind: 'event', reply: false,
      mail: { id: thread, from: '김하늘 <haneul@example.com>', subject: '점심', snippet: '', date: clock, skip: false, bulk: false, thread, body: async () => '' },
      event: { title, start: '2026-12-30T15:00', end: '2026-12-30T16:00', place: null },
    });
    const save = (f: Found) => e.t.db.transaction((tx) => saveSuggestions(tx, { userId: owner, connectionId: 'c', found: [f], timeZone: 'Asia/Seoul', now: clock }));
    await save(found('t1', '김하늘과 점심'));
    await save(found('t1', '점심 약속 (김하늘)'));
    await save(found('t2', 'Lunch with 하늘'));
    expect(await e.t.db.select().from(pendingActions).where(and(eq(pendingActions.userId, owner), eq(pendingActions.kind, 'suggestion')))).toHaveLength(1);
  });

  it('하루 상한을 넘은 것은 올리지 않고 두었다가, 브리핑이 없으면 다음 날 낸다', async () => {
    const before = (await bubbles()).length;
    clock = seoulAt(23);
    await mail('최민 <min@example.com>', '방문 약속', '12월 29일 11시 방문 약속이에요.');
    await check();
    expect(await bubbles()).toHaveLength(before);
    expect((await suggestions()).filter((s) => (s.payload as { held?: true }).held)).toHaveLength(1);
    clock = seoulAt(12, 1);
    await proactiveFeature.sweep!(deps);
    expect(await bubbles()).toHaveLength(before + 1);
    expect((await suggestions()).filter((s) => (s.payload as { held?: true }).held)).toEqual([]);
  });

  it('끄면 열린 제안과 카드를 거두고, 다시 켜면 그 뒤의 것부터 온다', async () => {
    clock = new Date();
    const open = async () => (await suggestions()).filter((s) => s.state === 'open');
    const openCards = async () => (await calendarCards()).filter((c) => (c.state as { status: string }).status === 'open');
    expect((await open()).length).toBeGreaterThan(0);
    await applyProactive(deps, userId, { on: false, kinds: ['mail', 'calendar'] });
    expect(await open()).toEqual([]);
    expect(await openCards()).toEqual([]);
    await e.t.db.delete(pendingActions).where(eq(pendingActions.userId, userId));
    await e.t.db.delete(suggestionSeen).where(eq(suggestionSeen.userId, userId));
    const before = (await bubbles()).length;
    await mail('한서윤 <seoyun@example.com>', '저녁 약속', '12월 31일 오후 6시 저녁 약속이에요.');
    await check();
    expect(await bubbles()).toHaveLength(before);
    clock = new Date();
    await applyProactive(deps, userId, { on: true, kinds: ['mail', 'calendar'] });
    await check();
    expect(await bubbles()).toHaveLength(before);
    clock = new Date(Date.now() + 1_000);
    await mail('문지호 <jiho@example.com>', '티타임 약속', '12월 31일 오후 2시 티타임 약속이에요.');
    await check();
    expect(await bubbles()).toHaveLength(before + 1);
  });

  it('특정 낱말을 끄면 걸리는 열린 제안을 거두고 그 낱말의 메일은 말하지 않는다', async () => {
    clock = new Date();
    await applyProactive(deps, userId, { on: false, kinds: [], mute: { type: 'word', value: '티타임' } });
    expect((await suggestions()).filter((s) => s.state === 'open')).toEqual([]);
    const before = (await bubbles()).length;
    await mail('문지호 <jiho@example.com>', '티타임 또', '12월 31일 오후 4시 티타임 약속이에요.');
    await check();
    expect(await bubbles()).toHaveLength(before);
    await applyProactive(deps, userId, { on: true, kinds: [], mute: { type: 'word', value: '티타임' } });
    expect((await e.t.db.select({ mutes: users.proactiveMutes }).from(users).where(eq(users.id, userId)))[0]!.mutes).toEqual([]);
  });

  it('브리핑을 끄면 예약이 멈추고, 다시 켜면 돈다. 사용자가 정한 알림은 그대로다', async () => {
    const owner = await newSettingUser(e);
    const rule = { every: 'daily' as const, time: '07:30' };
    await createSchedule(e.t.db, e.redis, { userId: owner, kind: 'briefing', madeBy: 'user', title: '아침 브리핑', rule }, clock);
    await createSchedule(e.t.db, e.redis, { userId: owner, kind: 'reminder', madeBy: 'user', title: '약 먹기', instruction: '약 먹기', rule }, clock);
    const mine = async () => (await e.t.db.select().from(schedules).where(eq(schedules.userId, owner))).map((s) => `${s.kind}:${s.state}`).sort();
    await applyProactive(deps, owner, { on: false, kinds: ['briefing', 'reply_check'] });
    expect(await mine()).toEqual(['briefing:paused', 'reminder:on']);
    await applyProactive(deps, owner, { on: true, kinds: ['briefing'] });
    expect(await mine()).toEqual(['briefing:on', 'reminder:on']);
  });

  const said = async (owner: string, userText: string, input: object) => {
    const tools = await proactiveOffFeature.chatTools!(deps, { userId: owner, messageId: randomUUID(), userText });
    const [out] = await tools!.run!([{ id: 'c1', name: 'set_proactive', input: { ...input, quote: userText } }]);
    return out!;
  };

  it('다시 켜도 지워진 브리핑은 새로 만들지 않고, 바뀐 것이 없으면 다시 켰다고 하지 않는다', async () => {
    const owner = await newSettingUser(e);
    await e.t.db.update(users).set({ briefingState: 'removed', proactiveOff: { briefing: { off: true } } }).where(eq(users.id, owner));
    const briefing = await said(owner, '브리핑 다시 해 줘', { on: true, kinds: ['briefing'] });
    expect(await e.t.db.select().from(schedules).where(eq(schedules.userId, owner))).toEqual([]);
    expect(briefing.fallback).not.toBe('다시 켰어요.');
    await applyProactive(deps, owner, { on: false, kinds: [], mute: { type: 'ad', value: '' } });
    expect((await said(owner, '광고 다시 알려 줘', { on: true, kinds: [], mute: { type: 'ad' } })).fallback).toBe('광고 메일은 원래 먼저 말하지 않아서 바뀐 것이 없어요.');
    expect((await said(owner, '마감 알림 다시 해 줘', { on: true, kinds: ['deadline'] })).fallback).toBe('이미 켜져 있어서 바뀐 것이 없어요.');
  });

  it('끄기 답을 모델이 하지 않아도 무엇을 껐는지 말한다', async () => {
    const owner = await newSettingUser(e);
    const off = await said(owner, '메일 얘기는 하지 마', { on: false, kinds: ['mail', 'deadline'] });
    expect(off.fallback!.split('\n').slice(1)).toEqual(['메일 제안', '마감 알림']);
    expect(localize('en', off.fallback!)).not.toMatch(/[가-힣]/);
  });

  it('꺼 둔 동안 사용자가 직접 다시 시작한 예약은 울린다', async () => {
    const owner = await newSettingUser(e);
    clock = new Date();
    const { schedule } = await createSchedule(e.t.db, e.redis, { userId: owner, kind: 'reminder', madeBy: 'pickle', title: '서류 챙기기', instruction: '서류 챙기기', rule: { every: 'daily', time: '09:00' }, target: { origin: 'follow_up' } }, clock);
    await applyProactive(deps, owner, { on: false, kinds: ['followup'] });
    await updateSchedule(e.t.db, e.redis, { userId: owner, id: schedule.id, state: 'on' }, clock);
    await e.t.db.update(schedules).set({ nextAt: clock }).where(eq(schedules.id, schedule.id));
    await schedulePass();
    const texts = (await e.t.db.select().from(messages).where(eq(messages.userId, owner))).map((m) => (m.body as { text: string }).text);
    expect(texts).toContain('서류 챙기기');
  });

  it('답장을 확인하고 나면 메일 연결을 닫는다', async () => {
    clock = new Date();
    const [connection] = await e.t.db.select({ id: connections.id }).from(connections).where(eq(connections.userId, userId));
    await e.t.db.insert(pendingActions).values({ userId, kind: 'suggestion', payload: { type: 'reply', connectionId: connection!.id, thread: 'none', mailId: 'none', who: '김하늘', subject: '회의' }, expiresAt: new Date(clock.getTime() + 3_600_000) });
    const open = sources.openMailSource;
    const close = vi.fn();
    const spy = vi.spyOn(sources, 'openMailSource').mockImplementation(async (...args) => {
      const source = await open(...args);
      return { ...source, close: async () => (close(), source.close()) };
    });
    try {
      await closeReplied(deps, { userId, connectionId: connection!.id });
      expect(spy).toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(spy.mock.calls.length);
    } finally {
      spy.mockRestore();
    }
  });

  it('올리다 죽은 제안은 다음 바퀴에 마저 올린다', async () => {
    const owner = await newSettingUser(e);
    clock = new Date();
    const [row] = await e.t.db.insert(pendingActions).values({ userId: owner, kind: 'suggestion', payload: { type: 'reply', who: '김하늘', subject: '회의' }, createdAt: clock, expiresAt: new Date(clock.getTime() + 86_400_000) }).returning({ id: pendingActions.id });
    // 말풍선을 적은 뒤 알리는 데서 돌아오지 않는다.
    const stuck = new Proxy(deps.redis, { get: () => () => new Promise(() => {}) });
    void postSuggestions({ ...deps, redis: stuck }, owner);
    const said = () => e.t.db.select().from(messages).where(eq(messages.userId, owner));
    await vi.waitFor(async () => expect(await said()).toHaveLength(1), { interval: 5 });
    clock = new Date(clock.getTime() + 11 * 60_000);
    await proactiveFeature.sweep!(deps);
    expect(await e.t.db.select().from(cards).where(eq(cards.actionId, row!.id))).toHaveLength(1);
    expect((await said()).filter((m) => m.clientId === `suggestion:${row!.id}`)).toHaveLength(1);
  });

  it('끄는 값은 이번 말에 있는 것만 받는다', () => {
    expect(changeOf({ on: false, kinds: ['mail'], quote: '그만 제안해' }, '이제 그만 제안해')).toEqual({ on: false, kinds: ['mail'] });
    expect(typeof changeOf({ on: false, kinds: ['mail'], quote: '그만 제안해' }, '안녕')).toBe('string');
    expect(typeof changeOf({ on: false, mute: { type: 'sender', value: 'a@example.com' }, quote: '알리지 마' }, '알리지 마')).toBe('string');
    expect(typeof changeOf({ on: false, quote: '그만 좀 해' }, '그만 좀 해')).toBe('string');
  });
});

describe('먼저 말하기: 답장 초안·맡길 일', { timeout: 30_000 }, () => {
  beforeAll(async () => {
    // 하루 상한과 앞의 제안을 비운다.
    await e.t.db.delete(automationUsage).where(eq(automationUsage.userId, userId));
    await e.t.db.delete(pendingActions).where(eq(pendingActions.userId, userId));
    await e.t.db.delete(suggestionSeen).where(eq(suggestionSeen.userId, userId));
    await e.t.db.update(users).set({ proactiveOff: {}, proactiveMutes: [] }).where(eq(users.id, userId));
    clock = seoulAt(12);
  });

  const open = async (type: SuggestionPayload['type']) => (await suggestions()).find((a) => a.state === 'open' && (a.payload as SuggestionPayload).type === type)!;
  const stateOf = async (id: string) => (await suggestions()).find((a) => a.id === id)!.state;
  /** 단추를 누른 것: 승인 상태로 바꾸고 연결 job 을 돌린다. */
  async function press(id: string): Promise<void> {
    await moveSuggestion(deps, userId, id, ['open'], 'approved', null);
    await runConnectJob(features, { kind: 'suggestion', userId, actionId: id });
  }
  const said = async () => (await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'user')))).map((m) => m.body as { text?: string; fromSuggestion?: boolean });
  const sendCards = async () => (await e.t.db.select().from(cards).where(eq(cards.userId, userId))).filter((c) => c.bundleRef.startsWith('mail-send-card@'));

  it('답을 기다리는 메일 → 제안 카드, 「초안 써 줘」 → 보내기 카드', async () => {
    await mail('정유진 <yujin@example.com>', '자료 확인', '보내 드린 자료 보시고 답장 주세요.');
    await check();
    const suggestion = await open('reply');
    expect(await bubbles()).toContainEqual(expect.objectContaining({ text: '「정유진」의 「자료 확인」에 답장 초안을 써 둘까요?', external: true }));
    await press(suggestion.id);
    expect(await stateOf(suggestion.id)).toBe('done');
    expect(await sendCards()).toHaveLength(1);
    expect(await said()).toEqual([]);
  });

  it('「맡길게」는 고정 문장과 허락을 조인 작업 하나가 된다', async () => {
    await mail('항공사 <air@example.com>', '항공편 결항 안내', '예약하신 항공편이 결항되어 환불해 드릴 수 있습니다.');
    await check();
    const suggestion = await open('errand');
    await press(suggestion.id);
    await runConnectJob(features, { kind: 'suggestion', userId, actionId: suggestion.id });
    expect(await said()).toEqual([{ text: '환불 알아보기 맡길게', fromSuggestion: true }]);
    const made = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect(made).toMatchObject([{ title: '환불 알아보기', fromSuggestion: true, tainted: true }]);
    expect(made[0]!.outsideAt).not.toBeNull();
  });

  it('말로 거절하면 닫히고, 말에 없는 quote 는 하지 않는다', async () => {
    await mail('한도윤 <doyun@example.com>', '회신 부탁', '검토 의견을 회신해 주세요.');
    await check();
    const suggestion = await open('reply');
    const answer = async (userText: string, quote: string) => {
      const tools = await suggestionTools(deps, { userId, messageId: randomUUID(), userText });
      const [out] = await tools!.run([{ id: 'c1', name: 'answer_suggestion', input: { id: suggestion.id, answer: 'no', quote } }]);
      return out!;
    };
    expect(await answer('오늘 날씨 어때', '괜찮아')).toMatchObject({ ok: false });
    expect(await answer('괜찮아', '괜찮아')).toMatchObject({ ok: true });
    expect(await stateOf(suggestion.id)).toBe('dismissed');
  });

  it('그 대화에 답장하면 제안을 닫는다', async () => {
    // 하루 상한은 오늘 적은 제안 수다.
    await e.t.db.delete(pendingActions).where(eq(pendingActions.userId, userId));
    await fetch(`${google.url}/__dev/mail`, { method: 'POST', body: JSON.stringify({ account, thread: 'asked', from: '서지호 <jiho@example.com>', subject: '의견 요청', body: '어떻게 생각하는지 답장 주세요.' }) });
    await check();
    const suggestion = await open('reply');
    await fetch(`${google.url}/__dev/mail`, { method: 'POST', body: JSON.stringify({ account, thread: 'asked', from: `나 <${account}>`, subject: 'Re: 의견 요청', body: '좋아요.', labels: ['SENT'] }) });
    await check();
    expect(await stateOf(suggestion.id)).toBe('dismissed');
  });

  it('끄면 제안의 단추 카드도 닫힌다', async () => {
    await e.t.db.delete(pendingActions).where(eq(pendingActions.userId, userId));
    await mail('윤가온 <gaon@example.com>', '확인 부탁', '보시고 답장 주세요.');
    await check();
    const suggestion = await open('reply');
    await applyProactive(deps, userId, { on: false, kinds: ['mail'] });
    expect(await stateOf(suggestion.id)).toBe('dismissed');
    const [card] = await e.t.db.select().from(cards).where(eq(cards.actionId, suggestion.id));
    expect(card!.state).toMatchObject({ status: 'dismissed' });
    await applyProactive(deps, userId, { on: true, kinds: ['mail'] });
  });
});

describe('먼저 말하기: 마감 알림', { timeout: 30_000 }, () => {
  it('알릴 때는 마감 3일 전 아침, 이미 그 안이면 다음 아침, 오늘이 마감인데 아침이 지났으면 곧이다. 지난 마감은 없다', () => {
    const now = new Date('2027-01-10T03:00:00Z'); // 서울 12:00
    const at = (date: string) => ringAt(date, now, 'Asia/Seoul');
    expect(at('2027-01-20')).toEqual({ date: '2027-01-17', time: '09:00' });
    expect(at('2027-01-12')).toEqual({ date: '2027-01-11', time: '09:00' });
    expect(at('2027-01-13')).toEqual({ date: '2027-01-11', time: '09:00' });
    expect(at('2027-01-10')).toEqual({ date: '2027-01-10', time: '12:01' });
    expect(at('2027-01-09')).toBeNull();
  });

  it('알림은 마감까지 살아 있고, 한도를 넘어 못 만든 마감은 못 만들었다고 말한다', async () => {
    const owner = await newSettingUser(e);
    clock = new Date();
    const date = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const found = [120, 121, 122].map((days, i) => ({ key: `event:c:far${i}`, date: date(days), subject: `먼 마감 ${i}` }));
    expect(await createDeadlines(deps, owner, found)).toHaveLength(2);
    const made = await e.t.db.select().from(schedules).where(eq(schedules.userId, owner));
    for (const s of made) expect(s.expiresAt!.getTime()).toBeGreaterThan(Date.parse(`${date(120)}T23:59:59+09:00`));
    const said = (await e.t.db.select().from(messages).where(eq(messages.userId, owner))).map((m) => (m.body as { text: string }).text);
    expect(said.filter((t) => t.includes('알려 드릴게요'))).toHaveLength(2);
    expect(said.at(-1)).toMatch(/^알림 한도를 넘어 예약하지 못한 마감이에요\n.*「먼 마감 2」/);
  });

  it('마감 메일과 일정에 알림이 생기고, 사용자의 예약 수에 세지 않으며, 지우면 다시 생기지 않는다', async () => {
    const owner = await newSettingUser(e);
    const later = (days: number) => new Date(Date.now() + days * 86_400_000);
    const deadlines = async () => (await e.t.db.select().from(schedules).where(eq(schedules.userId, owner))).filter((s) => (s.target as { origin?: string } | null)?.origin === 'deadline');
    for (let i = 0; i < 10; i++) await createSchedule(e.t.db, e.redis, { userId: owner, kind: 'reminder', madeBy: 'user', title: `약 ${i}`, instruction: '약', rule: { every: 'daily', time: '09:00' } }, new Date());
    const due = { key: 'mail:c:t1', date: later(20).toISOString().slice(0, 10), from: '카드사 <bill@example.com>', subject: '결제 예정 안내' };
    clock = new Date();
    const [id] = await createDeadlines(deps, owner, [due]);
    expect(await deadlines()).toMatchObject([{ kind: 'reminder', madeBy: 'pickle', instruction: '', title: expect.stringMatching(/^마감 알림 · \d+월 \d+일$/) }]);
    const said = async () => (await e.t.db.select().from(messages).where(eq(messages.userId, owner))).map((m) => m.body as { text?: string; record?: string; external?: boolean; scheduleId?: string });
    expect(await said()).toMatchObject([{ record: '[기록] 마감을 알림', external: true, scheduleId: id }]);

    // 울린다.
    await e.t.db.update(schedules).set({ nextAt: clock }).where(eq(schedules.id, id!));
    await schedulePass();
    expect((await said()).at(-1)).toMatchObject({ text: expect.stringContaining('마감이 있어요 — 「결제 예정 안내」'), external: true, record: '[기록] 마감을 알림' });
    // 보낸 사람은 이름만 보인다.
    expect((await said()).map((m) => m.text).join('\n')).toContain('「결제 예정 안내」 · 카드사');
    expect((await said()).map((m) => m.text).join('\n')).not.toContain('bill@example.com');

    expect(await createDeadlines(deps, owner, [due])).toEqual([]);
    await removeSchedule(e.t.db, e.redis, { userId: owner, id: id! }, clock);
    expect(await createDeadlines(deps, owner, [due])).toEqual([]);
    expect(await createDeadlines(deps, owner, [{ ...due, key: 'event:c:e1' }, { ...due, key: 'event:c:e2' }])).toHaveLength(1);
  });

  it('확인을 적은 뒤 예약을 만들기 전에 죽어도 다음 확인이 만들고, 그 대화에 답장하면 거둔다', async () => {
    clock = new Date();
    const deadlines = async () => (await e.t.db.select().from(schedules).where(eq(schedules.userId, userId))).filter((s) => (s.target as { origin?: string; subject?: string } | null)?.subject === '서류 제출 안내');
    const due = new Date(Date.now() + 20 * 86_400_000);
    await mail('담당자 <office@example.com>', '서류 제출 안내', `${due.getUTCMonth() + 1}월 ${due.getUTCDate()}일까지 서류를 제출해 주세요. 제출 기한을 지켜 주세요.`);
    // 커밋까지만 하고 `after` 는 하지 않는다.
    const [connection] = await e.t.db.select().from(connections).where(eq(connections.userId, userId));
    const result = await mailWatcher.check(deps, { connection: connection!, automations: [] });
    await e.t.db.transaction(async (tx) => result.commit!(tx));
    expect(await deadlines()).toEqual([]);

    await check();
    expect(await deadlines()).toMatchObject([{ state: 'on', deletedAt: null }]);
    const [after] = await e.t.db.select({ cursors: connections.cursors }).from(connections).where(eq(connections.userId, userId));
    expect((after!.cursors as { watch: { mail: object } }).watch.mail).not.toHaveProperty('deadlines');

    const [made] = await deadlines();
    const thread = (made!.target as { key: string }).key.split(':').at(-1)!;
    await fetch(`${google.url}/__dev/mail`, { method: 'POST', body: JSON.stringify({ account, from: account, subject: 'Re: 서류 제출 안내', body: '냈습니다.', thread, labels: ['SENT'] }) });
    await check();
    const [gone] = await e.t.db.select({ deletedAt: schedules.deletedAt }).from(schedules).where(eq(schedules.id, made!.id));
    expect(gone!.deletedAt).not.toBeNull();
  });

  it('새로 생긴 일정에 마감이 있으면 알림과 말풍선이 하나씩 생긴다', async () => {
    clock = new Date();
    await check();
    const start = new Date(Date.now() + 10 * 86_400_000).toISOString();
    await fetch(`${google.url}/__dev/calendar`, { method: 'POST', body: JSON.stringify({ account, id: 'fee', summary: '관리비 납부 마감', start: { dateTime: start }, end: { dateTime: start } }) });
    await check();
    await check();
    const made = (await e.t.db.select().from(schedules).where(eq(schedules.userId, userId))).filter((s) => (s.target as { subject?: string } | null)?.subject === '관리비 납부 마감');
    expect(made).toMatchObject([{ madeBy: 'pickle', target: { subject: '관리비 납부 마감' } }]);
  });

  it('메일 확인을 계속 당겨도 일정 확인이 밀리지 않는다', async () => {
    const triggers = async () => {
      await proactiveFeature.sweep!(deps);
      const jobs = await e.queues.automations.getJobs(['waiting', 'prioritized']);
      const mine = jobs.filter((j) => (j.data as { userId?: string }).userId === userId);
      for (const job of jobs) await job.remove();
      await e.t.db.update(connections).set({ watchLeaseUntil: null }).where(eq(connections.userId, userId));
      return mine.map((j) => (j.data as { trigger: string }).trigger);
    };
    clock = new Date();
    await e.t.db.update(connections).set({ nextWatchAt: null, nextCalendarWatchAt: null }).where(eq(connections.userId, userId));
    expect(await triggers()).toEqual(['mail']);
    await e.t.db.update(connections).set({ nextWatchAt: clock }).where(eq(connections.userId, userId));
    expect(await triggers()).toEqual(['calendar']);
  });

  it('제안 쪽이 답하지 않아도 확인 위치는 넘기고, 그 묶음은 돌아온 뒤에 본다', async () => {
    clock = new Date();
    // 앞 시험의 알림은 하루 한도를 채운다.
    await e.t.db.delete(schedules).where(eq(schedules.userId, userId));
    await check();
    const cursor = async () => {
      const [c] = await e.t.db.select({ cursors: connections.cursors }).from(connections).where(eq(connections.userId, userId));
      return { mail: watchCursor<{ readAt?: string }>(c!.cursors, 'mail')?.readAt, calendar: watchCursor<{ checkedAt?: string }>(c!.cursors, 'calendar')?.checkedAt };
    };
    const start = new Date(Date.now() + 12 * 86_400_000).toISOString();
    const due = new Date(Date.now() + 20 * 86_400_000);
    await mail('한지우 <jiwoo@example.com>', '보증 서류', `${due.getUTCMonth() + 1}월 ${due.getUTCDate()}일까지 서류를 제출해 주세요. 제출 기한을 지켜 주세요.`);
    await fetch(`${google.url}/__dev/calendar`, { method: 'POST', body: JSON.stringify({ account, id: 'rent', summary: '월세 납부 마감', start: { dateTime: start }, end: { dateTime: start } }) });
    const deadlineOf = async () => (await e.t.db.select().from(schedules).where(eq(schedules.userId, userId))).map((s) => (s.target as { subject?: string } | null)?.subject);
    const providers = deps.connect.personalDataProviders;
    deps.connect.personalDataProviders = [];
    clock = new Date(clock.getTime() + 60_000);
    try {
      await check();
    } finally {
      deps.connect.personalDataProviders = providers;
    }
    expect(await cursor()).toEqual({ mail: clock.toISOString(), calendar: clock.toISOString() });
    expect(await deadlineOf()).not.toContain('월세 납부 마감');
    clock = new Date(clock.getTime() + 60_000);
    await check();
    expect(await deadlineOf()).toEqual(expect.arrayContaining(['월세 납부 마감', '보증 서류']));
  });

  it('끈 사람과 끈 낱말에는 만들지 않는다', async () => {
    const owner = await newSettingUser(e);
    const date = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
    await applyProactive(deps, owner, { on: false, kinds: [], mute: { type: 'word', value: '회비' } });
    expect(await createDeadlines(deps, owner, [{ key: 'a', date, subject: '회비 납부' }])).toEqual([]);
    await applyProactive(deps, owner, { on: false, kinds: ['deadline'] });
    expect(await createDeadlines(deps, owner, [{ key: 'b', date, subject: '서류 제출' }])).toEqual([]);
  });
});

describe('먼저 말하기: 일정 살피기', { timeout: 30_000 }, () => {
  beforeAll(async () => {
    await e.t.db.delete(automationUsage).where(eq(automationUsage.userId, userId));
    await e.t.db.delete(pendingActions).where(eq(pendingActions.userId, userId));
    await e.t.db.delete(suggestionSeen).where(eq(suggestionSeen.userId, userId));
    await e.t.db.update(users).set({ proactiveOff: {}, proactiveMutes: [] }).where(eq(users.id, userId));
    clock = new Date();
    await check();
  });

  // 30일 뒤 서울의 날짜와 시각.
  const at = (time: string) => `${new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)}T${time}:00+09:00`;
  const put = (id: string, summary: string, from: string, to: string) =>
    fetch(`${google.url}/__dev/calendar`, { method: 'POST', body: JSON.stringify({ account, id, summary, start: { dateTime: at(from) }, end: { dateTime: at(to) } }) });
  const clashes = async () => (await suggestions()).filter((a) => (a.payload as SuggestionPayload).type === 'clash');

  it('제안한 일정이 캘린더에 들어가면 닫고, 답이 남은 것은 답장 제안으로 남긴다', async () => {
    const day = at('09:00').slice(0, 10);
    const add = async (title: string, time: string, reply: boolean) => {
      const payload: SuggestionPayload = { type: 'event', posted: true, event: { title, start: `${day}T${time}`, end: `${day}T${time.replace(':00', ':30')}`, place: null }, ...(reply ? { reply: true as const, who: '김하늘', subject: title } : {}) };
      const [s] = await e.t.db.insert(pendingActions).values({ userId, kind: 'suggestion', payload, expiresAt: new Date(clock.getTime() + 3_600_000) }).returning({ id: pendingActions.id });
      const [card] = await e.t.db.insert(pendingActions).values({ userId, kind: 'calendar_add', payload: { suggestionId: s!.id } }).returning({ id: pendingActions.id });
      return { suggestion: s!.id, card: card!.id };
    };
    const only = await add('저녁 약속', '19:00', false);
    const both = await add('아침 회의', '08:00', true);
    await put('supper', '저녁 약속', '19:00', '19:30');
    await put('standup', '아침 회의', '08:00', '08:30');
    await check();
    const row = async (id: string) => (await e.t.db.select().from(pendingActions).where(eq(pendingActions.id, id)))[0]!;
    expect((await row(only.suggestion)).state).toBe('dismissed');
    expect((await row(only.card)).state).toBe('dismissed');
    expect(await row(both.suggestion)).toMatchObject({ state: 'open', payload: { type: 'reply' } });
    expect((await row(both.card)).state).toBe('dismissed');
  });

  it('겹치는 새 일정 → 제안, 「옮겨 줘」 → 어느 것을 언제로 옮길지 묻는다', async () => {
    await put('dentist', '치과', '15:00', '16:00');
    await check();
    expect(await clashes()).toEqual([]);
    await put('meet', '거래처 미팅', '15:30', '16:30');
    await check();
    await check();
    const [suggestion] = await clashes();
    expect(await clashes()).toHaveLength(1);
    const [, month, day] = at('15:00').slice(0, 10).split('-').map(Number);
    expect(await bubbles()).toContainEqual(expect.objectContaining({ text: `${month}월 ${day}일 일정 둘이 겹쳐요. 하나를 옮길까요?`, external: true }));
    await moveSuggestion(deps, userId, suggestion!.id, ['open'], 'approved', null);
    await runConnectJob(features, { kind: 'suggestion', userId, actionId: suggestion!.id });
    expect(await bubbles()).toContainEqual(expect.objectContaining({ text: '「거래처 미팅」(15:30)·「치과」(15:00) 가운데 어느 일정을 언제로 옮길까요?', external: true }));
    expect((await clashes())[0]!.state).toBe('done');
  });

  it('옮겨서 겹치지 않으면 제안을 닫고, 같은 일정은 다시 말하지 않는다', async () => {
    await put('lunch', '점심', '12:00', '13:00');
    await put('call', '전화', '12:30', '13:30');
    await check();
    const open = (await clashes()).filter((a) => a.state === 'open');
    expect(open).toHaveLength(1);
    await put('call', '전화', '17:00', '18:00');
    await check();
    expect((await clashes()).filter((a) => a.state === 'open')).toEqual([]);
    await put('call', '전화', '12:30', '13:30');
    await check();
    expect((await clashes()).filter((a) => a.state === 'open')).toEqual([]);
  });
});

describe('먼저 말하기: 말로 답하기', () => {
  const setup = async () => {
    const owner = await newSettingUser(e);
    clock = new Date();
    const add = async (payload: SuggestionPayload, minute: number) =>
      (await e.t.db.insert(pendingActions).values({ userId: owner, kind: 'suggestion', payload, createdAt: new Date(clock.getTime() - (10 - minute) * 60_000), expiresAt: new Date(clock.getTime() + 3_600_000) }).returning({ id: pendingActions.id }))[0]!.id;
    const held = await add({ type: 'reply', held: true, who: '보류', subject: '모아 둔 메일' }, 0);
    const reply = await add({ type: 'reply', posted: true, who: '김하늘', subject: '견적 「확인」' }, 1);
    const event = await add({ type: 'event', posted: true, sender: '강태오 <taeo@example.com>', event: { title: '저녁 약속', start: '2027-02-03T19:00', end: '2027-02-03T20:00', place: null } }, 2);
    const [card] = await e.t.db.insert(pendingActions).values({ userId: owner, kind: 'calendar_add', payload: { suggestionId: event } }).returning({ id: pendingActions.id });
    const clash = await add({ type: 'clash', posted: true, events: [{ id: 'a', title: '미팅', start: '2027-02-04T15:30:00+09:00', end: '2027-02-04T16:30:00+09:00' }, { id: 'b', title: '치과', start: '2027-02-04T15:00:00+09:00', end: '2027-02-04T16:00:00+09:00' }] }, 3);
    const tools = (userText: string) => suggestionTools(deps, { userId: owner, messageId: randomUUID(), userText });
    const answer = async (id: string, said: string, value: 'yes' | 'no' | 'later') => {
      const [out] = await (await tools(said))!.run([{ id: 'c1', name: 'answer_suggestion', input: { id, answer: value, quote: said } }]);
      return out!;
    };
    const state = async (id: string) => (await e.t.db.select({ state: pendingActions.state }).from(pendingActions).where(eq(pendingActions.id, id)))[0]!.state;
    return { held, reply, event, clash, card: card!.id, tools, answer, state };
  };

  it('올린 제안의 내용을 바깥 글 표시 안에 싣고, 아직 보여 주지 않은 제안은 수락되지 않는다', async () => {
    const t = await setup();
    const got = (await t.tools('두 번째 거'))!;
    const guide = got.guides!.join('\n');
    expect(guide).not.toContain(t.held);
    expect(guide).toContain('「보낸이: 김하늘\n제목: 견적 『확인』」');
    expect(guide).toMatch(/「일정: 저녁 약속\n때: 2027-02-03 19:00\n/);
    expect(guide).toMatch(/「일정 1: 미팅 \(2027-02-04 15:30~16:30\)\n/);
    expect(got.plain).toBe(false);
    expect(got.marks).toMatchObject({ tainted: true });
    expect(await t.answer(t.held, '응 써 줘', 'yes')).toMatchObject({ ok: false });
    expect(await t.state(t.held)).toBe('open');
  });

  it('미루는 말은 제안을 닫지 않고, 일정만 있는 제안은 카드를 대신 누르지 않으며 거절하면 카드와 함께 닫는다', async () => {
    const t = await setup();
    expect(await t.answer(t.reply, '나중에', 'later')).toMatchObject({ ok: true });
    expect(await t.state(t.reply)).toBe('open');
    expect(await t.answer(t.event, '응 넣어 줘', 'yes')).toMatchObject({ ok: true, text: expect.stringContaining('카드') });
    expect(await t.state(t.event)).toBe('open');
    expect(await t.state(t.card)).toBe('open');
    expect(await t.answer(t.event, '그건 됐어', 'no')).toMatchObject({ ok: true });
    expect(await t.state(t.event)).toBe('dismissed');
    expect(await t.state(t.card)).toBe('dismissed');
  });
});
