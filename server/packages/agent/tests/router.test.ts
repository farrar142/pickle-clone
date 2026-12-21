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

describe('loadLlmConfig', () => {
  it('설정 키만으로 인증 방식·모델이 정해진다', () => {
    expect(loadLlmConfig({ ANTHROPIC_API_KEY: 'k' }).auth).toEqual({ kind: 'api_key', apiKey: 'k' });
    expect(loadLlmConfig({ ANTHROPIC_AUTH: 'workload_identity', ANTHROPIC_AUTH_TOKEN_FILE: '/run/t' }).auth).toEqual({ kind: 'workload_identity', tokenFile: '/run/t' });
    expect(loadLlmConfig({}).auth.kind).toBe('none');
    expect(loadLlmConfig({ ANTHROPIC_AUTH: 'workload_identity' }).auth.kind).toBe('none');
    expect(loadLlmConfig({}).models).toEqual({ main: 'claude-sonnet-5-5', light: 'claude-haiku-5-5' });
    expect(loadLlmConfig({ MODEL_MAIN: 'a', MODEL_LIGHT: 'b' }).models).toEqual({ main: 'a', light: 'b' });
    expect(() => loadLlmConfig({ ANTHROPIC_AUTH: 'oauth' })).toThrow(/api_key/);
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

  it('workload_identity 는 토큰 파일을 요청마다 읽어 Bearer 로 보낸다(키 헤더 없음)', async () => {
    const seen: Seen[] = [];
    let token = 'tok-1\n';
    const router = createModelRouter(loadLlmConfig({ ANTHROPIC_AUTH: 'workload_identity', ANTHROPIC_AUTH_TOKEN_FILE: '/run/token' }), {
      fetch: fakeFetch(seen),
      readToken: async (file) => (file === '/run/token' ? token : ''),
    });
    await ask(router);
    token = 'tok-2';
    await ask(router);
    expect(seen.map((s) => s.headers.authorization)).toEqual(['Bearer tok-1', 'Bearer tok-2']);
    expect(seen[0]!.headers['x-api-key']).toBeUndefined();
  });

  it('자격이 없으면 모델을 쓰는 순간 LlmNotConfiguredError', () => {
    const router = createModelRouter(loadLlmConfig({}));
    expect(() => router.model('main')).toThrow(LlmNotConfiguredError);
  });
});
