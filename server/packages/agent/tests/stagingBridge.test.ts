import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateText } from 'ai';
import { afterAll, describe, expect, it } from 'vitest';
import { startToolServer } from '../../../apps/claude-bridge/src/mcp.js';
import { createBridge } from '../../../apps/claude-bridge/src/server.js';
import { createModelRouter, LlmNotConfiguredError, loadLlmConfig, loadModelProviders, pickRouter, readerProviders, withUsageCharge } from '../src/index.js';
import { sseText } from './sse.js';

const TOKEN = 'bridge-token-for-tests';
const dir = mkdtempSync(join(tmpdir(), 'staging-bridge-test-'));
const toolServer = await startToolServer();
const bridge = createBridge({
  token: TOKEN,
  toolServer,
  claude: { bin: fileURLToPath(new URL('../../../apps/claude-bridge/tests/fakeClaude.mjs', import.meta.url)), cwd: dir, home: dir, oauthToken: 'fake-oauth', path: process.env.PATH },
  log: () => {},
});
await new Promise<void>((r) => bridge.listen(0, '127.0.0.1', r));
const bridgeUrl = `http://127.0.0.1:${(bridge.address() as AddressInfo).port}`;
afterAll(async () => {
  bridge.close();
  bridge.closeAllConnections();
  await toolServer.close();
  rmSync(dir, { recursive: true, force: true });
});

const ENV = { MODEL_BRIDGE_URL: bridgeUrl, MODEL_BRIDGE_TOKEN: TOKEN };

function setup(env: Record<string, string> = ENV, cap = 100) {
  const chosen = new Map<string, 'haiku' | 'sonnet'>([['review', 'haiku']]);
  let calls = 0;
  const sent: string[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    sent.push(new URL(url).host);
    if (url.startsWith(bridgeUrl)) return globalThis.fetch(input, init);
    return sseText('가짜');
  }) as typeof globalThis.fetch;
  const providers = loadModelProviders(env, { fetch, staging: { choice: (u) => chosen.get(u), countCall: async () => ++calls <= cap } }).providers;
  const router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: 'fake', ANTHROPIC_BASE_URL: 'http://dev-llm:8092/v1' }), { fetch, log: () => {}, providers });
  const ask = async (userId: string, role: 'main' | 'light' = 'main', provider?: string) =>
    (await generateText({ model: pickRouter(router, userId, provider).router.model(role), prompt: 'hi', maxRetries: 0 })).text;
  return { chosen, sent, ask, router };
}

const askedModel = () => {
  const { args } = JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')) as { args: string[] };
  return args[args.indexOf('--model') + 1];
};

describe('스테이징의 진짜 모델 다리', () => {
  it('켠 계정만 고른 모델로 다리를 거쳐 `claude` 에 닿고, 나머지는 가짜 모델이다', async () => {
    const { chosen, ask, router } = setup();
    expect(await ask('review')).toBe('안녕');
    expect(askedModel()).toBe('claude-haiku-5-5');
    chosen.set('review', 'sonnet');
    expect(await ask('review', 'light')).toBe('안녕');
    expect(askedModel()).toBe('claude-sonnet-5-5');
    // 정해 둔 계정 목록은 스테이징에서 쓰지 않는다.
    for (const other of ['check', 'listed']) expect(await ask(other)).toBe('가짜');
    expect(readerProviders(router, 'review', ['bridge', 'local', 'anthropic'])).toEqual(['bridge']);
    expect(readerProviders(router, 'check', ['bridge', 'local', 'anthropic'])).toEqual(['anthropic']);
  });

  it('다리 설정이 없거나, 껐거나, 하루 한도를 넘으면 실패한다(가짜 모델로 넘어가지 않는다)', async () => {
    const off = setup({});
    await expect(off.ask('review')).rejects.toThrow(LlmNotConfiguredError);
    expect(off.sent).toEqual([]);

    const { chosen, ask, sent } = setup(ENV, 1);
    await ask('review');
    await expect(ask('review')).rejects.toThrow('하루 부름 한도');
    chosen.delete('review');
    await expect(ask('review', 'main', 'bridge')).rejects.toThrow(LlmNotConfiguredError);
    expect(sent).toEqual([new URL(bridgeUrl).host]);
  });

  it('`claude -p` 다리를 거친 호출도 같은 에너지 단위로 깎인다', async () => {
    const { ask } = setup();
    const got: number[] = [];
    await withUsageCharge(async (n) => void got.push(n), () => ask('review'));
    // 가짜 `claude`: 입력 11, 출력 7, haiku 가중치 1.
    expect(got).toEqual([(11 + 5 * 7) * 1]);
  });
});
