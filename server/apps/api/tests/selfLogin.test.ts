import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authIdentities } from '@pickle/db';
import { loadConfig, SELF_PUBLIC_BASE_URL } from '../src/config.js';
import { createHarness, TEST_ENV, type Harness } from './helpers.js';

const CODE = 'FAKEFAKEFAKE2345';
const SELF_ENV = { SELF_LOGIN: '1', SELF_ACCESS_CODE: CODE, SESSION_JWT_SECRET: TEST_ENV.SESSION_JWT_SECRET, REDIS_URL: TEST_ENV.REDIS_URL };

describe('SELF_LOGIN 이 켜지는 조건', () => {
  it('OAuth 설정 없이 SELF_LOGIN=1 이면 켜지고 주소는 자리값', () => {
    const c = loadConfig({ ...SELF_ENV, PUBLIC_BASE_URL: 'https://ignored.example.test' });
    expect(c.selfLogin).toEqual({ accessCode: CODE });
    expect(c.publicBaseUrl).toBe(SELF_PUBLIC_BASE_URL);
  });

  it.each(['PICKLE_AUTH_ISSUER', 'PICKLE_AUTH_CLIENT_ID', 'PICKLE_AUTH_CLIENT_SECRET', 'PICKLE_AUTH_REDIRECT_URI'])('%s 가 하나라도 있으면 시작하지 않는다', (key) => {
    expect(() => loadConfig({ ...SELF_ENV, [key]: 'x' })).toThrow('함께 켤 수 없다');
  });

  it('OAuth 배포의 설정에 SELF_LOGIN 을 더해도 시작하지 않는다', () => {
    expect(() => loadConfig({ ...TEST_ENV, SELF_LOGIN: '1', SELF_ACCESS_CODE: CODE })).toThrow('함께 켤 수 없다');
  });

  it.each([undefined, '', '0', 'true', 'yes', ' 1'])('SELF_LOGIN=%j 은 꺼짐', (value) => {
    expect(loadConfig({ ...TEST_ENV, SELF_LOGIN: value }).selfLogin).toBeNull();
  });

  it('접속 코드가 없거나 16자보다 짧으면 시작하지 않는다', () => {
    expect(() => loadConfig({ ...SELF_ENV, SELF_ACCESS_CODE: '' })).toThrow('SELF_ACCESS_CODE');
    expect(() => loadConfig({ ...SELF_ENV, SELF_ACCESS_CODE: 'SHORT-CODE' })).toThrow('16자');
  });
});

const device = () => ({ id: randomUUID(), model: 'test-phone', appVersion: '0.1.0' });

describe('POST /v1/auth/self', () => {
  let h: Harness;
  beforeAll(async () => {
    // 셀프 설정이 실제로 만드는 값(OAuth 칸이 빈 것)으로 앱이 서야 한다.
    const { authIssuer, authClientId, authClientSecret, authRedirectUri, publicBaseUrl, loginMethods, selfLogin } = loadConfig(SELF_ENV);
    h = await createHarness({ authIssuer, authClientId, authClientSecret, authRedirectUri, publicBaseUrl, loginMethods, selfLogin }, { idp: undefined });
  });
  afterAll(() => h.close());

  const signIn = (code: string, ip = '192.0.2.1', d: unknown = device()) => h.app.inject({ method: 'POST', url: '/v1/auth/self', payload: { code, device: d }, remoteAddress: ip });

  it('맞는 코드면 세션을 주고, 다시 들어와도 같은 계정 하나', async () => {
    const first = await signIn('fake-fake-fake-2345');
    expect(first.statusCode).toBe(200);
    expect(first.json().user.onboardingStep).toBe('terms');
    const second = await signIn(CODE);
    expect(second.json().user.id).toBe(first.json().user.id);
    expect(await h.t.db.select().from(authIdentities).where(eq(authIdentities.provider, 'self'))).toHaveLength(1);
    const me = await h.app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: `Bearer ${second.json().accessToken}` } });
    expect(me.statusCode).toBe(200);
  });

  it('틀린 코드는 401, 기기 정보가 없으면 400', async () => {
    expect((await signIn('WRONGWRONGWRONG22', '192.0.2.2')).json().error.code).toBe('code_invalid');
    expect((await signIn(CODE, '192.0.2.2', { id: 'x' })).statusCode).toBe(400);
  });

  it('1분에 5번을 넘기면 맞는 코드도 막고, 1분 뒤에 풀린다', async () => {
    for (let i = 0; i < 5; i++) await signIn('WRONGWRONGWRONG22', '192.0.2.3');
    expect((await signIn(CODE, '192.0.2.3')).statusCode).toBe(429);
    h.clock.now += 60_000;
    expect((await signIn(CODE, '192.0.2.3')).statusCode).toBe(200);
  });

  it('methods 는 code 만 말하고 브라우저 로그인 길은 없다', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/v1/auth/methods' })).json()).toEqual({ methods: [{ type: 'code' }] });
    expect((await h.app.inject({ method: 'GET', url: '/auth/start?provider=google' })).statusCode).toBe(404);
  });
});

describe('SELF_LOGIN 이 꺼진 서버', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  it('접속 코드 길이 없다', async () => {
    const res = await h.app.inject({ method: 'POST', url: '/v1/auth/self', payload: { code: CODE, device: device() } });
    expect(res.statusCode).toBe(404);
  });
});
