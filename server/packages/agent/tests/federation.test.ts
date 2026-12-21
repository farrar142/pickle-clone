import { generateText } from 'ai';
import { describe, expect, it } from 'vitest';
import { createFederationSession, createModelRouter, FederationError, loadLlmConfig, networkErrorText, refreshAfterSec } from '../src/index.js';

const ENV = {
  PICKLE_AUTH_ISSUER: 'https://auth.test',
  AI_IDENTITY_CLIENT_ID: 'cid',
  AI_IDENTITY_CLIENT_SECRET: 'sec',
  AI_FEDERATION_RULE_ID: 'fdrl_1',
  AI_ORGANIZATION_ID: 'org-1',
  AI_SERVICE_ACCOUNT_ID: 'svac_1',
  AI_WORKSPACE_ID: 'wrkspc_1',
};

interface Call {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** 가짜 발급자 + 가짜 Anthropic. 호출을 기록하고, 교환마다 새 JWT·새 액세스 토큰을 낸다. */
function fakeWorld(opts: { rejectTokens?: string[]; expiresIn?: number; issuerStatus?: number } = {}) {
  const calls: Call[] = [];
  let jwts = 0;
  let exchanges = 0;
  const rejected = new Set(opts.rejectTokens ?? []);
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const url = String(input);
    calls.push({ url, headers, body: String(init?.body ?? '') });
    if (url === 'https://auth.test/token') {
      if (opts.issuerStatus) return json(opts.issuerStatus, { error: 'invalid_client' });
      return json(200, { access_token: `h.p${++jwts}.s`, token_type: 'Bearer' });
    }
    if (url === 'https://api.anthropic.com/v1/oauth/token') {
      return json(200, { access_token: `sk-ant-oat01-${++exchanges}`, token_type: 'Bearer', expires_in: opts.expiresIn ?? 3600 });
    }
    if (rejected.has(headers.authorization ?? '')) return json(401, { type: 'error', error: { type: 'authentication_error', message: 'x' } });
    return json(200, { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: '안녕' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
  }) as typeof globalThis.fetch;
  const of = (u: string) => calls.filter((c) => c.url === u);
  return { fetch, calls, issuer: () => of('https://auth.test/token'), exchange: () => of('https://api.anthropic.com/v1/oauth/token'), api: () => calls.filter((c) => c.url.endsWith('/v1/messages')) };
}

const router = (w: ReturnType<typeof fakeWorld>, now?: () => number) => createModelRouter(loadLlmConfig(ENV), { fetch: w.fetch, ...(now ? { now } : {}) });
const ask = (r: ReturnType<typeof router>) => generateText({ model: r.model('main'), prompt: 'hi' });

describe('워크로드 신원 연동', () => {
  it('발급자 JWT 를 Anthropic 토큰으로 교환해 Bearer 로 부른다', async () => {
    const w = fakeWorld();
    await ask(router(w));
    const [issuer] = w.issuer();
    expect(issuer!.headers['content-type']).toContain('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(issuer!.body))).toEqual({
      grant_type: 'client_credentials',
      client_id: 'cid',
      client_secret: 'sec',
      resource: 'https://api.anthropic.com',
      scope: 'inference',
    });
    const [ex] = w.exchange();
    expect(ex!.headers['content-type']).toContain('application/json');
    expect(ex!.headers.authorization).toBeUndefined();
    expect(JSON.parse(ex!.body)).toEqual({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: 'h.p1.s',
      federation_rule_id: 'fdrl_1',
      organization_id: 'org-1',
      service_account_id: 'svac_1',
      workspace_id: 'wrkspc_1',
    });
    const [api] = w.api();
    expect(api!.headers.authorization).toBe('Bearer sk-ant-oat01-1');
    expect(api!.headers['x-api-key']).toBeUndefined();
  });

  it('AI_IDENTITY_SCOPE·AI_IDENTITY_RESOURCE 로 scope 와 resource 를 바꾼다', async () => {
    const w = fakeWorld();
    await ask(createModelRouter(loadLlmConfig({ ...ENV, AI_IDENTITY_SCOPE: 'other', AI_IDENTITY_RESOURCE: 'https://x.test' }), { fetch: w.fetch }));
    const form = Object.fromEntries(new URLSearchParams(w.issuer()[0]!.body));
    expect(form.scope).toBe('other');
    expect(form.resource).toBe('https://x.test');
  });

  it('선택 칸이 없으면 교환 본문에도 없다', async () => {
    const w = fakeWorld();
    const env: Record<string, string> = { ...ENV };
    delete env.AI_SERVICE_ACCOUNT_ID;
    delete env.AI_WORKSPACE_ID;
    await ask(createModelRouter(loadLlmConfig(env), { fetch: w.fetch }));
    expect(Object.keys(JSON.parse(w.exchange()[0]!.body)).sort()).toEqual(['assertion', 'federation_rule_id', 'grant_type', 'organization_id']);
  });

  it('만료 전에는 교환을 다시 하지 않고, 만료가 다가오면(120초 앞) 새 JWT 로 다시 교환한다', async () => {
    const w = fakeWorld({ expiresIn: 3600 });
    let t = 0;
    const r = router(w, () => t);
    await ask(r);
    await ask(r);
    expect(w.exchange()).toHaveLength(1);
    t = (3600 - 120) * 1000 + 1;
    await ask(r);
    expect(w.exchange()).toHaveLength(2);
    expect(w.issuer()).toHaveLength(2);
    expect(JSON.parse(w.exchange()[1]!.body).assertion).toBe('h.p2.s'); // jti 는 한 번만: 교환마다 새 JWT
    expect(w.api().map((c) => c.headers.authorization)).toEqual(['Bearer sk-ant-oat01-1', 'Bearer sk-ant-oat01-1', 'Bearer sk-ant-oat01-2']);
  });

  it('401 이면 새로 교환해 한 번만 다시 보낸다', async () => {
    const w = fakeWorld({ rejectTokens: ['Bearer sk-ant-oat01-1'] });
    await ask(router(w));
    expect(w.exchange()).toHaveLength(2);
    expect(w.api().map((c) => c.headers.authorization)).toEqual(['Bearer sk-ant-oat01-1', 'Bearer sk-ant-oat01-2']);
  });

  it('다시 교환한 토큰도 401 이면 그 오류를 그대로 낸다(더 재시도하지 않는다)', async () => {
    const w = fakeWorld({ rejectTokens: ['Bearer sk-ant-oat01-1', 'Bearer sk-ant-oat01-2'] });
    await expect(ask(router(w))).rejects.toThrow();
    expect(w.api()).toHaveLength(2);
    expect(w.exchange()).toHaveLength(2);
  });

  it('동시에 부르면 교환은 하나', async () => {
    const w = fakeWorld();
    const r = router(w);
    await Promise.all([ask(r), ask(r), ask(r)]);
    expect(w.exchange()).toHaveLength(1);
  });

  it('발급자가 거부하면 요청은 나가지 않고 오류에 비밀이 없다', async () => {
    const w = fakeWorld({ issuerStatus: 401 });
    const err = await ask(router(w)).catch((e: unknown) => e);
    expect(String((err as Error).message)).toContain('신원 발급자 거부(HTTP 401)');
    expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain('sec"');
    expect(w.api()).toHaveLength(0);
    expect(w.exchange()).toHaveLength(0);
  });

  it('수명이 짧으면 절반 지점에서 다시 교환한다', () => {
    expect(refreshAfterSec(3600)).toBe(3480);
    expect(refreshAfterSec(100)).toBe(50);
    expect(refreshAfterSec(undefined)).toBe(30);
  });

  describe('교환 연결 실패(리뷰 F12)', () => {
    const cfg = { identityTokenUrl: 'https://auth.test/token', clientId: 'c', clientSecret: 's', ruleId: 'r', organizationId: 'o' };
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const reset = () => new TypeError('fetch failed', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });

    it('교환이 연결 단계에서 실패하면 새 JWT 로 한 번 더 교환하고, 요청마다 시간 한도 신호를 단다', async () => {
      const seen: Array<{ url: string; signal: unknown }> = [];
      let failNext = true;
      const session = createFederationSession(cfg, {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          seen.push({ url, signal: init?.signal });
          if (url.endsWith('/v1/oauth/token') && failNext) {
            failNext = false;
            throw reset();
          }
          return url === 'https://auth.test/token' ? ok({ access_token: `h.p${seen.length}.s` }) : ok({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 });
        }) as typeof fetch,
      });
      expect(await session.token()).toBe('tok');
      expect(seen.map((x) => x.url.replace(/^https:\/\/[^/]+/, ''))).toEqual(['/token', '/v1/oauth/token', '/token', '/v1/oauth/token']);
      expect(seen.every((x) => x.signal instanceof AbortSignal)).toBe(true);
    });

    it('두 번 다 실패하면 원인 코드가 든 FederationError 를 낸다(4xx 는 다시 하지 않는다)', async () => {
      let n = 0;
      const down = createFederationSession(cfg, { fetch: (async (input: RequestInfo | URL) => (String(input).endsWith('/v1/oauth/token') ? (n++, Promise.reject(reset())) : ok({ access_token: 'h.p.s' }))) as typeof fetch });
      const err = await down.token().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(FederationError);
      expect((err as FederationError).detail.errorMessage).toBe('fetch failed (ECONNRESET)');
      expect(n).toBe(2);
      let m = 0;
      const refused = createFederationSession(cfg, {
        fetch: (async (input: RequestInfo | URL) => (String(input).endsWith('/v1/oauth/token') ? (m++, new Response('{}', { status: 403 })) : ok({ access_token: 'h.p.s' }))) as typeof fetch,
      });
      await expect(refused.token()).rejects.toThrow('HTTP 403');
      expect(m).toBe(1);
    });

    it('연결 오류 원인을 코드까지 한 줄로', () => {
      expect(networkErrorText(new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) }))).toBe('fetch failed (UND_ERR_CONNECT_TIMEOUT)');
      expect(networkErrorText(new DOMException('signal timed out', 'TimeoutError'))).toBe('TimeoutError');
    });
  });
});
