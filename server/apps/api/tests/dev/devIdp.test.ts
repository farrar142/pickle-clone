import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { devIdpOptionsFromEnv, startDevIdp } from '../../src/dev/devIdp.js';
import { createIdpClient } from '../../src/idp.js';
import { appPair, createHarness, oidcAt, type Harness } from '../helpers.js';

describe('개발용 가짜 IdP', () => {
  let h: Harness;
  let dev: Awaited<ReturnType<typeof startDevIdp>>;
  beforeAll(async () => {
    h = await createHarness();
    dev = await startDevIdp({ clientId: 'client-1', clientSecret: 'secret-1', redirectUri: 'https://pickle.test/auth/callback', port: 0 });
  });
  afterAll(async () => {
    await dev.close();
    await h.close();
  });

  it('api 의 로그인 중개가 끝까지 돈다: /auth/start → /login → /authorize → /auth/callback → 티켓', async () => {
    const { buildApp } = await import('../../src/app.js');
    const app = buildApp({ db: h.t.db, config: { ...h.config, oidc: oidcAt(dev.url) }, redis: h.redis, now: () => h.clock.now, setupQueue: { enqueue: async () => {} } });
    await app.ready();
    try {
      const { challenge } = appPair();
      const start = await app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${challenge}&invite_token=x` });
      // 초대 코드가 없는 가입은 막힌다 — 이미 가입한 신원으로 로그인하는 경우만 본다.
      expect(start.headers.location).toContain('invite_required');

      const s2 = await app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${challenge}` });
      const loginUrl = new URL(s2.headers.location as string);
      expect(loginUrl.origin).toBe(dev.url);
      const page = await fetch(loginUrl);
      expect(await page.text()).toContain('dev-user-1');
      loginUrl.searchParams.set('sub', 'dev-user-1');
      const auth = await fetch(loginUrl, { redirect: 'manual' });
      const authorize = await fetch(new URL(auth.headers.get('location')!, dev.url), { redirect: 'manual' });
      const back = new URL(authorize.headers.get('location')!);
      expect(back.origin + back.pathname).toBe('https://pickle.test/auth/callback');
      const cb = await app.inject({ method: 'GET', url: `/auth/callback?code=${back.searchParams.get('code')}&state=${back.searchParams.get('state')}` });
      // 가입 전 신원이라 초대가 필요하다고 답하면, IdP 의 서명·nonce·PKCE 검증까지는 통과한 것이다.
      expect(cb.headers.location).toContain('invite_required');
    } finally {
      await app.close();
    }
  });

  const next = '/authorize?response_type=code&state=s';
  const loginPage = (params: Record<string, string>) => fetch(`${dev.url}/login/kakao?${new URLSearchParams(params)}`, { redirect: 'manual' });

  it('로그인 화면에서 새 사용자 이름을 넣어 보낼 수 있고 기존 링크 셋도 남는다', async () => {
    const html = await (await loginPage({ next })).text();
    expect(html).toContain('<meta name="viewport"');
    expect(html).toContain('<form method="get" action="/login/kakao">');
    expect(html).toContain(`<input type="hidden" name="next" value="${next.replaceAll('&', '&#38;')}">`);
    expect(html).toMatch(/<input name="sub"[^>]* required/);
    expect(html).toContain('<button type="submit">로그인</button>');
    for (const s of ['dev-user-1', 'dev-user-2', 'dev-user-3']) expect(html).toContain(`>${s}</a>`);
  });

  it.each(['sub', 'dev_sub'])('/login 은 %s 를 받으면 그 사용자로 넘긴다', async (name) => {
    const res = await loginPage({ next, [name]: '새 사람' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${next}&dev_sub=${encodeURIComponent('새 사람')}`);
  });

  it('토큰 교환은 id_token 의 서명·nonce 를 api 의 검증 그대로 통과한다', async () => {
    const client = createIdpClient(oidcAt(dev.url)[0]!);
    const verifier = 'v'.repeat(43);
    const { createHash } = await import('node:crypto');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const authorize = await fetch(
      `${dev.url}/authorize?${new URLSearchParams({ response_type: 'code', client_id: 'client-1', redirect_uri: 'https://pickle.test/auth/callback', state: 's', nonce: 'n1', code_challenge: challenge, code_challenge_method: 'S256', dev_sub: 'dev-user-2' })}`,
      { redirect: 'manual' },
    );
    const code = new URL(authorize.headers.get('location')!).searchParams.get('code')!;
    expect(await client.exchange(code, verifier, 'n1')).toMatchObject({ subject: 'dev-user-2' });
  });

  it('등록하지 않은 redirect_uri 는 거부', async () => {
    const res = await fetch(`${dev.url}/authorize?client_id=client-1&redirect_uri=https://evil.example/cb&response_type=code&state=s&code_challenge=c&code_challenge_method=S256`, { redirect: 'manual' });
    expect(res.status).toBe(400);
  });
});

describe('가짜 IdP env', () => {
  it('기본은 127.0.0.1 바인드', () => {
    const r = devIdpOptionsFromEnv({});
    expect(r.ok && r.options.host).toBe('127.0.0.1');
    expect(r.ok && r.options.issuer).toBeUndefined();
  });
  it('운영(NODE_ENV=production)에서는 DEV_IDP_ALLOW=1 이 없으면 거절한다', () => {
    expect(devIdpOptionsFromEnv({ NODE_ENV: 'production' }).ok).toBe(false);
    expect(devIdpOptionsFromEnv({ NODE_ENV: 'production', DEV_IDP_ALLOW: '0' }).ok).toBe(false);
  });
  it('DEV_IDP_ALLOW=1 이면 host·issuer 를 env 로 받는다', () => {
    const r = devIdpOptionsFromEnv({ NODE_ENV: 'production', DEV_IDP_ALLOW: '1', DEV_IDP_HOST: '0.0.0.0', DEV_IDP_ISSUER: 'http://idp.example.test:55401/', DEV_IDP_PORT: '8090' });
    expect(r.ok && r.options).toMatchObject({ host: '0.0.0.0', issuer: 'http://idp.example.test:55401', port: 8090 });
  });
  it('issuer 를 정하면 그 값을 url 로 쓴다', async () => {
    const d = await startDevIdp({ clientId: 'c', clientSecret: 's', redirectUri: 'http://x/cb', port: 0, issuer: 'http://idp.example:1' });
    try {
      expect(d.url).toBe('http://idp.example:1');
    } finally {
      await d.close();
    }
  });
});
