// 실제 전화의 걸기 직전 검사·사용 장부·줄(명세 14 §7·§10). 회선·음성은 가짜, 시계는 주입한다.
import { and, asc, eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { calls, cards, messages, phoneBlocks, phoneCalls, phoneUsage, users } from '@pickle/db';
import { blockPhoneNumber, checkRealPhone, forgetBlockEvidence, insertPhoneCallCard, markPhoneDialed, phoneMinutes, phoneNumberHash, settlePhoneUsage, saveMyPhoneNumber } from '@pickle/events';
import { loadCallSettings, PHONE_NIGHT_CARD_TEXT, PHONE_NOT_CONNECTED_TEXT, PHONE_NUMBER_CHANGED_CARD_TEXT } from '@pickle/protocol';
import { StubVoiceGateway } from '@pickle/voice/testing';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { MODE_CHANGED_TEXT, phoneFeature } from '@pickle/core/phone/phoneFeature.js';
import { ASKING_PUSH_BODY } from '@pickle/core/phone/phoneResult.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const env = {
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', 
  PHONE_LINE: 'sip', PHONE_CARRIER: 'fake', PHONE_FAKE_ALLOW: '1', PHONE_SIP_HOST: 'sip.test', PHONE_SIP_USERNAME: 'u', PHONE_SIP_PASSWORD: 'p', PHONE_SIP_NUMBER: '07000000000',
  PHONE_SIP_PUBLIC_IP: '192.0.2.1', PHONE_NUMBER_HASH_KEY: 'hash-key', PHONE_MONTHLY_MINUTES: '12',
};
const settings = loadCallSettings(env);
const plan = settings.phonePlan;
const kst = (s: string): Date => new Date(`${s}+09:00`);
const hash = (n: string) => phoneNumberHash(n, 'hash-key');

let e: Env;
let deps: FeatureDeps;
let clock: Date;
const jobs: Array<{ queue: string; jobId: string }> = [];
const pushed: Array<{ body?: string }> = [];
const record = (queue: string) => ({ add: async (_n: string, _d: unknown, o: { jobId: string }) => void jobs.push({ queue, jobId: o.jobId }) as never });
const queues = { phone: record('phone'), voice: record('voice') } as never as Env['queues'];
const gateway = new StubVoiceGateway();
const feature = phoneFeature({ settings, queues, gateway });

beforeAll(async () => {
  e = await createEnv();
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: undefined as never, queues: e.queues, connect: undefined as never, push: { sendNotice: async (_u: string, d: object) => void pushed.push(d) } as never };
});
afterAll(async () => e.close());
beforeEach(async () => {
  clock = kst('2026-12-23T12:00:00');
  jobs.length = pushed.length = 0;
  gateway.maxSessions = gateway.sessions = undefined;
  await e.t.db.update(calls).set({ status: 'ended' }).where(ne(calls.status, 'ended'));
  await e.t.db.delete(phoneUsage);
  await e.t.db.delete(phoneCalls);
  await e.t.db.delete(phoneBlocks);
});

let seq = 0;
async function phone(over: Partial<typeof phoneCalls.$inferInsert> = {}) {
  const userId = over.userId ?? (await newSettingUser(e));
  const number = over.number ?? `02${String(3_000_000 + ++seq)}`;
  return (await e.t.db.insert(phoneCalls).values({ userId, practice: false, label: '치과', purpose: '묻기', number, numberSource: 'user', numberHash: hash(number), status: 'queued', queuedAt: clock, createdAt: clock, ...over }).returning())[0]!;
}
type Phone = Awaited<ReturnType<typeof phone>>;
const job = (p: Phone) => feature.phoneJob!(deps, { phoneCallId: p.id, userId: p.userId });
const row = async (p: Phone) => (await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, p.id)))[0]!;
const usage = () => e.t.db.select().from(phoneUsage).orderBy(asc(phoneUsage.createdAt));
const texts = async (userId: string) =>
  (await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'), eq(messages.kind, 'text'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
/** 지난 통화가 [minutes] 분을 썼다. */
const spent = (minutes: number, settled = true) =>
  e.t.db.insert(phoneUsage).values({ callId: crypto.randomUUID(), direction: 'outbound', periodStart: kst('2026-12-01T00:00:00'), reservedMinutes: minutes, billedMinutes: settled ? minutes : 0, createdAt: clock, settledAt: settled ? clock : null });

describe('실제 전화 걸기', () => {
  it('통화를 만들고 분을 잡아 voice 에 넘긴다. INVITE 는 한 번만 적고 정산도 한 번이다', async () => {
    const p = await phone();
    await job(p);
    const made = await row(p);
    expect(made).toMatchObject({ status: 'dialing', dialedAt: null });
    expect(await usage()).toMatchObject([{ callId: made.callId, reservedMinutes: 5, dialedAt: null, settledAt: null }]);
    expect(jobs).toEqual([{ queue: 'voice', jobId: `call-${made.callId}` }]);

    const at = { callId: made.callId!, now: clock };
    expect(await Promise.all([markPhoneDialed(e.t.db, at, plan), markPhoneDialed(e.t.db, at, plan)])).toEqual(expect.arrayContaining([true, false]));
    expect((await row(p)).dialedAt).toEqual(clock);
    expect(await settlePhoneUsage(e.t.db, { callId: made.callId!, answeredSeconds: 61, now: clock })).toBe(true);
    expect(await settlePhoneUsage(e.t.db, { callId: made.callId!, answeredSeconds: 300, now: clock })).toBe(false);
    expect(await usage()).toMatchObject([{ billedMinutes: 2 }]);

    const live = { type: 'phone_live', phoneCallId: p.id, title: '전화 대행' };
    expect(pushed).toEqual([{ ...live, body: '치과에 전화하고 있어요' }]);
    // 주인에게 묻는 동안의 알림은 소리 나는 `phone` 이다.
    await e.t.db.update(phoneCalls).set({ status: 'waiting_owner' }).where(eq(phoneCalls.id, p.id));
    await job(p);
    expect(pushed.at(-1)).toMatchObject({ type: 'phone', phoneCallId: p.id, body: ASKING_PUSH_BODY });
    // 끝나면 진행 중 알림부터 지운다.
    pushed.length = 0;
    await e.t.db.update(phoneCalls).set({ status: 'cancelled' }).where(eq(phoneCalls.id, p.id));
    await job(p);
    expect(pushed).toEqual([{ type: 'phone_live', phoneCallId: p.id, title: '', ended: '1' }]);
  });

  it('두 통이 같이 걸려도 월 분을 넘게 잡지 않고, 정산을 기다려 건다', async () => {
    await spent(6);
    const [a, b] = [await phone(), await phone()];
    await Promise.all([job(a), job(b)]);
    expect((await usage()).filter((u) => !u.settledAt).reduce((n, u) => n + u.reservedMinutes, 0)).toBeLessThanOrEqual(7);
    expect((await phoneMinutes(e.t.db, plan, clock)).left).toBeGreaterThanOrEqual(0);
    expect((await Promise.all([row(a), row(b)])).map((p) => p.status).sort()).toEqual(['dialing', 'queued']);
  });

  it('짧게 남으면 남은 만큼 잡고, 잡힌 분 때문이면 기다리고, 정산된 분 때문이면 취소한다', async () => {
    await spent(8, false);
    const p = await phone();
    await job(p);
    expect((await usage()).at(-1)).toMatchObject({ reservedMinutes: 4 });

    await e.t.db.delete(phoneUsage);
    await spent(11, false);
    pushed.length = 0;
    const waiting = await phone();
    await job(waiting);
    await feature.sweep!(deps);
    expect((await row(waiting)).status).toBe('queued');
    await e.t.db.update(phoneUsage).set({ billedMinutes: 11, settledAt: clock });
    await feature.sweep!(deps);
    expect((await row(waiting)).status).toBe('cancelled');
    expect(await texts(waiting.userId)).toEqual(['이번 달 실제 전화 시간을 다 썼어요. 1월 1일부터 다시 걸 수 있어요.']);
    expect(pushed).toHaveLength(1);
  });

  it('하루 3통·같은 번호 3통은 지운 기록까지 세고, 차단한 번호는 걸지 않는다', async () => {
    const userId = await newSettingUser(e);
    for (let n = 0; n < 3; n++) await phone({ userId, status: 'completed', dialedAt: clock, deletedAt: clock });
    const fourth = await phone({ userId });
    await job(fourth);
    expect(await texts(userId)).toEqual(['실제 전화는 하루 3통까지예요. 내일 다시 부탁해 주세요.']);

    for (let n = 0; n < 3; n++) await phone({ number: '025550000', status: 'completed', dialedAt: clock });
    const same = await phone({ number: '025550000' });
    await job(same);
    expect(await texts(same.userId)).toEqual(['이 번호에는 오늘 더 걸 수 없어요.']);

    await blockPhoneNumber(e.t.db, hash('025551111'), '전화하지 마세요', clock);
    const blocked = await phone({ number: '025551111' });
    await job(blocked);
    expect((await row(blocked)).status).toBe('cancelled');
    await forgetBlockEvidence(e.t.db, new Date(clock.getTime() + 91 * 24 * 60 * 60_000));
    expect(await e.t.db.select().from(phoneBlocks)).toMatchObject([{ evidence: null }]);
    expect(await usage()).toEqual([]);
  });

  it('줄에서 60분이 지나거나 밤 9시를 넘기면 걸지 않는다', async () => {
    const late = await phone({ queuedAt: new Date(clock.getTime() - 60 * 60_000) });
    await job(late);
    expect(await texts(late.userId)).toEqual([PHONE_NOT_CONNECTED_TEXT]);
    clock = kst('2026-12-23T21:00:00');
    const night = await phone({ shareNumber: true, leaveNumber: true });
    await saveMyPhoneNumber(e.t.db, { userId: night.userId, number: '01012345678', secret: 'k', now: clock });
    await feature.sweep!(deps);
    const all = await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, night.userId));
    expect(all.map((p) => p.status).sort()).toEqual(['awaiting_approval', 'cancelled']);
    expect(await e.t.db.select().from(cards).where(eq(cards.userId, night.userId))).toMatchObject([{ state: { when: 'morning', approveLabel: '아침 8시에 걸기', shareDefault: true } }]);
    expect(all.find((p) => p.status === 'awaiting_approval')).toMatchObject({ shareNumber: true, leaveNumber: true });
    expect(await texts(night.userId)).toEqual([PHONE_NIGHT_CARD_TEXT]);
    expect(await usage()).toEqual([]);
  });

  it('밤에 「지금 걸기」를 누른 전화는 줄에서도 청소에서도 그대로 건다. 통수 제한은 같다', async () => {
    clock = kst('2026-12-23T23:00:00');
    const p = await phone({ nightOk: true });
    await feature.sweep!(deps);
    expect((await row(p)).status).toBe('queued');
    await job(p);
    expect((await row(p)).status).toBe('dialing');

    const userId = await newSettingUser(e);
    for (let n = 0; n < 3; n++) await phone({ userId, status: 'completed', dialedAt: clock });
    const fourth = await phone({ userId, nightOk: true });
    await job(fourth);
    expect((await row(fourth)).status).toBe('cancelled');
  });

  it('승인한 뒤에 내 번호가 바뀌었으면 걸지 않고 새 카드로 다시 묻는다', async () => {
    const userId = await newSettingUser(e);
    await saveMyPhoneNumber(e.t.db, { userId, number: '01099998888', secret: 'hash-key', now: clock });
    const p = await phone({ userId, shareNumber: true, sharedNumberHash: hash('01012345678') });
    await job(p);
    expect((await row(p)).status).toBe('cancelled');
    expect(await e.t.db.select().from(phoneCalls).where(and(eq(phoneCalls.userId, userId), eq(phoneCalls.status, 'awaiting_approval')))).toMatchObject([{ shareNumber: true, sharedNumberHash: null, nightOk: false }]);
    expect(await texts(userId)).toEqual([PHONE_NUMBER_CHANGED_CARD_TEXT]);
    expect(await usage()).toEqual([]);
  });

  it('전화 방식이 바뀌면 다른 방식의 열린 카드·줄·예약만 닫는다', async () => {
    const card = await phone({ practice: true, status: 'awaiting_approval' });
    await e.t.db.transaction((tx) => insertPhoneCallCard(tx, { userId: card.userId, phoneCallId: card.id, values: { label: '치과', purpose: '묻기', terms: {}, disclose: [] }, now: clock }));
    const waiting = await phone({ practice: true, status: 'queued' });
    const booked = await phone({ practice: true, status: 'scheduled', scheduledAt: clock });
    const real = await phone({ status: 'scheduled', scheduledAt: kst('2026-12-24T08:00:00') });
    await feature.sweep!(deps);
    for (const p of [card, waiting, booked]) expect((await row(p)).status).toBe('cancelled');
    expect((await row(real)).status).toBe('scheduled');
    expect(await texts(waiting.userId)).toEqual([MODE_CHANGED_TEXT]);
    expect(await e.t.db.select().from(cards).where(eq(cards.userId, card.userId))).toMatchObject([{ state: { statusText: MODE_CHANGED_TEXT } }]);
  });

  it('아침 8시에 승인한 순서로 줄 서고 앞 전화부터 건다', async () => {
    clock = kst('2026-12-23T22:00:00');
    const at = kst('2026-12-24T08:00:00');
    const second = await phone({ status: 'scheduled', scheduledAt: at, queuedAt: kst('2026-12-23T21:30:00') });
    const first = await phone({ status: 'scheduled', scheduledAt: at, queuedAt: kst('2026-12-23T21:10:00') });
    await feature.sweep!(deps);
    expect((await row(first)).status).toBe('scheduled');
    clock = at;
    await feature.sweep!(deps);
    expect(jobs.map((j) => j.jobId)).toEqual([`phone-${first.id}`, `phone-${second.id}`]);
    await job(second);
    expect((await row(second)).status).toBe('queued');
    await job(first);
    expect((await row(first)).status).toBe('dialing');
  });
});

describe('동시 통화', () => {
  const appCall = async () => e.t.db.insert(calls).values({ userId: await newSettingUser(e), kind: 'user' });
  const statuses = async (...list: Phone[]) => (await Promise.all(list.map(row))).map((p) => p.status).sort();

  it('앱 통화는 회선을 쓰지 않아 다른 사용자의 전화가 걸린다', async () => {
    await appCall();
    await appCall();
    const p = await phone();
    await job(p);
    expect(await statuses(p)).toEqual(['dialing']);
  });

  it('정지된 계정의 줄 선 전화는 순서를 차지하지 않는다', async () => {
    const held = await phone({ queuedAt: new Date(clock.getTime() - 60_000) });
    await e.t.db.update(users).set({ suspendedAt: clock }).where(eq(users.id, held.userId));
    const p = await phone();
    await job(p);
    expect([(await row(held)).status, (await row(p)).status]).toEqual(['queued', 'dialing']);
  });

  it('동시에 승인해도 회선 수만큼만 걸고 나머지는 줄을 선다', async () => {
    const all = [await phone(), await phone(), await phone()];
    await Promise.all(all.map(job));
    expect(await statuses(...all)).toEqual(['dialing', 'dialing', 'queued']);
    expect(await usage()).toHaveLength(2);
  });

  it('남아 있는 걸어 온 전화의 통화는 회선 자리를 쓰지 않는다', async () => {
    const [old] = await e.t.db.insert(calls).values({ kind: 'inbound', status: 'active', createdAt: clock }).returning();
    await e.t.db.insert(phoneUsage).values({ callId: old!.id, direction: 'inbound', periodStart: clock, reservedMinutes: 3, createdAt: clock });
    const [a, b] = [await phone(), await phone()];
    await Promise.all([job(a), job(b)]);
    expect(await statuses(a, b)).toEqual(['dialing', 'dialing']);
  });

  it('같은 사용자의 실제 전화는 한 번에 한 통이고, 하루 통수는 동시에 눌러도 넘지 않는다', async () => {
    const userId = await newSettingUser(e);
    for (let n = 0; n < plan.perDay - 1; n++) await phone({ userId, status: 'completed', dialedAt: clock });
    const [a, b] = [await phone({ userId }), await phone({ userId })];
    await Promise.all([job(a), job(b)]);
    expect(await statuses(a, b)).toEqual(['dialing', 'queued']);
    const [first, second] = (await row(a)).status === 'dialing' ? [a, b] : [b, a];
    const made = await row(first);
    await markPhoneDialed(e.t.db, { callId: made.callId!, now: clock }, plan);
    await e.t.db.update(phoneCalls).set({ status: 'completed' }).where(eq(phoneCalls.id, first.id));
    await e.t.db.update(calls).set({ status: 'ended' }).where(eq(calls.id, made.callId!));
    await job(second);
    expect(await statuses(second)).toEqual(['cancelled']);
  });

  it('내 하루 통수는 새벽 4시에, 같은 번호의 상한은 0시에 새로 센다', async () => {
    const userId = await newSettingUser(e);
    for (let n = 0; n < plan.perDay; n++) await phone({ userId, status: 'completed', dialedAt: kst('2026-12-22T23:00:00') });
    for (let n = 0; n < 3; n++) await phone({ number: '025551111', status: 'completed', dialedAt: kst('2026-12-22T23:00:00') });
    const check = (who: string, number: string, at: string) =>
      checkRealPhone(e.t.db, { userId: who, number, source: 'user', now: kst(at), terms: {}, existing: null, nightOk: true }, { sip: { number: '07000000000', numberHashKey: 'hash-key' }, plan });
    expect(await check(userId, '025552222', '2026-12-23T03:59:00')).toMatchObject({ ok: false, reason: 'user_day' });
    expect(await check(userId, '025552222', '2026-12-23T04:00:00')).toMatchObject({ ok: true });
    expect(await check(await newSettingUser(e), '025551111', '2026-12-23T00:00:00')).toMatchObject({ ok: true });
  });

  it('같이 걸어도 차단한 번호는 걸지 않는다', async () => {
    await blockPhoneNumber(e.t.db, hash('025552222'), '전화하지 마세요', clock);
    const [blocked, open] = [await phone({ number: '025552222' }), await phone()];
    await Promise.all([job(blocked), job(open)]);
    expect([(await row(blocked)).status, (await row(open)).status]).toEqual(['cancelled', 'dialing']);
  });

  it('음성 게이트웨이의 자리가 회선보다 적으면 그 수까지만 건다', async () => {
    gateway.maxSessions = 1;
    const [a, b] = [await phone(), await phone()];
    await Promise.all([job(a), job(b)]);
    expect(await statuses(a, b)).toEqual(['dialing', 'queued']);
  });

  it('다른 서버가 게이트웨이 자리를 다 쓰고 있으면 기다린다', async () => {
    Object.assign(gateway, { maxSessions: 4, sessions: 4 });
    const p = await phone();
    await job(p);
    expect(await statuses(p)).toEqual(['queued']);
  });
});
