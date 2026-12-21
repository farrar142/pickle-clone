import { generateText } from 'ai';
import { describe, expect, it } from 'vitest';
import { createModelRouter, LlmNotConfiguredError, loadLlmConfig } from '../src/index.js';

interface Seen {
  url: string;
  headers: Record<string, string>;
  body: { model: string };
}

/** 실제 네트워크 대신 요청을 기록하고 Anthropic 꼴의 답을 돌려주는 fetch. */
function fakeFetch(seen: Seen[]): typeof globalThis.fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    seen.push({ url: String(input), headers, body: JSON.parse(String(init?.body)) });
    return new Response(
      JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: '안녕하세요' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof globalThis.fetch;
}

const ask = (router: ReturnType<typeof createModelRouter>, role: 'main' | 'light' = 'main') => generateText({ model: router.model(role), prompt: 'hi' });

const FED = { PICKLE_AUTH_ISSUER: 'https://auth.test/', AI_IDENTITY_CLIENT_ID: 'cid', AI_IDENTITY_CLIENT_SECRET: 'sec', AI_FEDERATION_RULE_ID: 'fdrl_1', AI_ORGANIZATION_ID: 'org-1' };

describe('loadLlmConfig', () => {
  it('설정 키만으로 인증 방식·모델이 정해진다', () => {
    expect(loadLlmConfig({ ANTHROPIC_API_KEY: 'k' }).auth).toEqual({ kind: 'api_key', apiKey: 'k' });
    expect(loadLlmConfig({ ...FED, AI_SERVICE_ACCOUNT_ID: 'svac_1', AI_WORKSPACE_ID: 'wrkspc_1' }).auth).toEqual({
      kind: 'federation',
      federation: { identityTokenUrl: 'https://auth.test/token', clientId: 'cid', clientSecret: 'sec', scope: 'inference', ruleId: 'fdrl_1', organizationId: 'org-1', serviceAccountId: 'svac_1', workspaceId: 'wrkspc_1' },
    });
    // 페더레이션 칸이 있으면 API 키보다 우선한다
    expect(loadLlmConfig({ ...FED, ANTHROPIC_API_KEY: 'k' }).auth.kind).toBe('federation');
    // 일부만 있으면 자격 없음(빠진 칸 이름을 알린다)
    const partial = loadLlmConfig({ AI_IDENTITY_CLIENT_ID: 'cid' }).auth;
    expect(partial.kind).toBe('none');
    expect(partial.kind === 'none' && partial.reason).toContain('AI_FEDERATION_RULE_ID');
    // 로그인용 발급자(늘 차 있다)만 있고 AI_ 칸이 없으면 API 키 경로다
    expect(loadLlmConfig({ PICKLE_AUTH_ISSUER: 'https://auth.test/', ANTHROPIC_API_KEY: 'k' }).auth).toEqual({ kind: 'api_key', apiKey: 'k' });
    expect(loadLlmConfig({ PICKLE_AUTH_ISSUER: 'https://auth.test/' }).auth.kind).toBe('none');
    // AI_ 칸이 다 찼는데 발급자가 없으면 그 이유를 알린다
    const noIssuer = loadLlmConfig({ ...FED, PICKLE_AUTH_ISSUER: '' }).auth;
    expect(noIssuer.kind === 'none' && noIssuer.reason).toContain('PICKLE_AUTH_ISSUER');
    expect(loadLlmConfig({}).auth.kind).toBe('none');
    expect(loadLlmConfig({ ANTHROPIC_AUTH: 'workload_identity' }).auth.kind).toBe('none');
    expect(loadLlmConfig({ ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'http://127.0.0.1:8099/v1' }).baseUrl).toBe('http://127.0.0.1:8099/v1');
    expect(loadLlmConfig({}).baseUrl).toBeUndefined();
    expect(loadLlmConfig({}).models).toEqual({ main: 'claude-sonnet-5-5', light: 'claude-haiku-5-5' });
    expect(loadLlmConfig({ MODEL_MAIN: 'a', MODEL_LIGHT: 'b' }).models).toEqual({ main: 'a', light: 'b' });
  });
});

describe('createModelRouter', () => {
  it('api_key 는 x-api-key 로 보내고 역할마다 다른 모델을 고른다', async () => {
    const seen: Seen[] = [];
    const router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: 'sk-test', MODEL_MAIN: 'main-model', MODEL_LIGHT: 'light-model' }), { fetch: fakeFetch(seen) });
    await ask(router, 'main');
    await ask(router, 'light');
    expect(seen.map((s) => s.body.model)).toEqual(['main-model', 'light-model']);
    expect(seen[0]!.headers['x-api-key']).toBe('sk-test');
    expect(seen[0]!.headers.authorization).toBeUndefined();
  });

  it('자격이 없으면 모델을 쓰는 순간 LlmNotConfiguredError', () => {
    const router = createModelRouter(loadLlmConfig({}));
    expect(() => router.model('main')).toThrow(LlmNotConfiguredError);
  });
});
