import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ModelMessage } from 'ai';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { computerToolSet, createModelRouter, describeFailure, isUnavailable, loadLlmConfig, loadModelProviders, pickRouter, runAgentStep, suggestTaskTitle, toolResultMessage } from '../src/index.js';

const KEY = 'test-gemini-key';
interface Seen {
  path: string;
  key: string | undefined;
  body: { contents: unknown[]; tools: Array<{ functionDeclarations: Array<{ name: string }> }>; generationConfig: Record<string, unknown> & { thinkingConfig?: unknown } };
}
const seen: Seen[] = [];
let replies: Array<{ status: number; body: unknown }> = [];
let server: Server;
let origin: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ path: req.url!, key: req.headers['x-goog-api-key'] as string | undefined, body: JSON.parse(raw) });
      const r = replies.shift()!;
      res.writeHead(r.status, { 'content-type': r.status === 200 ? 'text/event-stream' : 'application/json' });
      res.end(r.status === 200 ? `data: ${JSON.stringify(r.body)}\n\n` : JSON.stringify(r.body));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());
beforeEach(() => {
  seen.length = 0;
  replies = [];
});

const toFake = ((input: RequestInfo | URL, init?: RequestInit) => fetch(String(input).replace(/^https:\/\/[^/]+/, origin), init)) as typeof globalThis.fetch;
const logs: string[] = [];
const router = () => {
  const { providers } = loadModelProviders({ GEMINI_API_KEY: KEY }, { fetch: toFake });
  return pickRouter(createModelRouter(loadLlmConfig({}), { providers, log: (l) => logs.push(l) }), 'u1').router;
};
const ok = (parts: unknown[]) => ({ status: 200, body: { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } } });
const quota = (quotaId: string, retryDelay: string) => ({
  status: 429,
  body: {
    error: {
      code: 429,
      status: 'RESOURCE_EXHAUSTED',
      message: `quota ${KEY}`,
      details: [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay },
      ],
    },
  },
});
const step = (messages: ModelMessage[]) => runAgentStep({ router: router(), system: 's', messages, tools: computerToolSet() });

describe('Gemini 어댑터', () => {
  it('키가 비면 꺼지고, 있으면 모든 계정을 맡는다. 기동 줄에는 켜짐·꺼짐만 남는다', () => {
    expect(loadModelProviders({ GEMINI_USER_IDS: 'u1' }).line).toBe('모델 공급자: bridge=꺼짐 gemini=꺼짐 local=꺼짐');
    const { providers, line } = loadModelProviders({ GEMINI_API_KEY: KEY, GEMINI_USER_IDS: 'u1' });
    expect(line).toBe('모델 공급자: bridge=꺼짐 gemini=켜짐 local=꺼짐');
    expect(['u1', 'u2'].map((u) => providers[0]!.serves(u))).toEqual([true, true]);
  });

  it('동시 도구 호출, 저장 뒤에도 이어지는 thought signature, 스크린샷 결과', async () => {
    replies = [ok([{ functionCall: { name: 'browser_screenshot', args: {} }, thoughtSignature: 'sig-1' }, { functionCall: { name: 'browser_read', args: {} } }]), ok([{ text: '흰 화면이에요' }])];
    const messages: ModelMessage[] = [{ role: 'user', content: '봐 줘' }];
    const first = await step(messages);
    expect(first.calls.map((c) => c.name)).toEqual(['browser_screenshot', 'browser_read']);
    const saved = JSON.parse(JSON.stringify([...messages, ...first.responseMessages])) as ModelMessage[];
    const results = first.calls.map((call, n) => ({ call, ok: true, text: '결과', ...(n === 0 ? { image: { data: new Uint8Array([1, 2, 3]), mime: 'image/png' } } : {}) }));
    expect((await step([...saved, toolResultMessage(results)])).text).toBe('흰 화면이에요');

    expect(seen[0]!.path).toContain('/models/gemini-3.5-flash-lite:streamGenerateContent');
    expect(seen[0]!.key).toBe(KEY);
    expect(seen[0]!.body.tools[0]!.functionDeclarations.map((f) => f.name)).toContain('file_write');
    expect(seen[0]!.body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low' });
    const sent = JSON.stringify(seen[1]!.body.contents);
    expect(sent).toContain('sig-1');
    expect(sent).toContain('AQID');
    expect(sent).not.toContain('skip_thought_signature_validator');
    expect(logs.join('')).not.toContain(KEY);
  });

  it('다른 공급자가 만든 이력도 이어지고 Anthropic 전용 것은 가지 않는다', async () => {
    replies = [ok([{ text: '네' }]), ok([{ text: '🌤️ 날씨' }])];
    await step([
      { role: 'user', content: '열어 줘', providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } },
      { role: 'assistant', content: [{ type: 'reasoning', text: '남의 생각', providerOptions: { anthropic: { signature: 'a' } } }, { type: 'tool-call', toolCallId: 'toolu_1', toolName: 'browser_read', input: {} }] },
      toolResultMessage([{ call: { id: 'toolu_1', name: 'browser_read', input: {} }, ok: true, text: '본문' }]),
    ]);
    const sent = JSON.stringify(seen[0]!.body);
    expect(sent).toContain('skip_thought_signature_validator');
    expect(sent).not.toMatch(/남의 생각|cacheControl|ephemeral|anthropic/);

    await suggestTaskTitle(router(), '이번 말: 날씨');
    expect(seen[1]!.path).toContain('/models/gemini-3.1-flash-lite:');
    expect(seen[1]!.body.generationConfig).toMatchObject({ maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'minimal' } });
  });

  it('분당 한도는 응답이 알려 준 간격으로 다시 하고, 하루 한도는 다시 하지 않는다', async () => {
    replies = [quota('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '0.001s'), ok([{ text: '됐어요' }])];
    expect((await step([{ role: 'user', content: 'x' }])).text).toBe('됐어요');
    expect(seen).toHaveLength(2);

    seen.length = 0;
    replies = [quota('GenerateRequestsPerDayPerProjectPerModel-FreeTier', '0.001s')];
    const error = await step([{ role: 'user', content: 'x' }]).catch((e: unknown) => e);
    expect(seen).toHaveLength(1);
    expect(describeFailure(error).status).toBe(429);
    expect(isUnavailable(error)).toBe(false);
    expect(JSON.stringify(describeFailure(error))).not.toContain(KEY);
  });
});
