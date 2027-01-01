// 휴대폰 데이터 켜기·끄기·공개 범위(명세 21 §16.31).
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deviceRequests, users } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});

const call = (s: Session, method: 'GET' | 'PUT' | 'DELETE' | 'PATCH', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });

describe('휴대폰 데이터', () => {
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
});
