// 휴대폰 데이터 켜기·끄기·공개 범위(명세 21 §16.31).
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, deviceRequests, messages, userLocations, users } from '@pickle/db';
import { offerConnectCard } from '@pickle/core/connect/reconnect.js';
import { LOCATION_KEEP_MS, phoneKinds, sweepLocations } from '@pickle/events';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

let h: Harness;
const notices: Array<{ kind: string; userId: string; event?: string }> = [];
beforeAll(async () => {
  h = await createHarness({}, { noticeQueue: { add: async (_name: string, job: { kind: string; userId: string }) => void notices.push(job) } as never });
});
afterAll(async () => {
  await h.close();
});

const call = (s: Session, method: 'GET' | 'PUT' | 'DELETE' | 'PATCH', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });

describe('휴대폰 데이터', () => {
  it('부탁하던 중에 띄운 카드는 켜면 닫고 그 부탁을 이어 간다', async () => {
    const s = await newSession(h);
    const userId = s.user.id;
    await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    const id = (await call(s, 'GET', '/v1/phone-data')).json().deviceId as string;
    const [asked] = await h.t.db.insert(messages).values({ userId, role: 'user', kind: 'text', body: { text: '여기 날씨 어때?' }, clientId: 'q', seq: 1 }).returning();
    const offer = (provider: 'phone:location' | 'phone:music' | 'device-calendar', until: number) =>
      offerConnectCard({ db: h.t.db, redis: h.redis }, { userId, messageId: asked!.id, provider, resumeUntil: new Date(until).toISOString(), card: { title: '허용해 주세요', body: '', buttonLabel: '접근 허용' } });
    const turns = () => h.chatJobs.filter((j) => j.userId === userId).length;
    const said = async () => (await h.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((m) => m.role === 'user').map((m) => (m.body as { text: string }).text);

    await offer('phone:location', h.clock.now + 60_000);
    expect((await call(s, 'PUT', `/v1/devices/${id}/phone-data/location`)).statusCode).toBe(204);
    await h.waitJobs(userId, 1);
    expect(await said()).toEqual(['여기 날씨 어때?', '접근을 허용했어요. 하던 부탁을 이어서 해 주세요.']);
    expect((await h.t.db.select().from(cards).where(eq(cards.userId, userId))).map((c) => (c.state as { status: string }).status)).toEqual(['done']);
    await call(s, 'PUT', `/v1/devices/${id}/phone-data/location`);
    expect(turns()).toBe(1);

    await offer('device-calendar', h.clock.now + 60_000);
    expect((await call(s, 'PUT', `/v1/devices/${id}/calendar`)).statusCode).toBe(204);
    await h.waitJobs(userId, 2);

    // 하루가 지난 카드는 닫기만 한다.
    await offer('phone:music', h.clock.now - 1);
    await call(s, 'PUT', `/v1/devices/${id}/phone-data/music`);
    expect(turns()).toBe(2);
  });

  it('자기 휴대폰에서만 켜고, 끄면 기다리던 요청을 닫는다', async () => {
    const s = await newSession(h);
    const me = (await call(s, 'GET', '/v1/phone-data')).json();
    expect(me).toMatchObject({ devices: [], shared: [] });
    const id = me.deviceId as string;
    expect((await call(s, 'PUT', `/v1/devices/${id}/phone-data/music`)).statusCode).toBe(204);
    expect((await call(s, 'PUT', `/v1/devices/${id}/phone-data/health`)).statusCode).toBe(400);
    expect((await call(await newSession(h), 'PUT', `/v1/devices/${id}/phone-data/music`)).statusCode).toBe(404);
    expect((await call(s, 'GET', '/v1/phone-data')).json().devices).toMatchObject([{ id, kinds: ['music'] }]);
    const [asked] = await h.t.db.insert(deviceRequests).values({ userId: s.user.id, deviceId: id, kind: 'phone.read', params: { kind: 'music' }, expiresAt: new Date(Date.now() + 60_000) }).returning();
    expect((await call(s, 'DELETE', `/v1/devices/${id}/phone-data/music`)).statusCode).toBe(204);
    expect((await h.t.db.select().from(deviceRequests).where(eq(deviceRequests.id, asked!.id)))[0]!.state).toBe('expired');
    expect((await call(s, 'GET', '/v1/phone-data')).json().devices).toEqual([]);
  });

  it('공개 범위는 기본이 말하지 않음이고, 좁히면 상대에게 보낼 글을 다시 보게 한다', async () => {
    const s = await newSession(h);
    const version = async () => (await h.t.db.select({ v: users.shareVersion }).from(users).where(eq(users.id, s.user.id)))[0]!.v;
    expect((await call(s, 'PATCH', '/v1/phone-data/alarm', { peerShare: 'by_level' })).statusCode).toBe(400);
    expect((await call(s, 'PATCH', '/v1/phone-data/calendar', { peerShare: 'by_level' })).statusCode).toBe(204);
    expect((await call(s, 'GET', '/v1/phone-data')).json().shared).toEqual(['calendar']);
    const before = await version();
    expect((await call(s, 'PATCH', '/v1/phone-data/calendar', { peerShare: 'never' })).statusCode).toBe(204);
    expect(await version()).toBe(before + 1);
  });

  it('백그라운드 위치를 켠 휴대폰의 위치만 받고, 같은 곳은 되풀이해 말을 걸지 않는다', async () => {
    const s = await newSession(h);
    const id = (await call(s, 'GET', '/v1/phone-data')).json().deviceId as string;
    const send = async (lat: number, event: string) => (await h.app.inject({ method: 'POST', url: '/v1/location', headers: bearer(s), payload: { lat, lng: 127, event } })).statusCode;
    const spoken = () => notices.filter((j) => j.kind === 'location' && j.userId === s.user.id).map((j) => j.event);
    await call(s, 'PUT', `/v1/devices/${id}/phone-data/location`);
    expect(await send(37, 'arrive')).toBe(404);
    await call(s, 'PUT', `/v1/devices/${id}/phone-data/location_background`);
    expect(await send(37, 'jump')).toBe(400);

    expect(await send(37, 'arrive')).toBe(204);
    // 바로 말한 곳과 가까운 이동은 말하지 않는다.
    await send(37.001, 'leave');
    await send(37.1, 'move');
    await send(37.1, 'leave');
    await send(37.5, 'move');
    expect(spoken()).toEqual(['arrive', 'leave', 'move']);

    const row = async () => h.t.db.select().from(userLocations).where(eq(userLocations.userId, s.user.id));
    expect(await row()).toMatchObject([{ lat: 37.5 }]);
    await call(s, 'DELETE', `/v1/devices/${id}/phone-data/location`);
    expect(await row()).toEqual([]);
    expect((await call(s, 'GET', '/v1/phone-data')).json().devices).toEqual([]);
  });

  it('로그아웃하면 그 휴대폰의 위치를 지우고, 하루 넘게 새 위치가 없어도 지운다', async () => {
    const s = await newSession(h);
    const id = (await call(s, 'GET', '/v1/phone-data')).json().deviceId as string;
    await call(s, 'PUT', `/v1/devices/${id}/phone-data/location`);
    await call(s, 'PUT', `/v1/devices/${id}/phone-data/location_background`);
    const send = () => h.app.inject({ method: 'POST', url: '/v1/location', headers: bearer(s), payload: { lat: 37, lng: 127, event: 'arrive' } });
    const kept = async () => (await h.t.db.select().from(userLocations).where(eq(userLocations.userId, s.user.id))).length;

    await send();
    const at = (await h.t.db.select().from(userLocations).where(eq(userLocations.userId, s.user.id)))[0]!.at.getTime();
    await sweepLocations(h.t.db, new Date(at + LOCATION_KEEP_MS - 60_000));
    expect(await kept()).toBe(1);
    await sweepLocations(h.t.db, new Date(at + LOCATION_KEEP_MS + 60_000));
    expect(await kept()).toBe(0);

    await send();
    expect((await h.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(s) })).statusCode).toBe(204);
    expect(await kept()).toBe(0);
  });

  it('로그아웃한 휴대폰은 다시 로그인할 때까지 켠 것으로 보지 않는다', async () => {
    const phone = await newSession(h);
    const id = (await call(phone, 'GET', '/v1/phone-data')).json().deviceId as string;
    await call(phone, 'PUT', `/v1/devices/${id}/phone-data/music`);
    expect([...(await phoneKinds(h.t.db, phone.user.id))]).toEqual(['music']);
    expect((await h.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(phone) })).statusCode).toBe(204);
    expect([...(await phoneKinds(h.t.db, phone.user.id))]).toEqual([]);
  });
});
