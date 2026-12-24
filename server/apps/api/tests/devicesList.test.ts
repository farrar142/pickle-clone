import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessions } from '@pickle/db';
import { appPair, bearer, createHarness, login, newInvite, type Harness, type Session } from './helpers.js';

describe('GET /v1/devices', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  /** 같은 sub 로 부르면 같은 사용자의 다른 기기 로그인. */
  const signIn = async (sub: string, model: string, deviceId: string = randomUUID()) => {
    const { verifier, challenge } = appPair();
    const inv = await newInvite(h);
    const { ticket } = await login(h, { challenge, sub, inviteToken: inv.token });
    const res = await h.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: { ticket, appVerifier: verifier, device: { id: deviceId, model, appVersion: '0.1.7' } } });
    expect(res.statusCode).toBe(200);
    return { ...(res.json() as Session), deviceId };
  };
  const list = async (s: { accessToken: string }) => {
    const res = await h.app.inject({ method: 'GET', url: '/v1/devices', headers: bearer(s) });
    expect(res.statusCode).toBe(200);
    return (res.json() as { items: Array<{ id: string; model: string; appVersion: string; lastSeenAt: string; current: boolean }> }).items;
  };

  it('내 기기만 보이고 요청한 기기에 current 가 붙는다', async () => {
    const a = await signIn('devices-me', 'Pixel 9');
    const b = await signIn('devices-me', 'Galaxy');
    const other = await signIn('devices-other', 'iPhone');

    const mine = await list(a);
    expect(mine.map((d) => [d.id, d.current]).sort()).toEqual([[a.deviceId, true], [b.deviceId, false]].sort());
    expect(mine.find((d) => d.id === a.deviceId)).toMatchObject({ model: 'Pixel 9', appVersion: '0.1.7', lastSeenAt: new Date(h.clock.now).toISOString() });
    expect((await list(other)).map((d) => d.id)).toEqual([other.deviceId]);
  });

  it('로그아웃했거나 만료된 세션만 남은 기기는 빠진다', async () => {
    const a = await signIn('devices-dead', 'A');
    const b = await signIn('devices-dead', 'B');
    const c = await signIn('devices-dead', 'C');
    await h.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(b) });
    await h.t.db.update(sessions).set({ expiresAt: new Date(h.clock.now - 1) }).where(eq(sessions.deviceId, c.deviceId));
    expect((await list(a)).map((d) => d.id)).toEqual([a.deviceId]);
  });

  it('덮어 깐 앱이 알리면 그 기기의 앱 버전만 바뀐다', async () => {
    const a = await signIn('devices-update', 'A');
    const b = await signIn('devices-update', 'B');
    const res = await h.app.inject({ method: 'POST', url: '/v1/devices/app-version', headers: bearer(a), payload: { appVersion: '0.2.0' } });
    expect(res.statusCode).toBe(204);
    expect((await list(a)).map((d) => [d.id, d.appVersion]).sort()).toEqual([[a.deviceId, '0.2.0'], [b.deviceId, '0.1.7']].sort());
    for (const payload of [{}, { appVersion: '' }, { appVersion: 'x'.repeat(51) }]) {
      expect((await h.app.inject({ method: 'POST', url: '/v1/devices/app-version', headers: bearer(a), payload })).statusCode).toBe(400);
    }
  });

  it('로그인 안 했으면 401', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/v1/devices' })).statusCode).toBe(401);
  });
});
