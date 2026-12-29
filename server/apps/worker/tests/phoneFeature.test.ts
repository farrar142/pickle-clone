// 연습 전화 걸기(명세 07 §5·§8). 모델은 목 모델, LiveKit·음성 게이트웨이는 가짜, 시계는 주입한다.
import { phoneWhen } from '@pickle/protocol';
import { asc, eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { calls, cards, messages, pendingActions, phoneCalls, pickles, users } from '@pickle/db';
import { phoneDayStart, postMessage } from '@pickle/events';
import { CALL_LIMITS, loadCallSettings, type PhoneCallCardState } from '@pickle/protocol';
import { StubVoiceGateway } from '@pickle/voice/testing';
import { loadChatTools, loadTaskTools, type FeatureDeps, type Features } from '../src/feature.js';
import { createTurnRunner } from '../src/turn.js';
import { CALL_CARD_TEXT, CARD_TEXT, DIALING_TEXT, needsCard, parsePhoneCall, phoneFeature, type PhoneRequest } from '../src/voice/phoneFeature.js';
import { scriptedRouter, textReply, toolReply } from './computerHelpers.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';

const env = {
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'practice', CALLS_MAX_CONCURRENT: '1',
};

let e: Env;
let deps: FeatureDeps;
let features: Features;
let clock: Date;
const jobs: Array<{ queue: string; jobId: string; delay?: number }> = [];
const pushed: object[] = [];
const record = (queue: string) => ({ add: async (_n: string, _d: unknown, o: { jobId: string; delay?: number }) => void jobs.push({ queue, ...o }) as never });
const queues = { phone: record('phone'), voice: record('voice') } as never as Env['queues'];
const feature = phoneFeature({ settings: loadCallSettings(env), queues, gateway: new StubVoiceGateway() });

let next: Array<{ id: string; name: string; input: unknown }> = [];
const scripted = scriptedRouter((p) => (p.roles.at(-1) === 'tool' ? textReply('알겠어요') : toolReply(next, '지금 걸어 드릴게요')));

beforeAll(async () => {
  e = await createEnv();
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: scripted.router, queues: e.queues, connect: undefined as never, push: { sendNotice: async (_u: string, d: object) => void pushed.push(d) } as never };
  features = { list: [feature], deps };
});
afterAll(async () => e.close());
// 통화 자리는 서버 전체에 하나라 시험마다 비운다.
beforeEach(async () => {
  clock = new Date('2026-12-23T03:00:00Z');
  jobs.length = pushed.length = 0;
  await e.t.db.update(calls).set({ status: 'ended' }).where(ne(calls.status, 'ended'));
  await e.t.db.delete(phoneCalls);
  await e.t.db.delete(pendingActions);
});

async function newUser(autonomy = 'ask_when_needed'): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  await e.t.db.update(pickles).set({ autonomy }).where(eq(pickles.userId, userId));
  return userId;
}
const said = async (userId: string, text: string, clientId: string = crypto.randomUUID()) => (await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId })).message.id;
const ask = { contact: '치과', purpose: '진료 시간 묻기', quote: '치과에 전화해' };
async function say(userId: string, input: object = ask) {
  next = [{ id: crypto.randomUUID(), name: 'phone_call', input }];
  await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, await said(userId, '치과에 전화해 줘'));
}
const texts = async (userId: string) =>
  (await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).filter((m) => m.role === 'pickle' && m.kind === 'text').map((m) => (m.body as { text: string }).text);
const phones = (userId: string) => e.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, userId)).orderBy(asc(phoneCalls.createdAt));
const queued = async (userId: string, at = clock) =>
  (await e.t.db.insert(phoneCalls).values({ userId, label: '치과', purpose: '묻기', status: 'queued', queuedAt: at }).returning())[0]!;
const job = (p: { id: string; userId: string }) => feature.phoneJob!(deps, { phoneCallId: p.id, userId: p.userId });

describe('카드 없이 거는 조건', () => {
  const request: PhoneRequest = { label: '치과', purpose: '묻기', terms: {}, disclose: [], quote: '전화해' };
  const free = { autonomy: 'ask_when_needed', request, said: '치과에 전화해 줘', inCall: false, readOutside: false };
  it('모두 만족할 때만 카드가 없다', () => {
    expect(needsCard(free)).toBe(false);
    for (const over of [
      { autonomy: 'ask_always' }, { autonomy: 'ask_irreversible' }, { inCall: true }, { readOutside: true }, { said: '' },
      { request: { ...request, terms: { people: 2 } } }, { request: { ...request, disclose: ['이름'] } }, { request: { ...request, quote: '예약해' } },
    ]) expect(needsCard({ ...free, ...over })).toBe(true);
  });
  it('정해진 꼴만 받고 전화번호는 남기지 않는다. 어긋난 조건은 버리지 않고 거절한다', () => {
    expect(parsePhoneCall({ contact: '치과', purpose: '010-1234-5678 로 묻기', terms: { date: '2026-12-25', people: 2 } })).toMatchObject({ purpose: '○○○ 로 묻기', terms: { date: '2026-12-25', people: 2 } });
    for (const bad of [{ terms: { price: 1000 } }, { terms: { date: '2026-02-30' } }, { disclose: ['비밀번호 1234'] }, { contact: '02-123-4567' }]) {
      expect(parsePhoneCall({ contact: '치과', purpose: '묻기', ...bad })).toBeNull();
    }
  });
  it('하루는 사용자 시간대의 새벽 4시에 바뀐다', () => {
    expect(phoneDayStart(new Date('2026-12-23T18:59:00Z'), 'Asia/Seoul').toISOString()).toBe('2026-12-22T19:00:00.000Z');
    expect(phoneDayStart(new Date('2026-12-23T19:00:00Z'), 'Asia/Seoul').toISOString()).toBe('2026-12-23T19:00:00.000Z');
  });
});

describe('phone_call 도구', () => {
  it('대화 차례에만 있고, 회선이 꺼지면 없다', async () => {
    const userId = await newUser();
    const ctx = { userId, messageId: await said(userId, '안녕'), userText: '안녕' };
    expect((await loadChatTools(features, ctx)).has('phone_call')).toBe(true);
    expect((await loadTaskTools(features, { userId, taskId: crypto.randomUUID() })).has('phone_call')).toBe(false);
    const off = phoneFeature({ settings: loadCallSettings({ ...env, PHONE_LINE: 'off' }), queues });
    expect(await off.chatTools!(deps, ctx)).toBeNull();
  });

  it('조건 없는 묻기는 바로 줄 세우고 고정 문구만 남긴다(도구 앞 모델 글 없음)', async () => {
    const userId = await newUser();
    await say(userId);
    expect(await texts(userId)).toEqual([DIALING_TEXT]);
    const [phone] = await phones(userId);
    expect(phone).toMatchObject({ status: 'queued', practice: true, label: '치과' });
    expect(jobs).toEqual([{ queue: 'phone', jobId: `phone-${phone!.id}` }]);
  });

  it('조건이 있으면 카드를 올리고, 24시간 뒤 닫으며 전화를 취소한다', async () => {
    const userId = await newUser();
    await say(userId, { ...ask, terms: { date: '2026-12-25', time: '19:00', people: 2 } });
    expect(await texts(userId)).toEqual([CARD_TEXT]);
    const card = async () => (await e.t.db.select().from(cards).where(eq(cards.userId, userId)))[0]!.state as PhoneCallCardState;
    expect(await card()).toMatchObject({ title: '연습 전화를 걸까요?', approveLabel: '연습 전화 걸기', status: 'open', rows: [{ value: '치과' }, { value: '진료 시간 묻기' }, { value: '12월 25일 오후 7시 · 2명' }, { value: '없음' }] });
    expect(jobs).toEqual([]);
    clock = new Date(clock.getTime() + 24 * 3_600_000);
    await feature.sweep!(deps);
    expect(await card()).toMatchObject({ status: 'expired' });
    expect((await phones(userId))[0]).toMatchObject({ status: 'cancelled' });
  });

  it('통화 차례는 늘 카드이고 말풍선은 음성 에이전트에 맡긴다', async () => {
    const userId = await newUser();
    const [call] = await e.t.db.insert(calls).values({ userId, kind: 'user' }).returning();
    const messageId = await said(userId, '치과에 전화해 줘', `call:${call!.id}:1`);
    const tools = await loadChatTools(features, { userId, messageId, userText: '' });
    const [result] = await tools.run([{ id: '1', name: 'phone_call', input: ask }]);
    expect(result).toMatchObject({ endsTurn: true, fallback: CALL_CARD_TEXT });
    expect(await texts(userId)).toEqual([]);
    expect((await phones(userId))[0]).toMatchObject({ status: 'awaiting_approval', fromCallId: call!.id });
  });
});

describe('phone 큐', () => {
  it('거는 중으로 만들고 알린 뒤, 60초 안에 받지 않으면 응답 없음이다', async () => {
    const userId = await newUser();
    const phone = await queued(userId);
    await job(phone);
    const [calling] = await phones(userId);
    expect(calling).toMatchObject({ status: 'calling', calledAt: clock });
    expect(jobs).toEqual([{ queue: 'voice', jobId: `call-${calling!.callId}` }, { queue: 'phone', jobId: `phone-ring-${phone.id}`, delay: 60_000 }]);
    expect(pushed).toEqual([{ type: 'phone', phoneCallId: phone.id, title: '연습 전화', body: '치과 역할로 받아 주세요', ringing: '1' }]);
    await job(phone);
    expect((await phones(userId))[0]!.status).toBe('calling');
    clock = new Date(clock.getTime() + CALL_LIMITS.phoneRingMs);
    await job(phone);
    expect((await phones(userId))[0]!.status).toBe('no_answer');
    expect((await e.t.db.select().from(calls).where(eq(calls.id, calling!.callId!)))[0]).toMatchObject({ status: 'ended' });
    // 결과 알림은 같은 전화 id 라 앱에서 걸려 온 알림의 칸을 덮는다.
    expect(pushed.at(-1)).toEqual({ type: 'phone', phoneCallId: phone.id, title: '연습 전화', body: '치과 · 응답 없음' });
  });

  it('울리는 중에 취소한 전화에는 결과 알림이 없다', async () => {
    const userId = await newUser();
    const phone = await queued(userId);
    await job(phone);
    await e.t.db.update(phoneCalls).set({ status: 'cancelled', endedAt: clock }).where(eq(phoneCalls.id, phone.id));
    clock = new Date(clock.getTime() + CALL_LIMITS.phoneRingMs);
    await job(phone);
    await feature.sweep!(deps);
    expect(pushed).toHaveLength(1);
  });

  it('내 통화가 살아 있거나 자리가 없으면 줄에 서고, 60분이 지나면 연결 실패다', async () => {
    const [me, other] = [await newUser(), await newUser()];
    const phone = await queued(me);
    for (const userId of [me, other]) {
      await e.t.db.update(calls).set({ status: 'ended' }).where(ne(calls.status, 'ended'));
      await e.t.db.insert(calls).values({ userId, kind: 'user' });
      await job(phone);
      expect((await phones(me))[0]!.status).toBe('queued');
    }
    clock = new Date(clock.getTime() + CALL_LIMITS.phoneQueueMs);
    await feature.sweep!(deps);
    expect((await phones(me))[0]!.status).toBe('failed');
  });

  it('하루 10통을 다 쓰면 걸지 않고, 도구도 그렇게 말한다', async () => {
    const userId = await newUser();
    await e.t.db.insert(phoneCalls).values(Array.from({ length: 10 }, () => ({ userId, label: '', purpose: '', status: 'completed' as const, calledAt: clock, deletedAt: clock })));
    const phone = await queued(userId);
    await job(phone);
    expect((await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, phone.id)))[0]!.status).toBe('failed');
    await say(userId);
    // 걸지 못하고 끝난 전화의 결과 말풍선이 먼저 있다.
    expect(await texts(userId)).toEqual([expect.stringContaining('연결 실패'), '오늘 걸 수 있는 횟수를 다 썼어요']);
  });
});

describe('조건의 날짜·시각 표시', () => {
  it('24시간 값을 오전·오후로 보인다', () => {
    expect(phoneWhen('2026-12-30', '15:00')).toBe('12월 30일 오후 3시');
    expect(phoneWhen(undefined, '00:30')).toBe('오전 12시 30분');
    expect(phoneWhen(undefined, '12:00')).toBe('오후 12시');
    expect(phoneWhen('2026-01-05')).toBe('1월 5일');
  });
});
