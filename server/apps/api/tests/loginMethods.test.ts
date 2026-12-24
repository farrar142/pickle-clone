import { describe, expect, it } from 'vitest';
import { loadConfig, PLACEHOLDER_BASE_URL } from '../src/config.js';
import { createHarness, TEST_ENV } from './helpers.js';

const BASE = { SESSION_JWT_SECRET: TEST_ENV.SESSION_JWT_SECRET, REDIS_URL: TEST_ENV.REDIS_URL };

describe('LOGIN_METHODS', () => {
  it('비우면 oidc 다', () => {
    expect(loadConfig(TEST_ENV).loginMethods).toEqual(['oidc']);
  });

  it('직접 적으면 함께 켜고, 필수 값은 켠 방식만 본다', () => {
    const password = { ...BASE, LOGIN_METHODS: 'password', MAIL_PRESET: 'gmail', MAIL_USER: 'a@pickle.test', MAIL_PASSWORD: 'x' };
    expect(loadConfig({ ...TEST_ENV, ...password, LOGIN_METHODS: 'password, oidc' }).loginMethods).toEqual(['oidc', 'password']);
    const only = loadConfig(password);
    expect([only.authIssuer, only.publicBaseUrl]).toEqual(['', PLACEHOLDER_BASE_URL]);
    expect(loadConfig({ ...password, PUBLIC_BASE_URL: 'https://pickle.test/' }).publicBaseUrl).toBe('https://pickle.test');
  });

  it('모르는 방식, 켠 방식의 빠진 값은 시작하지 않는다', () => {
    expect(() => loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,saml' })).toThrow('saml');
    expect(() => loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,code' })).toThrow('code');
    expect(() => loadConfig({ ...BASE, LOGIN_METHODS: 'oidc' })).toThrow('PUBLIC_BASE_URL');
  });

  it('GET /v1/auth/methods 는 로그인 없이 켠 방식을 내고, 끈 방식의 라우트는 없다', async () => {
    const h = await createHarness();
    try {
      const res = await h.app.inject({ method: 'GET', url: '/v1/auth/methods' });
      expect(res.json()).toEqual({
        methods: [{ type: 'oidc', buttons: [{ id: 'google', label: 'Google로 계속하기' }, { id: 'kakao', label: '카카오로 계속하기' }] }],
      });
      expect((await h.app.inject({ method: 'POST', url: '/v1/auth/password/login', payload: {} })).statusCode).toBe(404);
    } finally {
      await h.close();
    }
  });
});
