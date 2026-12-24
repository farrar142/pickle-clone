import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { devices } from '@pickle/db';
import { parseFirebaseClients } from '../src/firebaseApp.js';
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

describe('GET /v1/push/config', () => {
  const googleServices = JSON.stringify({
    project_info: { project_id: 'proj', project_number: '123' },
    client: [{ client_info: { mobilesdk_app_id: '1:123:android:abc', android_client_info: { package_name: 'app.example.self' } }, api_key: [{ current_key: 'key' }] }],
  });

  it('google-services.json 에서 그 패키지의 값을 주고, 없는 패키지는 null', async () => {
    const h = await createHarness({ firebaseClients: parseFirebaseClients(Buffer.from(googleServices).toString('base64')) });
    const s = await newSession(h);
    const get = async (pkg: string) => (await h.app.inject({ method: 'GET', url: `/v1/push/config?package=${pkg}`, headers: bearer(s) })).json();
    expect(await get('app.example.self')).toEqual({ firebase: { projectId: 'proj', appId: '1:123:android:abc', apiKey: 'key', senderId: '123' } });
    expect(await get('app.example.other')).toEqual({ firebase: null });
    await h.close();
  });

  it('비었거나 깨진 값은 빈 목록', () => {
    expect(parseFirebaseClients(undefined)).toEqual([]);
    expect(parseFirebaseClients('{깨짐')).toEqual([]);
  });
});
