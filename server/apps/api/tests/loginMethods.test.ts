import { describe, expect, it } from 'vitest';
import { loadConfig, SELF_PUBLIC_BASE_URL } from '../src/config.js';
import { createHarness, TEST_ENV } from './helpers.js';

const CODE = 'FAKEFAKEFAKE2345';
const BASE = { SESSION_JWT_SECRET: TEST_ENV.SESSION_JWT_SECRET, REDIS_URL: TEST_ENV.REDIS_URL };

describe('LOGIN_METHODS', () => {
  it('새 설정이 없으면 지금과 같다', () => {
    expect(loadConfig(TEST_ENV).loginMethods).toEqual(['oidc']);
    expect(loadConfig({ ...BASE, SELF_LOGIN: '1', SELF_ACCESS_CODE: CODE }).loginMethods).toEqual(['code']);
  });

  it('직접 적으면 함께 켜고, 필수 값은 켠 방식만 본다', () => {
    const both = loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'code, oidc', SELF_ACCESS_CODE: CODE });
    expect(both.loginMethods).toEqual(['oidc', 'code']);
    expect(both.selfLogin).toEqual({ accessCode: CODE });
    const code = loadConfig({ ...BASE, LOGIN_METHODS: 'code', SELF_ACCESS_CODE: CODE });
    expect([code.authIssuer, code.publicBaseUrl]).toEqual(['', SELF_PUBLIC_BASE_URL]);
    expect(loadConfig({ ...BASE, LOGIN_METHODS: 'code', SELF_ACCESS_CODE: CODE, PUBLIC_BASE_URL: 'https://pickle.test/' }).publicBaseUrl).toBe('https://pickle.test');
  });

  it('모르는 방식, 켠 방식의 빠진 값은 시작하지 않는다', () => {
    expect(() => loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,saml' })).toThrow('saml');
    expect(() => loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,code' })).toThrow('SELF_ACCESS_CODE');
    expect(() => loadConfig({ ...BASE, LOGIN_METHODS: 'oidc' })).toThrow('PUBLIC_BASE_URL');
  });

  it('GET /v1/auth/methods 는 로그인 없이 켠 방식을 내고, 끈 방식의 라우트는 없다', async () => {
    const h = await createHarness();
    try {
      const res = await h.app.inject({ method: 'GET', url: '/v1/auth/methods' });
      expect(res.json()).toEqual({
        methods: [{ type: 'oidc', buttons: [{ id: 'google', label: 'Google로 계속하기' }, { id: 'kakao', label: '카카오로 계속하기' }] }],
      });
      expect((await h.app.inject({ method: 'POST', url: '/v1/auth/self', payload: {} })).statusCode).toBe(404);
    } finally {
      await h.close();
    }
  });
});
