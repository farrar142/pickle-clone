import { chargeUsage } from '@pickle/events';
import { storeLimits } from '@pickle/events/testing';
import { and, eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { users, calls, events, phoneCalls, serverLimits } from '@pickle/db';
import { activateCall, heartbeatCall } from '@pickle/events';
import { loadCallSettings, loadUsageSettings } from '@pickle/protocol';
import { VoiceGatewayStatusError } from '@pickle/voice';
import { LoopbackTransport, StubVoiceGateway } from '@pickle/voice/testing';
import { sweepCalls } from '../src/routes/calls.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const settings = loadCallSettings({
  CALLS_ENABLED: '1',
  LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test',
  LIVEKIT_URL: 'ws://livekit:7880',
  LIVEKIT_API_KEY: 'key',
  LIVEKIT_API_SECRET: 'secret',
  VOICE_API_URL: 'http://voice.test',
  VOICE_API_TOKEN: 'token',
  PHONE_LINE: 'practice',
});

const gateway = new StubVoiceGateway();
const rooms = new LoopbackTransport();
const voiceJobs: string[] = [];
const phoneJobs: string[] = [];

const user = async (h: Harness) => {
  const s = await newSession(h);
  const call = (method: 'GET' | 'POST', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
  return { id: s.user.id, call };
};

const row = async (h: Harness, id: string) => (await h.t.db.select().from(calls).where(eq(calls.id, id)))[0]!;

describe('통화 API', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, {
      calls: settings,
      rooms,
      voiceGateway: gateway,
      voiceQueue: { add: async (_name, job) => void voiceJobs.push(job.callId) as never },
      phoneQueue: { add: async (_name, job) => void phoneJobs.push(job.phoneCallId) as never },
    });
  });
  afterAll(async () => {
    await h.close();
  });
  // 자리는 서버 전체에 하나라 시험마다 비운다.
  beforeEach(async () => {
    await h.t.db.update(calls).set({ status: 'ended' }).where(ne(calls.status, 'ended'));
    await h.t.db.delete(phoneCalls);
    await h.t.db.delete(serverLimits);
  });
  afterEach(() => void vi.useRealTimers());
  /** 읽어 둔 한도가 낡는 1분 뒤로 시계를 당긴다. */
  const passMinute = () => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });

  it('만들고 끝낸다. 끝내기는 여러 번 불러도 같고 call.changed 가 남는다', async () => {
    const me = await user(h);
    expect((await me.call('GET', '/v1/calls/availability')).json()).toEqual({ enabled: true });
    const made = await me.call('POST', '/v1/calls');
    const { callId, url, token } = made.json();
    expect({ status: made.statusCode, url, token }).toEqual({ status: 200, url: 'wss://rtc.pickle.test', token: `loopback:${callId}:user:${me.id}` });
    expect(voiceJobs).toContain(callId);
    expect((await me.call('POST', '/v1/calls')).json().error.code).toBe('call_active');

    const other = await user(h);
    expect((await other.call('POST', `/v1/calls/${callId}/end`)).statusCode).toBe(404);
    expect((await me.call('POST', `/v1/calls/${callId}/end`)).statusCode).toBe(204);
    expect((await me.call('POST', `/v1/calls/${callId}/end`, { reason: 'phone' })).statusCode).toBe(204);
    expect(await row(h, callId)).toMatchObject({ status: 'ended', endReason: 'user' });
    const sent = await h.t.db.select().from(events).where(and(eq(events.userId, me.id), eq(events.type, 'call.changed')));
    expect(sent.map((e) => (e.payload as { status: string }).status)).toEqual(['starting', 'ended']);
  });

  it('하루 사용량이 소진이면 걸지 않는다', async () => {
    const me = await user(h);
    await chargeUsage(h.t.db, h.redis, me.id, loadUsageSettings(process.env).dailyUnits, new Date(h.clock.now));
    const refused = await me.call('POST', '/v1/calls');
    expect([refused.statusCode, refused.json().error.code]).toEqual([429, 'usage_exhausted']);
  });

  it('월간 한도가 찼으면 그 한도와 다시 쓸 수 있는 때를 말한다', async () => {
    vi.stubEnv('USAGE_MONTHLY_UNITS', '100');
    const me = await user(h);
    await chargeUsage(h.t.db, h.redis, me.id, 100, new Date(h.clock.now));
    const refused = await me.call('POST', '/v1/calls');
    expect(refused.json().error.message).toMatch(/^이번 달 한도를 다 썼어요\. .+ 뒤에 다시 쓸 수 있어요\.$/);
    vi.unstubAllEnvs();
  });

  it('연결됐던 통화는 말이 없어도 채팅에 한 줄이 남고, 연결되지 못한 통화는 남기지 않는다', async () => {
    const me = await user(h);
    const lines = async () => (await me.call('GET', '/v1/messages')).json().messages as Array<{ role: string; clientId: string; body: unknown }>;
    const missed = (await me.call('POST', '/v1/calls')).json().callId as string;
    await me.call('POST', `/v1/calls/${missed}/end`);
    expect(await lines()).toEqual([]);

    const callId = (await me.call('POST', '/v1/calls')).json().callId as string;
    // 연결을 기다린 시간은 길이에 들지 않는다.
    h.clock.now += 8_000;
    await activateCall({ db: h.t.db, redis: h.redis }, callId, h.clock.now);
    h.clock.now += 13_000;
    await me.call('POST', `/v1/calls/${callId}/end`);
    await me.call('POST', `/v1/calls/${callId}/end`);
    const [line, ...rest] = await lines();
    expect(rest).toEqual([]);
    expect(line!.role).toBe('pickle');
    expect(line!.body).toEqual({ voice: { callId }, callSeconds: 13 });
  });

  it('앱이 연결하지 못했다고 끝내면 방이 열렸던 통화도 통화 시간을 남기지 않는다', async () => {
    const me = await user(h);
    const callId = (await me.call('POST', '/v1/calls')).json().callId as string;
    await activateCall({ db: h.t.db, redis: h.redis }, callId, h.clock.now);
    h.clock.now += 8_000;
    expect((await me.call('POST', `/v1/calls/${callId}/end`, { reason: 'not_joined' })).statusCode).toBe(204);
    expect((await row(h, callId)).endReason).toBe('not_joined');
    expect((await me.call('GET', '/v1/messages')).json().messages).toEqual([]);
  });

  it('값이 없으면 앱 통화의 자리를 막지 않는다', async () => {
    const people = [await user(h), await user(h), await user(h)];
    const res = await Promise.all(people.map((p) => p.call('POST', '/v1/calls')));
    expect(res.map((r) => r.statusCode)).toEqual([200, 200, 200]);
  });

  it('CALLS_MAX_CONCURRENT 만큼만 함께 잡고, 하나 더 걸면 자리가 없다', async () => {
    const people = [await user(h), await user(h), await user(h)];
    settings.maxConcurrent = 2;
    const res = await Promise.all(people.map((p) => p.call('POST', '/v1/calls'))).finally(() => (settings.maxConcurrent = Infinity));
    expect(res.map((r) => r.statusCode).sort()).toEqual([200, 200, 409]);
    expect(res.find((r) => r.statusCode === 409)!.json().error.code).toBe('calls_busy');
  });

  it('동시 통화 한도가 없던 서버에 1 을 저장하면 1분 안에 다른 사용자의 통화가 막힌다', async () => {
    const [a, b] = [await user(h), await user(h)];
    expect((await a.call('POST', '/v1/calls')).statusCode).toBe(200);
    await storeLimits(h.t.db, { callMaxConcurrent: 1 });
    passMinute();
    expect((await b.call('POST', '/v1/calls')).json().error.code).toBe('calls_busy');
  });

  it('동시 통화 1 로 띄운 서버에 3 을 저장하면 1분 안에 세 사람이 모두 연결된다', async () => {
    const people = [await user(h), await user(h), await user(h)];
    settings.maxConcurrent = 1;
    try {
      expect((await people[0]!.call('POST', '/v1/calls')).statusCode).toBe(200);
      expect((await people[1]!.call('POST', '/v1/calls')).statusCode).toBe(409);
      await storeLimits(h.t.db, { callMaxConcurrent: 3 });
      passMinute();
      expect([(await people[1]!.call('POST', '/v1/calls')).statusCode, (await people[2]!.call('POST', '/v1/calls')).statusCode]).toEqual([200, 200]);
    } finally {
      settings.maxConcurrent = Infinity;
    }
  });

  it('저장한 1분에 거는 통화 수를 1분 안에 따른다', async () => {
    const me = await user(h);
    const first = await me.call('POST', '/v1/calls');
    expect(first.statusCode).toBe(200);
    await me.call('POST', `/v1/calls/${first.json().callId}/end`);
    await storeLimits(h.t.db, { callStartsPerMinute: 1 });
    passMinute();
    expect((await me.call('POST', '/v1/calls')).statusCode).toBe(200);
    expect((await me.call('POST', '/v1/calls')).json().error.code).toBe('rate_limited');
  });

  it('게이트웨이의 자리가 하나면 통화도 하나만 잡는다', async () => {
    const [a, b] = [await user(h), await user(h)];
    gateway.maxSessions = 1;
    try {
      const res = await Promise.all([a.call('POST', '/v1/calls'), b.call('POST', '/v1/calls')]);
      expect(res.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    } finally {
      gateway.maxSessions = undefined;
    }
  });

  it('게이트웨이가 꺼져 있으면 만들지 않는다', async () => {
    const me = await user(h);
    const health = gateway.health;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let failure: Error = new TypeError('fetch failed: http://gateway.example.com');
    gateway.health = async () => {
      throw failure;
    };
    try {
      expect((await me.call('POST', '/v1/calls')).json().error.code).toBe('voice_unavailable');
      expect(await h.t.db.select().from(calls).where(eq(calls.userId, me.id))).toEqual([]);
      failure = new VoiceGatewayStatusError('/v1/health', 502);
      await me.call('POST', '/v1/calls');
      failure = new DOMException('timed out', 'TimeoutError');
      await me.call('POST', '/v1/calls');
      // 까닭의 종류와 걸린 시간만 남는다.
      const lines = warn.mock.calls.map(([line]) => JSON.parse(String(line))).filter((l) => l.event === 'voice_health_failed');
      expect(lines.map((l) => Object.keys(l).sort().join())).toEqual(Array(3).fill('cause,event,ms'));
      expect(lines.map((l) => l.cause)).toEqual(['connect', 'status_502', 'timeout']);
    } finally {
      warn.mockRestore();
      gateway.health = health;
    }
  });

  it('다시 걸기는 CALLS_STARTS_PER_MINUTE 가 있을 때만 막는다', async () => {
    const me = await user(h);
    for (let i = 0; i < 30; i++) await h.redis.incr(`pickle:rate:call:${me.id}:${Math.floor(h.clock.now / 60_000)}`);
    expect((await me.call('POST', '/v1/calls')).statusCode).toBe(200);
    settings.startsPerMinute = 2;
    try {
      expect((await me.call('POST', '/v1/calls')).json().error.code).toBe('rate_limited');
    } finally {
      settings.startsPerMinute = null;
    }
  });

  it('아무도 안 들어온 통화는 60초, 소식이 끊긴 통화는 30초 뒤에 닫는다', async () => {
    const me = await user(h);
    const ctx = { db: h.t.db, redis: h.redis, rooms, calls: settings, now: () => h.clock.now, phoneQueue: { add: async () => undefined as never } } as never;
    const first = (await me.call('POST', '/v1/calls')).json().callId as string;
    h.clock.now += 60_000;
    await sweepCalls(ctx);
    expect((await row(h, first)).status).toBe('starting');
    h.clock.now += 1;
    await sweepCalls(ctx);
    expect(await row(h, first)).toMatchObject({ status: 'ended', endReason: 'not_joined' });

    const second = (await me.call('POST', '/v1/calls')).json().callId as string;
    expect(await activateCall({ db: h.t.db, redis: h.redis }, second, h.clock.now)).toBe(true);
    h.clock.now += 20_000;
    expect(await heartbeatCall(h.t.db, second, h.clock.now)).toBe(true);
    h.clock.now += 30_000;
    await sweepCalls(ctx);
    expect((await row(h, second)).status).toBe('active');
    h.clock.now += 1;
    // 만들기 앞에서도 청소한다: 자리가 비어 새 통화가 걸린다.
    expect((await me.call('POST', '/v1/calls')).statusCode).toBe(200);
    expect(await row(h, second)).toMatchObject({ status: 'ended', endReason: 'agent_lost' });
    expect(await heartbeatCall(h.t.db, second, h.clock.now)).toBe(false);
  });

  it('통화를 닫으면 그 대행 전화도 닫고, 줄 선 전화는 다시 넣는다', async () => {
    const me = await user(h);
    const phone = async (status: 'calling' | 'active' | 'queued', callId: string | null) =>
      (await h.t.db.insert(phoneCalls).values({ userId: me.id, label: '가게', purpose: '예약', status, callId }).returning())[0]!.id;
    const callId = (await me.call('POST', '/v1/calls')).json().callId as string;
    const calling = await phone('calling', callId);
    const active = await phone('active', callId);
    const queued = await phone('queued', null);
    await activateCall({ db: h.t.db, redis: h.redis }, callId, h.clock.now);
    await me.call('POST', `/v1/calls/${callId}/end`);
    const got = new Map((await h.t.db.select().from(phoneCalls)).map((p) => [p.id, [p.status, p.outcome]]));
    expect(got.get(calling)).toEqual(['failed', null]);
    expect(got.get(active)).toEqual(['completed', 'cut']);
    await sweepCalls({ db: h.t.db, redis: h.redis, rooms, calls: settings, now: () => h.clock.now, phoneQueue: { add: async (_n: string, j: { phoneCallId: string }) => void phoneJobs.push(j.phoneCallId) } } as never);
    expect(phoneJobs).toContain(queued);
  });
});

describe('mac 합성 통화', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, { calls: { ...settings, ttsProvider: 'mac' }, rooms, voiceGateway: gateway, voiceQueue: { add: async () => undefined as never }, phoneQueue: { add: async () => undefined as never } });
  });
  afterAll(async () => {
    await h.close();
  });

  it('mac 에 목소리가 없는 언어는 글로 답한다고 알리고 걸지 않는다', async () => {
    const me = await user(h);
    await h.t.db.update(users).set({ locale: 'tr' }).where(eq(users.id, me.id));
    const refused = await me.call('POST', '/v1/calls');
    expect([refused.statusCode, refused.json().error.code]).toEqual([503, 'voice_unavailable']);
  });
});

describe('통화가 꺼진 배포', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, { calls: loadCallSettings({}) });
  });
  afterAll(async () => {
    await h.close();
  });

  it('걸 수 없다', async () => {
    const me = await user(h);
    expect((await me.call('GET', '/v1/calls/availability')).json()).toEqual({ enabled: false });
    expect((await me.call('POST', '/v1/calls')).statusCode).toBe(404);
  });
});
