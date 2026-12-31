import { generateText } from 'ai';
import { describe, expect, it } from 'vitest';
import { createModelRouter, loadLlmConfig, loadModelProviders, pickRouter } from '../src/index.js';
import { sseText } from './sse.js';

const BRIDGE = { MODEL_BRIDGE_URL: 'http://claude-bridge:8093/', MODEL_BRIDGE_TOKEN: 'bridge-token' };

function setup(env: Record<string, string> = BRIDGE, respond = () => sseText('안녕'), config: Record<string, string> = { ANTHROPIC_API_KEY: 'sk-test' }) {
  const seen: Array<{ url: string; key: string | null }> = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), key: new Headers(init?.headers).get('x-api-key') });
    return respond();
  }) as typeof globalThis.fetch;
  const router = createModelRouter(loadLlmConfig(config), { fetch, log: () => {}, providers: loadModelProviders(env, { fetch }).providers });
  const ask = async (userId: string, provider?: string) => generateText({ model: pickRouter(router, userId, provider).router.model('main'), prompt: 'hi', maxRetries: 0 });
  return { seen, ask };
}

describe('claude-bridge 공급자', () => {
  it('주소와 토큰이 있으면 모든 계정이 다리 토큰을 달고 다리로 간다. 옛 계정 목록은 보지 않는다', async () => {
    const { seen, ask } = setup({ ...BRIDGE, MODEL_BRIDGE_USER_IDS: 'u1', GEMINI_API_KEY: 'g', LOCAL_MODEL_URL: 'http://ollama:11434' });
    await ask('u1');
    await ask('u2');
    await ask('');
    expect(seen).toEqual(Array(3).fill({ url: 'http://claude-bridge:8093/v1/messages', key: 'bridge-token' }));
  });

  it('주소나 토큰이 비면 꺼진다', () => {
    for (const off of [{ MODEL_BRIDGE_URL: '' }, { MODEL_BRIDGE_TOKEN: '' }]) {
      expect(loadModelProviders({ ...BRIDGE, ...off }).providers).toEqual([]);
    }
  });

  it('다리가 실패해도 다른 곳으로 새지 않고, 직접 자격이 없어도 다리는 쓴다', async () => {
    const limited = () => new Response('{"type":"error","error":{"type":"rate_limit_error","message":"x"}}', { status: 429, headers: { 'content-type': 'application/json' } });
    const { seen, ask } = setup(BRIDGE, limited, {});
    await expect(ask('u1')).rejects.toThrow();
    await expect(ask('u2')).rejects.toThrow();
    expect(new Set(seen.map((s) => s.url))).toEqual(new Set(['http://claude-bridge:8093/v1/messages']));
  });
});
