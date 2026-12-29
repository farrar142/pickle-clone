// 전에 받은 걸어 온 전화의 기록(명세 14 §9): 새로 받지 않고, 보이고 지워진다.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calls, messages, phoneCalls, phoneInbound, phoneInboundLines, phoneUsage } from '@pickle/db';
import { phoneNumberHash, postMessage } from '@pickle/events';
import { loadCallSettings } from '@pickle/protocol';
import { LoopbackTransport } from '@pickle/voice/testing';
import { sweepCalls } from '../src/routes/calls.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const env = {
  CALLS_ENABLED: '1', PHONE_MAX_CONCURRENT: '50', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 'inbound-test-secret-inbound-test-secret',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'sip', PHONE_CARRIER: 'fake', PHONE_FAKE_ALLOW: '1', PHONE_SIP_HOST: 'sip.test', PHONE_SIP_USERNAME: 'u', PHONE_SIP_PASSWORD: 'p',
  PHONE_SIP_NUMBER: '07000000000', PHONE_SIP_PUBLIC_IP: '192.0.2.1', PHONE_SIP_MEDIA_ADDRESSES: '192.0.2.0/24',
  PHONE_NUMBER_HASH_KEY: 'hash-key-hash-key-hash-key-hash-key',
};
const settings = loadCallSettings(env);
const hash = (number: string) => phoneNumberHash(number, env.PHONE_NUMBER_HASH_KEY);
const NUMBER = '0212345678';

const rooms = new LoopbackTransport();
const deleted: string[] = [];
let h: Harness;

beforeAll(async () => {
  const removing = Object.assign(Object.create(rooms) as LoopbackTransport, { deleteRoom: async (room: string) => void deleted.push(room) });
  h = await createHarness({}, { calls: settings, rooms: removing });
});
afterAll(() => h.close());

/** 전에 받은 통화가 남긴 행과, [userId] 가 그 번호에 건 전화. */
async function received(userId: string, over: { live?: boolean } = {}) {
  const at = new Date(h.clock.now);
  const [phone] = await h.t.db.insert(phoneCalls).values({ userId, practice: false, label: '치과', purpose: '묻기', number: NUMBER, numberHash: hash(NUMBER), status: 'completed' }).returning();
  const id = randomUUID();
  const room = `phone-in_${id}`;
  await h.t.db.insert(calls).values({ id, userId: null, kind: 'inbound', status: over.live ? 'active' : 'ended', createdAt: at });
  await h.t.db.insert(phoneUsage).values({ callId: id, direction: 'inbound', numberHash: hash(NUMBER), periodStart: at, reservedMinutes: 3, createdAt: at, ...(over.live ? {} : { billedMinutes: 1, settledAt: at }) });
  await h.t.db.insert(phoneInbound).values({ id, userId, phoneCallId: phone!.id, sipCallId: id, room, number: NUMBER, startedAt: at, endedAt: over.live ? null : at });
  return { id, room, phoneCallId: phone!.id };
}

const inboundRow = async (id: string) => (await h.t.db.select().from(phoneInbound).where(eq(phoneInbound.id, id)))[0]!;

describe('지난 기록', () => {
  async function left() {
    const s = await newSession(h);
    const { id, phoneCallId } = await received(s.user.id);
    await h.t.db.insert(phoneInboundLines).values({ inboundId: id, seq: 1, speaker: 'other', text: '전할 말' });
    await postMessage(h.t.db, h.redis, { userId: s.user.id, role: 'pickle', kind: 'text', body: { text: '전할 말: 전할 말', fromCall: id }, clientId: `phone-inbound:${id}` });
    const call = (method: 'GET' | 'DELETE', url: string) => h.app.inject({ method, url, headers: bearer(s) });
    const message = async () => JSON.stringify((await h.t.db.select().from(messages).where(eq(messages.clientId, `phone-inbound:${id}`)))[0]!.body);
    return { id, phoneCallId, call, message };
  }

  it('목록과 상세에 보이고, 지우면 번호·글·말풍선이 비워진다. webhook 은 받지 않는다', async () => {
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
    expect((await h.app.inject({ method: 'POST', url: '/internal/livekit/webhook', payload: {} })).statusCode).toBe(404);
  });

  it('건 전화를 지우면 맞춰진 걸어 온 전화도 비워진다', async () => {
    const { id, phoneCallId, call, message } = await left();
    expect((await call('DELETE', `/v1/phone-calls/${phoneCallId}`)).statusCode).toBe(204);
    expect((await inboundRow(id)).userId).toBeNull();
    expect(await message()).not.toContain('전할 말');
  });

  it('배포 때 끝나지 않은 통화는 sweep 이 정산하고 방을 지운다', async () => {
    const s = await newSession(h);
    const { id, room } = await received(s.user.id, { live: true });
    h.clock.now += 5 * 60_000;
    await sweepCalls({ db: h.t.db, redis: h.redis, calls: settings, now: () => h.clock.now, voiceQueue: { getJob: async () => undefined, toKey: (id: string) => id }, rooms: { deleteRoom: async (r: string) => void deleted.push(r) } } as never);
    const [usage] = await h.t.db.select().from(phoneUsage).where(eq(phoneUsage.callId, id));
    expect(usage!.settledAt).not.toBeNull();
    expect(deleted).toContain(room);
  });
});
