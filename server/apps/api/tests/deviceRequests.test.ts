// 서버가 휴대폰에 시키고 결과를 받는 길(명세 15 §7).
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { calendarDevices, deviceRequests, pendingActions, sessions } from '@pickle/db';
import { answerDeviceRequest, askCalendarDevices, eventChannel, requestDevice, touchCalendarDevice, type DeviceDeps } from '@pickle/events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appPair, bearer, createHarness, login, newInvite, newSession, testConfig, type Harness, type Session } from './helpers.js';

type Phone = Session & { deviceId: string };
type Request = { requestId: string; deviceId: string; kind: string; params: Record<string, unknown> };

let h: Harness;
let listener: Redis;
beforeAll(async () => {
  h = await createHarness();
  listener = new Redis(testConfig().redisUrl);
});
afterAll(async () => {
  listener.disconnect();
  await h.close();
});

const deps = (waitMs?: number): DeviceDeps => ({ db: h.t.db, redis: h.redis, now: () => h.clock.now, waitMs });

/** 이 사용자의 앱에 가는 기기 요청을 차례로 [on] 에 넘긴다. */
async function watch(userId: string, on: (r: Request) => void | Promise<void>): Promise<() => Promise<void>> {
  const channel = eventChannel(userId);
  const heard = (from: string, raw: string) => {
    const env = JSON.parse(raw) as { type: string; payload: Request };
    if (from === channel && env.type === 'device.request') void on(env.payload);
  };
  listener.on('message', heard);
  await listener.subscribe(channel);
  return async () => {
    listener.off('message', heard);
    await listener.unsubscribe(channel);
  };
}

const answer = (s: Phone, requestId: string, payload: object) =>
  h.app.inject({ method: 'POST', url: `/v1/device-requests/${requestId}`, headers: bearer(s), payload });
const enable = (s: Phone, deviceId: string = s.deviceId) =>
  h.app.inject({ method: 'PUT', url: `/v1/devices/${deviceId}/calendar`, headers: bearer(s) });
/** 한 사용자가 휴대폰 두 대로 로그인한다. */
async function twoPhones(): Promise<[Phone, Phone]> {
  const sub = `two-${randomUUID()}`;
  return [await signIn(sub), await signIn(sub)];
}
async function signIn(sub: string, deviceId: string = randomUUID()): Promise<Phone> {
  const { verifier, challenge } = appPair();
  const { ticket } = await login(h, { challenge, sub, inviteToken: (await newInvite(h)).token });
  const r = await h.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: { ticket, appVerifier: verifier, device: { id: deviceId, model: 'Pixel', appVersion: '1.0' } } });
  return { ...r.json<Session>(), deviceId };
}

describe('기기 요청', () => {
  it('앱이 낸 결과를 시킨 쪽이 받고, 한 번만 받는다', async () => {
    const s = await newSession(h);
    const userId = s.user.id;
    let replies: number[] = [];
    let asked: Request | undefined;
    const off = await watch(userId, async (r) => {
      asked = r;
      const first = await answer(s, r.requestId, { ok: true, result: { events: ['회의'] } });
      replies = [first.statusCode, (await answer(s, r.requestId, { ok: true })).statusCode];
    });
    const got = await requestDevice(deps(), { userId, deviceId: s.deviceId, kind: 'calendar.read', params: { from: 'a' } });
    await off();
    expect(got).toEqual({ status: 'done', result: { events: ['회의'] } });
    expect(asked).toMatchObject({ deviceId: s.deviceId, kind: 'calendar.read', params: { from: 'a' } });
    await expect.poll(() => replies).toEqual([204, 410]);
    const [row] = await h.t.db.select().from(deviceRequests).where(eq(deviceRequests.id, asked!.requestId));
    expect(row!.state).toBe('done');
    // 읽은 일정은 남지 않는다.
    expect(JSON.stringify(row)).not.toContain('회의');
  });

  it('답이 없으면 그만 기다리고, 늦게 온 결과는 버린다', async () => {
    const s = await newSession(h);
    const userId = s.user.id;
    let requestId = '';
    const off = await watch(userId, (r) => void (requestId = r.requestId));
    expect(await requestDevice(deps(30), { userId, deviceId: s.deviceId, kind: 'calendar.read', params: {} })).toEqual({ status: 'no_answer' });
    await off();
    expect((await answer(s, requestId, { ok: true, result: {} })).statusCode).toBe(410);
    const [row] = await h.t.db.select().from(deviceRequests).where(eq(deviceRequests.id, requestId));
    expect(row!.state).toBe('expired');
  });

  it('15초가 지나면 아직 기다리는 중이어도 받지 않는다', async () => {
    const s = await newSession(h);
    const userId = s.user.id;
    const replies: number[] = [];
    const off = await watch(userId, async (r) => {
      h.clock.now += 15_001;
      replies.push((await answer(s, r.requestId, { ok: true })).statusCode);
      h.clock.now -= 15_001;
      replies.push((await answer(s, r.requestId, { ok: false })).statusCode);
    });
    expect(await requestDevice(deps(), { userId, deviceId: s.deviceId, kind: 'calendar.read', params: {} })).toEqual({ status: 'failed', result: {} });
    await off();
    expect(replies).toEqual([410, 204]);
  });

  it('남의 요청 id 와 다른 기기의 답은 없는 것으로 본다', async () => {
    const s = await newSession(h);
    const other = await newSession(h);
    const userId = s.user.id;
    const replies: number[] = [];
    const off = await watch(userId, async (r) => {
      replies.push((await answer(other, r.requestId, { ok: true })).statusCode);
      replies.push((await answer(s, 'nope', { ok: true })).statusCode);
      replies.push((await answer(s, r.requestId, { result: {} })).statusCode);
      replies.push((await answer(s, r.requestId, { ok: true })).statusCode);
    });
    expect((await requestDevice(deps(), { userId, deviceId: s.deviceId, kind: 'calendar.read', params: {} })).status).toBe('done');
    await off();
    expect(replies).toEqual([404, 404, 400, 204]);
  });

  it('받았다고 적혔는데 알림이 사라지면 잠깐 뒤 답 없음으로 끝낸다', async () => {
    const s = await newSession(h);
    const userId = s.user.id;
    // 답을 적은 API 가 알리기 전에 죽은 것과 같다.
    const mute = { publish: async () => 0 } as unknown as Redis;
    let taken = '';
    const off = await watch(userId, async (r) => {
      taken = await answerDeviceRequest(h.t.db, mute, { userId, deviceId: s.deviceId, requestId: r.requestId, ok: true, result: {}, now: new Date(h.clock.now) });
    });
    expect(await requestDevice(deps(200), { userId, deviceId: s.deviceId, kind: 'calendar.read', params: {} })).toEqual({ status: 'no_answer' });
    await off();
    expect(taken).toBe('ok');
  });
});

describe('캘린더를 켠 기기', () => {
  it('켠 기기가 없으면 시키지 않는다', async () => {
    const s = await newSession(h);
    expect(await askCalendarDevices(deps(), { userId: s.user.id, kind: 'calendar.read', params: {} })).toEqual({ status: 'no_device' });
  });

  it('자기 기기만 켜고, 끄면 열린 요청과 확인 카드도 닫는다', async () => {
    const s = await newSession(h);
    const other = await newSession(h);
    const pending = async (kind: 'connect' | 'calendar_add', payload: object) =>
      (await h.t.db.insert(pendingActions).values({ userId: s.user.id, kind, payload }).returning())[0]!.id;
    const state = async (id: string) => (await h.t.db.select().from(pendingActions).where(eq(pendingActions.id, id)))[0]!.state;
    const connect = await pending('connect', { provider: 'device-calendar' });
    const card = await pending('calendar_add', { device: { deviceId: s.deviceId } });
    expect((await enable(s, other.deviceId)).statusCode).toBe(404);
    expect((await enable(s)).statusCode).toBe(204);
    expect(await state(connect)).toBe('done');
    const listed = await h.app.inject({ method: 'GET', url: '/v1/calendar-devices', headers: bearer(s) });
    expect(listed.json()).toEqual({ available: false, deviceId: s.deviceId, devices: [{ id: s.deviceId, model: 'Pixel' }] });
    expect((await enable(s)).statusCode).toBe(204);
    const userId = s.user.id;
    const off = await watch(userId, async (r) => {
      expect((await h.app.inject({ method: 'DELETE', url: `/v1/devices/${s.deviceId}/calendar`, headers: bearer(other) })).statusCode).toBe(404);
      await h.app.inject({ method: 'DELETE', url: `/v1/devices/${s.deviceId}/calendar`, headers: bearer(s) });
      expect((await answer(s, r.requestId, { ok: true })).statusCode).toBe(410);
    });
    expect((await requestDevice(deps(200), { userId, deviceId: s.deviceId, kind: 'calendar.read', params: {} })).status).toBe('no_answer');
    await off();
    expect(await h.t.db.select().from(calendarDevices).where(eq(calendarDevices.userId, userId))).toEqual([]);
    expect(await state(card)).toBe('expired');
  });

  it('같은 휴대폰에 다른 계정이 들어오면 앞 계정은 더 시키지 않고, 새 계정이 켠다', async () => {
    const before = await signIn(`before-${randomUUID()}`);
    await enable(before);
    const after = await signIn(`after-${randomUUID()}`, before.deviceId);
    const read = (userId: string) => askCalendarDevices(deps(30), { userId, kind: 'calendar.read', params: {} });
    expect(await read(before.user.id)).toEqual({ status: 'no_device' });
    expect((await enable(after)).statusCode).toBe(204);
    const [row] = await h.t.db.select().from(calendarDevices).where(eq(calendarDevices.deviceId, after.deviceId));
    expect(row!.userId).toBe(after.user.id);
  });

  it('마지막으로 말을 보낸 기기에 시키고, 읽기는 답이 없으면 다른 기기에 한 번 더 시킨다', async () => {
    const [first, second] = await twoPhones();
    expect(second.user.id).toBe(first.user.id);
    const userId = first.user.id;
    await enable(first);
    h.clock.now += 1_000;
    await enable(second);
    const [session] = await h.t.db.select().from(sessions).where(eq(sessions.deviceId, first.deviceId));
    await touchCalendarDevice(h.t.db, session!.id, new Date(h.clock.now));
    const asked: string[] = [];
    const off = await watch(userId, async (r) => {
      asked.push(r.deviceId);
      if (r.deviceId === second.deviceId) await answer(second, r.requestId, { ok: true, result: { events: [] } });
    });
    const read = { userId, kind: 'calendar.read', params: {} };
    expect(await askCalendarDevices(deps(100), { ...read, retry: true })).toEqual({ status: 'done', result: { events: [] }, deviceId: second.deviceId });
    expect(asked).toEqual([first.deviceId, second.deviceId]);
    // 쓰기는 한 기기에만 시킨다.
    asked.length = 0;
    expect(await askCalendarDevices(deps(30), read)).toEqual({ status: 'no_answer', deviceId: first.deviceId });
    await off();
    expect(asked).toEqual([first.deviceId]);
  });
});
