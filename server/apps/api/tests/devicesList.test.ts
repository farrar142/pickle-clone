import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connections, sessions } from '@pickle/db';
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
    return (res.json() as { items: Array<{ id: string; model: string; appVersion: string; lastSeenAt: string; current: boolean; removable: boolean }> }).items;
  };

  it('내 기기만 보이고 요청한 기기에 current 가 붙는다', async () => {
    const a = await signIn('devices-me', 'Pixel 9');
    const b = await signIn('devices-me', 'Galaxy');
    const other = await signIn('devices-other', 'iPhone');

    const mine = await list(a);
    expect(mine.map((d) => [d.id, d.current]).sort()).toEqual([[a.deviceId, true], [b.deviceId, false]].sort());
    expect(mine.map((d) => [d.id, d.removable]).sort()).toEqual([[a.deviceId, false], [b.deviceId, true]].sort());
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

describe('기기 로그아웃과 까닭 (§16.26)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ maxDevices: 2 });
  });
  afterAll(() => h.close());

  const signIn = async (sub: string, deviceId: string = randomUUID()) => {
    const { verifier, challenge } = appPair();
    const { ticket } = await login(h, { challenge, sub, inviteToken: (await newInvite(h)).token });
    const res = await h.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: { ticket, appVerifier: verifier, device: { id: deviceId, model: 'Pixel', appVersion: '0.1.7' } } });
    return { ...(res.json() as Session), deviceId };
  };
  const refresh = async (s: Session) => {
    const res = await h.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: s.refreshToken } });
    return res.statusCode === 200 ? 'ok' : (res.json() as { error: { code: string } }).error.code;
  };
  const call = (s: Session, method: 'GET' | 'POST' | 'DELETE', url: string) => h.app.inject({ method, url, headers: bearer(s) });

  it('하나를 로그아웃하면 그 기기만 끝나고 까닭을 받는다', async () => {
    const a = await signIn('one-out');
    const b = await signIn('one-out');
    expect((await call(a, 'DELETE', `/v1/devices/${a.deviceId}`)).statusCode).toBe(404);
    expect((await call(a, 'DELETE', `/v1/devices/${b.deviceId}`)).statusCode).toBe(204);
    expect((await call(b, 'GET', '/v1/devices')).statusCode).toBe(401);
    expect([await refresh(b), await refresh(a)]).toEqual(['signed_out_remote', 'ok']);
    // 토큰을 모르는 쪽에는 까닭을 말하지 않는다.
    expect(await refresh({ ...b, refreshToken: `${b.refreshToken.slice(0, -2)}xx` })).toBe('invalid_refresh');
  });

  it('다른 기기를 모두 로그아웃한다. 남의 기기는 건드리지 않는다', async () => {
    const a = await signIn('all-out');
    const b = await signIn('all-out');
    const other = await signIn('someone-else');
    expect((await call(a, 'DELETE', `/v1/devices/${other.deviceId}`)).statusCode).toBe(404);
    expect((await call(a, 'POST', '/v1/devices/sign-out-others')).statusCode).toBe(204);
    expect([await refresh(a), await refresh(b), await refresh(other)]).toEqual(['ok', 'signed_out_remote', 'ok']);
  });

  it('상한을 넘으면 가장 오래 쓰지 않은 기기를 로그아웃하고 새 로그인은 된다', async () => {
    const first = await signIn('too-many');
    h.clock.now += 60_000;
    const second = await signIn('too-many');
    h.clock.now += 60_000;
    const third = await signIn('too-many');
    expect([await refresh(first), await refresh(second), await refresh(third)]).toEqual(['signed_out_limit', 'ok', 'ok']);
  });

  it('지난 갱신 토큰을 다시 쓰면 계정 보호로 끝난다', async () => {
    const a = await signIn('reuse');
    expect(await refresh(a)).toBe('ok');
    h.clock.now += 60_000;
    expect(await refresh(a)).toBe('signed_out_protection');
  });

  it('카드·비밀번호·연결이 있으면 화면 잠금이 필요하다', async () => {
    const a = await signIn('locked');
    const policy = async () => (await call(a, 'GET', '/v1/account/security')).json();
    expect(await policy()).toEqual({ unlockCheckDays: 30, screenLockRequired: false });
    await h.t.db.insert(connections).values({ userId: a.user.id, provider: 'google', accountEmail: 'me@example.com', accountKey: `google:${a.user.id}` });
    expect(await policy()).toEqual({ unlockCheckDays: 30, screenLockRequired: true });
  });
});
