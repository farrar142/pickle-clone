import { describe, expect, it } from 'vitest';
import { checkKeys, formatKeys } from '../src/keysCheck.js';

const respond = (status: number, body: unknown = {}) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
const states = async (env: Record<string, string>, fetcher: typeof fetch) => Object.fromEntries((await checkKeys(env, fetcher)).map((r) => [r.name, r.state]));

describe('keys-check', () => {
  it('아무것도 안 넣으면 모두 「안 넣음」', async () => {
    expect((await checkKeys({}, respond(200))).map((r) => r.state)).toEqual(['unset', 'unset', 'unset', 'unset']);
  });

  it('받아 주면 됨, 거절하면 안 됨', async () => {
    expect((await states({ ANTHROPIC_API_KEY: 'sk-ant-fake' }, respond(200)))['Anthropic API 키']).toBe('ok');
    expect((await states({ ANTHROPIC_API_KEY: 'sk-ant-fake' }, respond(401)))['Anthropic API 키']).toBe('fail');
    expect((await states({ GEMINI_API_KEY: 'fake' }, respond(400)))['Gemini API 키']).toBe('fail');
  });

  it('로컬 모델은 받아 둔 이름까지 본다', async () => {
    const env = { LOCAL_MODEL_URL: 'http://ollama:11434/', LOCAL_MODEL_MAIN: 'a:latest', LOCAL_MODEL_LIGHT: 'b' };
    const tags = (...names: string[]) => respond(200, { models: names.map((name) => ({ name })) });
    expect((await states(env, tags('a:latest', 'b:latest')))['로컬 모델(Ollama)']).toBe('ok');
    expect((await states(env, tags('a:latest')))['로컬 모델(Ollama)']).toBe('fail');
  });

  it('출력에 열쇠와 주소를 싣지 않는다', async () => {
    const broken = (async (input: RequestInfo | URL) => {
      throw new Error(`fetch ${String(input)} failed`);
    }) as typeof fetch;
    const env = { ANTHROPIC_API_KEY: 'sk-ant-secret', LOCAL_MODEL_URL: 'http://host/secret-path', MODEL_BRIDGE_URL: 'http://claude-bridge:8093', MODEL_BRIDGE_TOKEN: 'secret-token' };
    const out = formatKeys(await checkKeys(env, broken)).join('\n');
    expect(out).toContain('닿지 않는다');
    expect(out).not.toContain('secret');
  });
});
