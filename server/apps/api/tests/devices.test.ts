import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { devices } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

describe('POST /v1/devices/push-token', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  const post = (s: { accessToken: string }, payload: unknown) => h.app.inject({ method: 'POST', url: '/v1/devices/push-token', headers: bearer(s), payload: payload as object });
  const tokenOf = async (deviceId: string) => (await h.t.db.select().from(devices).where(eq(devices.id, deviceId)))[0]!.fcmToken;

  it('등록·갱신은 204, 기기에 토큰이 남는다', async () => {
    const s = await newSession(h);
    expect((await post(s, { fcmToken: 'tok-1' })).statusCode).toBe(204);
    expect(await tokenOf(s.deviceId)).toBe('tok-1');
    expect((await post(s, { fcmToken: 'tok-2' })).statusCode).toBe(204);
    expect(await tokenOf(s.deviceId)).toBe('tok-2');
    // 진행 알림은 그것을 그리는 앱만 켠다.
    const progressOf = async () => (await h.t.db.select().from(devices).where(eq(devices.id, s.deviceId)))[0]!.taskProgress;
    expect(await progressOf()).toBe(false);
    await post(s, { fcmToken: 'tok-2', taskProgress: true });
    expect(await progressOf()).toBe(true);
  });

  it('로그인 안 했거나 토큰이 비면 거부', async () => {
    const s = await newSession(h);
    expect((await h.app.inject({ method: 'POST', url: '/v1/devices/push-token', payload: { fcmToken: 'x' } })).statusCode).toBe(401);
    expect((await post(s, { fcmToken: '' })).statusCode).toBe(400);
    expect((await post(s, {})).statusCode).toBe(400);
  });

  it('같은 토큰이 다른 기기에 있으면 그쪽에서 지운다', async () => {
    const a = await newSession(h);
    const b = await newSession(h);
    await post(a, { fcmToken: 'shared' });
    await post(b, { fcmToken: 'shared' });
    expect(await tokenOf(a.deviceId)).toBeNull();
    expect(await tokenOf(b.deviceId)).toBe('shared');
  });

  it('로그아웃하면 그 기기의 토큰이 지워진다', async () => {
    const s = await newSession(h);
    await post(s, { fcmToken: 'bye' });
    expect((await h.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(s) })).statusCode).toBe(204);
    expect(await tokenOf(s.deviceId)).toBeNull();
  });
});
