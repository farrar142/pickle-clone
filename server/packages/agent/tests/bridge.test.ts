import { generateText } from 'ai';
import { describe, expect, it } from 'vitest';
import { createModelRouter, LlmNotConfiguredError, loadLlmConfig, loadModelProviders, pickRouter } from '../src/index.js';
import { sseText } from './sse.js';

const BRIDGE = { MODEL_BRIDGE_URL: 'http://claude-bridge:8093/', MODEL_BRIDGE_TOKEN: 'bridge-token', MODEL_BRIDGE_USER_IDS: ' u1 , u2 ' };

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
  it('목록의 사용자만 다리로, 다리 토큰을 달고 간다', async () => {
    const { seen, ask } = setup();
    await ask('u2');
    await ask('u3');
    await ask('');
    expect(seen).toEqual([
      { url: 'http://claude-bridge:8093/v1/messages', key: 'bridge-token' },
      { url: 'https://api.anthropic.com/v1/messages', key: 'sk-test' },
      { url: 'https://api.anthropic.com/v1/messages', key: 'sk-test' },
    ]);
  });

  it('셋 중 하나라도 비거나 목록이 비면 꺼지고, `*` 는 모두가 아니다', async () => {
    for (const off of [{ MODEL_BRIDGE_URL: '' }, { MODEL_BRIDGE_TOKEN: '' }, { MODEL_BRIDGE_USER_IDS: ' , ' }, { MODEL_BRIDGE_USER_IDS: '*' }]) {
      expect(loadModelProviders({ ...BRIDGE, ...off }).providers).toEqual([]);
    }
    const { seen, ask } = setup({ ...BRIDGE, MODEL_BRIDGE_USER_IDS: '*,u1' });
    await ask('u3');
    expect(seen[0]!.url).toContain('api.anthropic.com');
  });

  it('다리를 쓰던 작업이라도 목록에서 빠진 사용자는 보내지 않는다', async () => {
    const { seen, ask } = setup();
    await expect(ask('u3', 'bridge')).rejects.toThrow(LlmNotConfiguredError);
    expect(seen).toEqual([]);
  });

  it('다리가 실패해도 다른 곳으로 새지 않고, 직접 자격이 없어도 다리는 쓴다', async () => {
    const limited = () => new Response('{"type":"error","error":{"type":"rate_limit_error","message":"x"}}', { status: 429, headers: { 'content-type': 'application/json' } });
    const { seen, ask } = setup(BRIDGE, limited, {});
    await expect(ask('u1')).rejects.toThrow();
    expect(new Set(seen.map((s) => s.url))).toEqual(new Set(['http://claude-bridge:8093/v1/messages']));
  });
});
