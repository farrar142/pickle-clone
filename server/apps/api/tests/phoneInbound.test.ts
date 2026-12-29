// 걸어 온 전화(명세 14 §9): webhook 받기, 주인 찾기, 한도, 지우기, 목록.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Worker } from 'bullmq';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { calls, messages, phoneBlocks, phoneCalls, phoneInbound, phoneInboundLines, phoneUsage, users } from '@pickle/db';
import { acceptInbound, inboundClientId, phoneMinutes, phoneNumberHash, postMessage } from '@pickle/events';
import { loadCallSettings } from '@pickle/protocol';
import { createQueues, QUEUE_VOICE, type Queues } from '@pickle/queues';
import { LoopbackTransport, StubVoiceGateway } from '@pickle/voice/testing';
import { sweepCalls } from '../src/routes/calls.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const env = {
  CALLS_ENABLED: '1', CALLS_MAX_CONCURRENT: '50', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 'inbound-test-secret-inbound-test-secret',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'sip', PHONE_CARRIER: 'fake', PHONE_FAKE_ALLOW: '1', PHONE_SIP_HOST: 'sip.test', PHONE_SIP_USERNAME: 'u', PHONE_SIP_PASSWORD: 'p',
  PHONE_SIP_NUMBER: '07000000000', PHONE_SIP_PUBLIC_IP: '192.0.2.1', PHONE_SIP_ALLOWED_ADDRESSES: '192.0.2.0/24', PHONE_SIP_MEDIA_ADDRESSES: '192.0.2.0/24',
  PHONE_SIP_TLS_CERT: '/certs/sip.crt', PHONE_SIP_TLS_KEY: '/certs/sip.key', PHONE_NUMBER_HASH_KEY: 'hash-key-hash-key-hash-key-hash-key',
};
const settings = loadCallSettings(env);
const hash = (number: string) => phoneNumberHash(number, env.PHONE_NUMBER_HASH_KEY);
const NUMBER = '0212345678';

const rooms = new LoopbackTransport();
const deleted: string[] = [];
const prefix = `t${randomBytes(4).toString('hex')}`;
let h: Harness;
let queues: Queues;

beforeAll(async () => {
  const removing = Object.assign(Object.create(rooms) as LoopbackTransport, { deleteRoom: async (room: string) => void deleted.push(room) });
  h = await createHarness({}, { calls: settings, rooms: removing, voiceGateway: new StubVoiceGateway(), voiceQueue: { add: (...a: Parameters<Queues['voice']['add']>) => queues.voice.add(...a) } as never });
  queues = createQueues(h.redis, { prefix });
});
afterAll(async () => {
  await queues.voice.obliterate({ force: true });
  await queues.close();
  await h.close();
});
beforeEach(async () => {
  await queues.voice.obliterate({ force: true });
  await h.t.db.delete(phoneInbound);
  await h.t.db.delete(phoneUsage);
  await h.t.db.delete(phoneCalls);
  await h.t.db.update(calls).set({ status: 'ended' });
  deleted.length = 0;
});

const ago = (ms: number) => new Date(h.clock.now - ms);
const DAY = 24 * 60 * 60_000;

/** [userId] 가 [number] 에 [at] 에 건 실제 전화. */
async function dialed(userId: string, over: { number?: string; at?: Date; deletedAt?: Date } = {}) {
  const at = over.at ?? ago(DAY);
  const number = over.number ?? NUMBER;
  const [p] = await h.t.db.insert(phoneCalls).values({ userId, practice: false, label: '치과', purpose: '묻기', number, numberHash: hash(number), status: 'completed', deletedAt: over.deletedAt ?? null }).returning();
  await h.t.db.insert(phoneUsage).values({ callId: randomUUID(), phoneCallId: p!.id, direction: 'outbound', numberHash: hash(number), periodStart: at, reservedMinutes: 5, billedMinutes: 1, createdAt: at, dialedAt: at, settledAt: at });
  return p!.id;
}

const arrive = (number: string | null, over: { sipCallId?: string; room?: string } = {}) =>
  acceptInbound(h.t.db, { sipCallId: over.sipCallId ?? randomUUID(), room: over.room ?? `phone-in_${randomUUID()}`, number, numberHash: number ? hash(number) : null, now: new Date(h.clock.now) }, { maxConcurrent: 50, plan: settings.phonePlan });

const inboundRow = async (callId: string) => (await h.t.db.select().from(phoneInbound).where(eq(phoneInbound.id, callId)))[0]!;
const owner = async (number: string | null) => {
  const d = await arrive(number);
  if (d.kind !== 'accepted') throw new Error(d.kind);
  return (await inboundRow(d.callId)).userId;
};

async function webhook(o: { sipCallId: string; room: string; from?: string; secret?: string; to?: string }) {
  const body = JSON.stringify({ event: 'participant_joined', room: { name: o.room }, participant: { identity: 'sip_x', kind: 'SIP', attributes: { 'phone.callId': o.sipCallId, 'phone.to': o.to ?? settings.phoneSip!.number, 'sip.phoneNumber': o.from ?? NUMBER } } });
  const token = await new SignJWT({ sha256: createHash('sha256').update(body).digest('base64') })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('k')
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(o.secret ?? env.LIVEKIT_API_SECRET));
  return h.app.inject({ method: 'POST', url: '/internal/livekit/webhook', headers: { authorization: token, 'content-type': 'application/webhook+json' }, payload: body });
}

describe('webhook', () => {
  it('같은 통화가 다시 와도 자리·장부·작업은 하나다', async () => {
    const o = { sipCallId: 'sip-1', room: 'phone-in_a' };
    for (let i = 0; i < 3; i++) expect((await webhook(o)).statusCode).toBe(204);
    expect(await h.t.db.select().from(phoneInbound)).toHaveLength(1);
    const [usage, ...more] = await h.t.db.select().from(phoneUsage);
    expect([more.length, usage!.direction, usage!.reservedMinutes]).toEqual([0, 'inbound', 3]);
    expect((await queues.voice.getJobs()).map((j) => [j.name, j.id])).toEqual([['inbound', `call-${usage!.callId}`]]);
    expect(deleted).toEqual([]);
    // 같은 통화 id 로 생긴 다른 방은 지운다.
    await webhook({ ...o, room: 'phone-in_b' });
    expect(deleted).toEqual(['phone-in_b']);
  });

  it('X-KAT-To 가 우리 번호가 아니면 받지 않는다', async () => {
    for (const [i, to] of ['07099999999', '', 'frontdesk'].entries()) await webhook({ sipCallId: `other-${i}`, room: `phone-in_o${i}`, to });
    expect(deleted).toEqual(['phone-in_o0', 'phone-in_o1', 'phone-in_o2']);
    expect(await h.t.db.select().from(phoneInbound)).toHaveLength(0);
    // +82 꼴은 같은 번호다.
    await webhook({ sipCallId: 'intl', room: 'phone-in_intl', to: `+82${settings.phoneSip!.number.slice(1)}` });
    expect(await h.t.db.select().from(phoneInbound)).toHaveLength(1);
    expect(deleted).toHaveLength(3);
  });

  it('서명이 틀리면 아무것도 만들지 않는다', async () => {
    expect((await webhook({ sipCallId: 'x', room: 'phone-in_x', secret: 'wrong-secret-wrong-secret-wrong-secret' })).statusCode).toBe(401);
    expect(await h.t.db.select().from(phoneInbound)).toHaveLength(0);
  });

  it('sweep 은 살아 있는 수신 통화를 지우지 않는다', async () => {
    const connection = h.redis.duplicate();
    let picked!: () => void;
    const started = new Promise<void>((r) => (picked = r));
    const worker = new Worker(QUEUE_VOICE, () => (picked(), new Promise<void>(() => undefined)), { connection, prefix });
    await webhook({ sipCallId: 'alive', room: 'phone-in_alive' });
    await started;
    h.clock.now += 5 * 60_000;
    await sweepCalls({ db: h.t.db, redis: h.redis, calls: settings, now: () => h.clock.now, voiceQueue: queues.voice, rooms: { deleteRoom: async (id: string) => void deleted.push(id) } } as never);
    expect((await h.t.db.select().from(calls).where(eq(calls.kind, 'inbound'))).filter((c) => c.status !== 'ended')).toHaveLength(1);
    expect((await h.t.db.select().from(phoneUsage))[0]!.settledAt).toBeNull();
    expect(deleted).toEqual([]);
    // 작업이 없어지면 정산하고 울리던 방을 지운다.
    await worker.close(true);
    connection.disconnect();
    await queues.voice.obliterate({ force: true });
    await sweepCalls({ db: h.t.db, redis: h.redis, calls: settings, now: () => h.clock.now, voiceQueue: queues.voice, rooms: { deleteRoom: async (id: string) => void deleted.push(id) } } as never);
    expect(deleted).toEqual(['phone-in_alive']);
    expect((await h.t.db.select().from(phoneUsage))[0]!.billedMinutes).toBe(0);
  });
});

describe('주인', () => {
  it('그 번호에 마지막으로 건 사용자다', async () => {
    const [a, b] = [await newSession(h), await newSession(h)];
    await dialed(a.user.id, { at: ago(2 * DAY) });
    await dialed(b.user.id, { at: ago(DAY) });
    expect(await owner(NUMBER)).toBe(b.user.id);
  });

  it.each<[string, (userId: string) => Promise<unknown>, string | null]>([
    ['숨긴 번호', (id) => dialed(id), null],
    ['건 적 없는 번호', (id) => dialed(id), '0299999999'],
    ['지운 기록', (id) => dialed(id, { deletedAt: ago(0) }), NUMBER],
    ['90일이 지남', (id) => dialed(id, { at: ago(91 * DAY) }), NUMBER],
    ['없어진 계정', async () => {
      const [gone] = await h.t.db.insert(users).values({ name: '지은', onboardingStep: 'done' }).returning();
      await dialed(gone!.id);
      await h.t.db.delete(users).where(eq(users.id, gone!.id));
    }, NUMBER],
  ])('%s: 앞 사용자에게도 가지 않는다', async (_name, latest, from) => {
    const [earlier, last] = [await newSession(h), await newSession(h)];
    await dialed(earlier.user.id, { at: ago(100 * DAY) });
    await latest(last.user.id);
    expect(await owner(from)).toBeNull();
  });
});

describe('한도', () => {
  it('같은 번호는 하루 세 번, 처음 보는 번호는 합쳐 15분', async () => {
    const kinds = [];
    for (let i = 0; i < 4; i++) kinds.push((await arrive('0211111111')).kind);
    expect(kinds).toEqual(['accepted', 'accepted', 'accepted', 'rejected']);
    for (let i = 0; i < 2; i++) await arrive(`02222222${i}0`);
    expect((await arrive('0233333333')).kind).toBe('rejected');
    const s = await newSession(h);
    await dialed(s.user.id);
    expect((await arrive(NUMBER)).kind).toBe('accepted');
  });

  /** 받지 않고 끝난 통화로 만든다. */
  async function missed(number: string) {
    const d = await arrive(number);
    if (d.kind === 'accepted') {
      await h.t.db.update(phoneUsage).set({ settledAt: ago(0), billedMinutes: 0 }).where(eq(phoneUsage.callId, d.callId));
      await h.t.db.update(calls).set({ status: 'ended' }).where(eq(calls.id, d.callId));
    }
    return d.kind;
  }

  it('받지 않고 끝난 통화는 통수에 세지 않는다. 모르는 번호의 것은 따로 세고, 아는 번호는 그 한도에 막히지 않는다', async () => {
    const s = await newSession(h);
    await dialed(s.user.id);
    for (let i = 0; i < 4; i++) expect(await missed(NUMBER)).toBe('accepted');
    const kinds = new Set<string>();
    for (let i = 0; i < 30; i++) kinds.add(await missed('0266666666'));
    expect([...kinds, await missed('0277777777'), await missed(NUMBER)]).toEqual(['accepted', 'rejected', 'accepted']);
  });

  it('거절한 통화의 webhook 이 다시 오면 방을 다시 지운다', async () => {
    for (let i = 0; i < 3; i++) await arrive(NUMBER);
    const o = { sipCallId: 'refused', room: 'phone-in_r' };
    await webhook(o);
    await webhook(o);
    expect(deleted).toEqual(['phone-in_r', 'phone-in_r']);
  });

  it('걸어 온 분은 월 발신 합계에 들지 않고 차단 목록도 그대로다', async () => {
    const before = await phoneMinutes(h.t.db, settings.phonePlan, new Date(h.clock.now));
    await arrive('0244444444');
    expect((await phoneMinutes(h.t.db, settings.phonePlan, new Date(h.clock.now))).left).toBe(before.left);
    expect(await h.t.db.select().from(phoneBlocks)).toHaveLength(0);
  });
});

describe('기록', () => {
  /** 끝난 걸어 온 전화 하나와 그 말풍선. */
  async function left() {
    const s = await newSession(h);
    const phoneCallId = await dialed(s.user.id);
    const d = await arrive(NUMBER);
    if (d.kind !== 'accepted') throw new Error(d.kind);
    const id = d.callId;
    await h.t.db.update(phoneInbound).set({ endedAt: new Date(h.clock.now) }).where(eq(phoneInbound.id, id));
    await h.t.db.insert(phoneInboundLines).values({ inboundId: id, seq: 1, speaker: 'other', text: '전할 말' });
    await postMessage(h.t.db, h.redis, { userId: s.user.id, role: 'pickle', kind: 'text', body: { text: '전할 말: 전할 말', fromCall: id }, clientId: inboundClientId(id) });
    const call = (method: 'GET' | 'DELETE', url: string) => h.app.inject({ method, url, headers: bearer(s) });
    const message = async () => JSON.stringify((await h.t.db.select().from(messages).where(eq(messages.clientId, inboundClientId(id))))[0]!.body);
    return { id, phoneCallId, call, message };
  }

  it('목록과 상세에 보이고, 지우면 번호·글·말풍선이 비워진다', async () => {
    const { id, call, message } = await left();
    const listed = (await call('GET', '/v1/phone-calls')).json().phoneCalls.find((c: { id: string }) => c.id === id);
    expect([listed.inbound, listed.label]).toEqual([true, '치과']);
    expect((await call('GET', `/v1/phone-calls/${id}`)).body).toContain('전할 말');
    const other = await newSession(h);
    expect((await h.app.inject({ method: 'DELETE', url: `/v1/phone-inbound/${id}`, headers: bearer(other) })).statusCode).toBe(404);
    expect((await call('DELETE', `/v1/phone-inbound/${id}`)).statusCode).toBe(204);
    expect((await call('GET', `/v1/phone-calls/${id}`)).statusCode).toBe(404);
    expect((await inboundRow(id)).number).toBeNull();
    expect(await h.t.db.select().from(phoneInboundLines)).toHaveLength(0);
    expect(await message()).not.toContain('전할 말');
  });

  it('통화 중인 것을 지우면 통화를 닫고 방을 지운다', async () => {
    const s = await newSession(h);
    const phoneCallId = await dialed(s.user.id);
    const d = await arrive(NUMBER, { room: 'phone-in_live' });
    if (d.kind !== 'accepted') throw new Error(d.kind);
    expect((await h.app.inject({ method: 'DELETE', url: `/v1/phone-calls/${phoneCallId}`, headers: bearer(s) })).statusCode).toBe(204);
    expect((await h.t.db.select().from(calls).where(eq(calls.id, d.callId)))[0]!.status).toBe('ended');
    expect(deleted).toContain('phone-in_live');
    expect((await inboundRow(d.callId)).endedAt).not.toBeNull();
  });

  it('건 전화를 지우면 맞춰진 걸어 온 전화도 비워진다', async () => {
    const { id, phoneCallId, call, message } = await left();
    expect((await call('DELETE', `/v1/phone-calls/${phoneCallId}`)).statusCode).toBe(204);
    expect((await inboundRow(id)).userId).toBeNull();
    expect(await message()).not.toContain('전할 말');
  });
});
