// 실제 전화의 사용 장부 청소(명세 14 §10): 단계마다 프로세스가 죽어도 잡은 분이 풀리고, 살아 있는 통화는 지우지 않는다.
import { randomBytes, randomUUID } from 'node:crypto';
import { Worker } from 'bullmq';
import { eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { calls, phoneCalls, phoneUsage } from '@pickle/db';
import { markPhoneDialed } from '@pickle/events';
import { loadCallSettings } from '@pickle/protocol';
import { createQueues, QUEUE_VOICE, type Queues } from '@pickle/queues';
import { LoopbackTransport, StubVoiceGateway } from '@pickle/voice/testing';
import { sweepCalls } from '../src/routes/calls.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const prefix = `t${randomBytes(4).toString('hex')}`;
const rooms = new LoopbackTransport();
const deleted: string[] = [];
const plan = { monthlyMinutes: 50, perDay: 3, planName: null, billingAnchor: null, lines: 2 };
let h: Harness;
let queues: Queues;
let ctx: Parameters<typeof sweepCalls>[0];

beforeAll(async () => {
  // 통화 기능을 꺼 둔 배포에서도 정산한다.
  h = await createHarness({}, { calls: loadCallSettings({}) });
  queues = createQueues(h.redis, { prefix });
  ctx = {
    db: h.t.db, redis: h.redis, calls: loadCallSettings({}), now: () => h.clock.now, voiceQueue: queues.voice,
    rooms: { deleteRoom: async (id: string) => void deleted.push(id) } as never,
  } as never;
});
afterAll(async () => {
  await queues.voice.obliterate({ force: true });
  await queues.close();
  await h.close();
});
beforeEach(async () => {
  await queues.voice.obliterate({ force: true });
  await h.t.db.update(calls).set({ status: 'ended' }).where(ne(calls.status, 'ended'));
  await h.t.db.delete(phoneUsage);
  await h.t.db.delete(phoneCalls);
  deleted.length = 0;
});

/** worker 가 「거는중」까지 만든 상태. */
async function dialing(userId?: string) {
  const owner = userId ?? (await newSession(h)).user.id;
  const at = new Date(h.clock.now);
  const [call] = await h.t.db.insert(calls).values({ userId: owner, kind: 'phone', createdAt: at }).returning();
  const [p] = await h.t.db.insert(phoneCalls).values({ userId: owner, practice: false, label: '치과', purpose: '묻기', number: '023334444', numberHash: 'h', status: 'dialing', callId: call!.id, calledAt: at }).returning();
  await h.t.db.insert(phoneUsage).values({ callId: call!.id, phoneCallId: p!.id, direction: 'outbound', periodStart: at, reservedMinutes: 5, createdAt: at });
  return { callId: call!.id, phoneId: p!.id, userId: owner };
}
const enqueue = (callId: string) => queues.voice.add('call', { callId, userId: 'u' }, { jobId: `call-${callId}` });
/** 작업을 집고 끝내지 않는 음성 에이전트. [die] 는 프로세스가 죽은 것처럼 닫고 잠금을 만료시킨다. */
async function agent(callId: string) {
  const connection = h.redis.duplicate();
  let picked!: () => void;
  const started = new Promise<void>((r) => (picked = r));
  const worker = new Worker(QUEUE_VOICE, () => (picked(), new Promise<void>(() => undefined)), { connection, prefix });
  await started;
  return {
    async die() {
      await worker.close(true);
      await h.redis.del(`${queues.voice.toKey(`call-${callId}`)}:lock`);
      connection.disconnect();
    },
  };
}
const state = async (c: { callId: string; phoneId: string }) => ({
  usage: (await h.t.db.select().from(phoneUsage).where(eq(phoneUsage.callId, c.callId)))[0]!,
  call: (await h.t.db.select().from(calls).where(eq(calls.id, c.callId)))[0]!.status,
  phone: (await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, c.phoneId)))[0]!.status,
});
const later = async (ms = 90_000) => {
  h.clock.now += ms;
  await sweepCalls(ctx);
};

describe('사용 장부 청소', () => {
  it('분만 잡고 작업을 넣기 전에 죽으면 90초 뒤 0분으로 닫는다', async () => {
    const c = await dialing();
    await later(89_000);
    expect((await state(c)).usage.settledAt).toBeNull();
    await later(1_000);
    expect(await state(c)).toMatchObject({ usage: { billedMinutes: 0 }, call: 'ended', phone: 'failed' });
    expect(deleted).toEqual([c.callId]);
  });

  it('작업을 아무도 집지 않으면 거두고 0분으로 닫는다', async () => {
    const c = await dialing();
    await enqueue(c.callId);
    await later();
    expect(await state(c)).toMatchObject({ usage: { billedMinutes: 0 }, call: 'ended' });
    expect(await queues.voice.getJob(`call-${c.callId}`)).toBeUndefined();
  });

  it.each([
    { stage: 'INVITE 를 적기 전', dialed: false, billed: 0 },
    { stage: 'INVITE 를 적은 뒤', dialed: true, billed: 5 },
  ])('에이전트가 $stage 에 죽으면 $billed 분이고, 다시 보내지 않는다', async ({ dialed, billed }) => {
    const c = await dialing();
    await enqueue(c.callId);
    const running = await agent(c.callId);
    if (dialed) expect(await markPhoneDialed(h.t.db, { callId: c.callId, now: new Date(h.clock.now) }, plan)).toBe(true);
    // 살아 있는 동안은 아무리 지나도 지우지 않는다. 울리는 중이라 `starting` 인 채다.
    await later(10 * 60_000);
    expect(await state(c)).toMatchObject({ usage: { settledAt: null }, call: 'starting', phone: 'dialing' });
    expect(deleted).toEqual([]);
    await running.die();
    await later(0);
    expect(await state(c)).toMatchObject({ usage: { billedMinutes: billed }, call: 'ended', phone: 'failed' });
    expect(await markPhoneDialed(h.t.db, { callId: c.callId, now: new Date(h.clock.now) }, plan)).toBe(false);
  });

  it('통화 중에 에이전트가 죽어도 정산하고 전화를 닫는다', async () => {
    const c = await dialing();
    await enqueue(c.callId);
    const running = await agent(c.callId);
    await markPhoneDialed(h.t.db, { callId: c.callId, now: new Date(h.clock.now) }, plan);
    await h.t.db.update(calls).set({ status: 'active' }).where(eq(calls.id, c.callId));
    await running.die();
    await later();
    expect(await state(c)).toMatchObject({ usage: { billedMinutes: 5 }, call: 'ended', phone: 'failed' });
  });

  it('통화는 닫혔는데 정산 전에 죽어도 정산한다', async () => {
    const c = await dialing();
    await markPhoneDialed(h.t.db, { callId: c.callId, now: new Date(h.clock.now) }, plan);
    await h.t.db.update(calls).set({ status: 'ended' }).where(eq(calls.id, c.callId));
    await later();
    expect((await state(c)).usage).toMatchObject({ billedMinutes: 5 });
  });

  it('받는 중인 수신 통화는 지우지 않는다', async () => {
    const at = new Date(h.clock.now);
    const [call] = await h.t.db.insert(calls).values({ kind: 'inbound', status: 'active', createdAt: at }).returning();
    await h.t.db.insert(phoneUsage).values({ callId: call!.id, direction: 'inbound', periodStart: at, answeredAt: at, reservedMinutes: 2, createdAt: at });
    await enqueue(call!.id);
    const running = await agent(call!.id);
    await later();
    expect(deleted).toEqual([]);
    await running.die();
    await later(0);
    expect((await h.t.db.select().from(phoneUsage))[0]).toMatchObject({ billedMinutes: 2 });
  });
});

describe('기록 지우기', () => {
  it('번호와 출처는 비우고 통수를 세는 값은 남긴다', async () => {
    const app = await createHarness({}, { calls: loadCallSettings({ CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's', VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't' }), rooms, voiceGateway: new StubVoiceGateway() });
    const s = await newSession(app);
    const at = new Date(app.clock.now);
    const make = async (status: 'completed' | 'scheduled' | 'dialing') =>
      (await app.t.db.insert(phoneCalls).values({ userId: s.user.id, practice: false, label: '치과', purpose: '묻기', number: '023334444', numberHash: 'h', sourceUrl: `https://example.com/${randomUUID()}`, status, dialedAt: status === 'completed' ? at : null }).returning())[0]!.id;
    const del = async (id: string) => (await app.app.inject({ method: 'DELETE', url: `/v1/phone-calls/${id}`, headers: bearer(s) })).statusCode;
    expect(await del(await make('dialing'))).toBe(409);
    const [done, scheduled] = [await make('completed'), await make('scheduled')];
    expect([await del(done), await del(scheduled)]).toEqual([204, 204]);
    const rows = new Map((await app.t.db.select().from(phoneCalls)).map((p) => [p.id, p]));
    expect(rows.get(done)).toMatchObject({ number: null, sourceUrl: null, numberHash: 'h', dialedAt: at });
    expect(rows.get(scheduled)).toMatchObject({ status: 'cancelled' });
    await app.close();
  });
});
