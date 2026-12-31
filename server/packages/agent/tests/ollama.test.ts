import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { generateText, jsonSchema, Output, type ModelMessage } from 'ai';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { computerToolSet, createModelRouter, describeFailure, isUnavailable, loadLlmConfig, loadModelProviders, pickRouter, runAgentStep, streamAgentStep, toolResultMessage, type ModelRouter } from '../src/index.js';

interface Body {
  model: string;
  messages: Array<{ role: string; content: string; images?: string[]; tool_calls?: unknown[]; tool_name?: string }>;
  tools?: Array<{ function: { name: string } }>;
  format?: unknown;
  truncate: boolean;
  shift: boolean;
  options: { num_ctx: number };
}
const seen: Body[] = [];
/** 채팅 요청 하나에 답하는 법. 비면 「네」. */
let replies: Array<(res: ServerResponse) => void> = [];
let arrived: () => void = () => {};
let server: Server;
let origin: string;

const line = (res: ServerResponse, message: object, done = true) => res.write(`${JSON.stringify({ message: { role: 'assistant', content: '', ...message }, done, ...(done ? { done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 } : {}) })}\n`);
const say = (content: string) => (res: ServerResponse) => {
  line(res, { content }, false);
  line(res, {});
  res.end();
};

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res) => {
    if (req.url === '/api/version') return void res.end('{"version":"test"}');
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push(JSON.parse(raw) as Body);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      (replies.shift() ?? say('네'))(res);
      arrived();
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());
beforeEach(() => {
  seen.length = 0;
  replies = [];
  arrived = () => {};
});

const env = (more: NodeJS.ProcessEnv = {}) => ({ LOCAL_MODEL_URL: origin, ...more });
const routerFor = (e: NodeJS.ProcessEnv, deps: Parameters<typeof createModelRouter>[1] = {}, user = 'u1'): ModelRouter =>
  pickRouter(createModelRouter(loadLlmConfig({}), { providers: loadModelProviders(e).providers, log: () => {}, ...deps }), user).router;
const input = (router: ModelRouter, text: string, more: Partial<Parameters<typeof runAgentStep>[0]> = {}) => ({ router, system: 's', messages: [{ role: 'user' as const, content: text }], tools: computerToolSet(), ...more });
const ask = (router: ModelRouter, text: string, more: Partial<Parameters<typeof runAgentStep>[0]> = {}) => runAgentStep(input(router, text, more));
const WAYS = [
  ['통째로', ask],
  ['흘려받아', (router: ModelRouter, text: string, more: Partial<Parameters<typeof runAgentStep>[0]> = {}) => streamAgentStep(input(router, text, more), () => {})],
] as const;
/** 채팅 요청이 [n] 번 들어올 때까지. */
const requests = (n: number) =>
  new Promise<void>((done) => {
    arrived = () => void (seen.length >= n && done());
    arrived();
  });

describe('로컬 모델 어댑터', () => {
  it('주소가 비면 꺼지고, 있으면 유료 API 가 없는 서버의 모든 계정을 맡는다', () => {
    expect(loadModelProviders({}).line).toBe('모델 공급자: bridge=꺼짐 gemini=꺼짐 local=꺼짐');
    const served = (more: NodeJS.ProcessEnv) => {
      const { providers, line: started } = loadModelProviders(env(more));
      expect(started).toBe('모델 공급자: bridge=꺼짐 gemini=꺼짐 local=켜짐');
      return ['u1', 'u2'].map((u) => providers[0]!.serves(u));
    };
    expect(served({ LOCAL_MODEL_USER_IDS: 'u1' })).toEqual([true, true]);
    expect(served({ ANTHROPIC_API_KEY: 'sk-test' })).toEqual([false, false]);
    // 연습용 모델이 켜진 서버에서는 로컬이 앞선다.
    expect(served({ ANTHROPIC_API_KEY: 'sk-test', DEV_LLM_ALLOW: '1' })).toEqual([true, true]);
  });

  it('도구 호출·결과·화면 사진을 되돌리고, 자르지 않게 보낸다', async () => {
    replies = [
      (res) => {
        line(res, { tool_calls: [{ function: { name: 'browser_screenshot', arguments: {} } }] }, false);
        line(res, {});
        res.end();
      },
      say('흰 화면이에요'),
    ];
    const router = routerFor(env({ LOCAL_MODEL_MAIN: 'm1' }));
    const messages: ModelMessage[] = [{ role: 'user', content: '봐 줘' }];
    const first = await runAgentStep({ router, system: 's', messages, tools: computerToolSet() });
    expect(first.calls.map((c) => c.name)).toEqual(['browser_screenshot']);
    const results = first.calls.map((call) => ({ call, ok: true, text: '결과', image: { data: new Uint8Array([1, 2, 3]), mime: 'image/png' } }));
    const second = await runAgentStep({ router, system: 's', messages: [...messages, ...first.responseMessages, toolResultMessage(results)], tools: computerToolSet() });
    expect(second.text).toBe('흰 화면이에요');

    expect(seen[0]).toMatchObject({ model: 'm1', truncate: false, shift: false, options: { num_ctx: 32_768 } });
    expect(seen[0]!.tools!.map((t) => t.function.name)).toContain('file_write');
    const sent = seen[1]!.messages;
    expect(sent.slice(0, 2)).toEqual(seen[0]!.messages);
    expect(sent.slice(2).map((m) => m.role)).toEqual(['assistant', 'tool', 'user']);
    expect(sent[3]).toMatchObject({ content: '결과', tool_name: 'browser_screenshot' });
    expect(sent[4]!.images).toEqual([Buffer.from([1, 2, 3]).toString('base64')]);
  });

  it('「[지금]」 줄은 따로 된 사용자 말이 아니라 맡긴 말 앞에 붙는다: 작은 모델이 그 줄에 답하지 않는다', async () => {
    const router = routerFor(env());
    const now = new Date('2026-12-30T03:00:00Z');
    const call = { type: 'tool-call' as const, toolCallId: 'a', toolName: 'browser_read', input: {} };
    const result = { type: 'tool-result' as const, toolCallId: 'a', toolName: 'browser_read', output: { type: 'text' as const, value: '결과' } };
    const messages: ModelMessage[] = [{ role: 'user', content: 'Find lamp prices' }, { role: 'assistant', content: [call] }, { role: 'tool', content: [result] }];
    for (const nowAfterSaid of [true, false]) await runAgentStep({ router, system: 's', messages, tools: computerToolSet(), now, nowAfterSaid, said: 'en' });
    for (const sent of seen.map((b) => b.messages)) {
      expect(sent.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
      expect(sent[1]!.content).toMatch(/^\[지금\] [^\n]*Reply in English[^\n]*\nFind lamp prices$/);
    }
  });

  it('구조화 출력은 스키마를 format 으로 보낸다', async () => {
    replies = [say('{"name":"가"}')];
    const schema = { type: 'object' as const, properties: { name: { type: 'string' as const } }, required: ['name'] };
    const r = await generateText({ model: routerFor(env()).model('light'), prompt: 'p', output: Output.object({ schema: jsonSchema<{ name: string }>(schema) }) });
    expect(r.output).toEqual({ name: '가' });
    expect(seen[0]).toMatchObject({ model: 'qwen3.5:9b-32k', format: schema });
  });

  it.each(WAYS)('상한을 넘는 호출은 줄을 서고, 급한 호출이 먼저 나가며, 취소하면 줄에서 빠진다(%s)', async (_, ask) => {
    let release: () => void = () => {};
    replies = [(res) => void (release = () => say('첫째')(res))];
    // 줄에서 기다리는 시간이 무응답 한도에 들면 뒤 호출이 끊긴다.
    const router = routerFor(env(), { limits: { main: { firstChunkMs: 2_000, idleMs: 2_000, attempts: 1 } } });
    const first = ask(router, '첫째');
    await requests(1);
    const task = ask(router, '작업');
    const cancel = new AbortController();
    const dropped = ask(router, '취소', { abortSignal: cancel.signal });
    const chat = ask(router, '대화', { urgent: true });
    cancel.abort(new Error('그만'));
    await expect(dropped).rejects.toThrow('그만');
    release();
    await Promise.all([first, task, chat]);
    expect(seen.map((b) => b.messages[1]!.content)).toEqual(['첫째', '대화', '작업']);
  });

  it('주소의 토큰 경로 뒤에 이어 붙이고, 닿지 않으면(꺼짐·502·404) 빨리 실패하며 오류에 주소가 없다', async () => {
    const paths: string[] = [];
    let status = 200;
    const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      paths.push(url.pathname);
      if (status === 0) throw new TypeError(`fetch failed ${url.href}`);
      if (status !== 200) return new Response(url.href, { status });
      return fetch(`${origin}${url.pathname.replace('/secret-token', '')}`, init);
    }) as typeof globalThis.fetch;
    const { providers } = loadModelProviders(env({ LOCAL_MODEL_URL: 'http://local.example.test:1/secret-token/' }), { fetch: fake });
    const router = pickRouter(createModelRouter(loadLlmConfig({}), { providers, log: () => {} }), 'u1').router;
    await ask(router, '안녕');
    expect(paths).toEqual(['/secret-token/api/version', '/secret-token/api/chat']);
    for (status of [0, 502, 404]) {
      paths.length = 0;
      const e = await ask(router, '안녕').catch((x: unknown) => x);
      expect(paths).toHaveLength(1);
      expect(isUnavailable(e)).toBe(false);
      expect(describeFailure(e).errorMessage).toContain('닿지 않는다');
      expect(`${inspect(e, { depth: 5 })}${JSON.stringify(describeFailure(e))}`).not.toMatch(/secret-token|example\.test/);
    }
  });

  it.each(WAYS)('Gemini 하루 한도 429 만 넘기고, 풀릴 때까지 로컬로 보낸다(%s)', async (_, ask) => {
    const quota = (quotaId: string) =>
      new Response(JSON.stringify({ error: { code: 429, details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '0s' }] } }), { status: 429 });
    const ok = () => new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'gemini' }] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    let google: Array<() => Response> = [() => quota('GenerateRequestsPerMinute'), ok, () => quota('GenerateRequestsPerDayPerProject'), ok];
    let calls = 0;
    const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith(origin)) return fetch(input, init);
      calls += 1;
      return google.shift()!();
    }) as typeof globalThis.fetch;
    /** 태평양 시간 2026-12-23 23:00. */
    let time = Date.parse('2026-12-24T07:00:00Z');
    const e = { ...env(), GEMINI_API_KEY: 'k' };
    const router = pickRouter(createModelRouter(loadLlmConfig({}), { providers: loadModelProviders(e, { fetch: fake }).providers, log: () => {}, now: () => time }), 'u2').router;
    replies = [say('local'), say('local')];
    expect((await ask(router, '분당')).text).toBe('gemini');
    expect((await ask(router, '하루')).text).toBe('local');
    time += 59 * 60_000;
    expect((await ask(router, '아직')).text).toBe('local');
    expect(calls).toBe(3);
    time += 2 * 60_000;
    expect((await ask(router, '풀림')).text).toBe('gemini');
    google = [() => new Response('{}', { status: 400 })];
    await expect(ask(router, '다른 실패')).rejects.toThrow();
    expect(seen).toHaveLength(2);
  });
});
