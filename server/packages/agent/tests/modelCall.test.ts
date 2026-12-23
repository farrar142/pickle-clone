import { generateText } from 'ai';
import { describe, expect, it } from 'vitest';
import { computerToolSet, createModelRouter, loadLlmConfig, ModelTimeoutError, runAgentStep, streamAgentStep, type ModelCallLimits } from '../src/index.js';
import { sseEvents, sseResponse, sseText, type Block } from './sse.js';

const LIMITS: ModelCallLimits = { firstChunkMs: 30, idleMs: 30, attempts: 3 };
const click: Block = { type: 'tool_use', id: 'toolu_1', name: 'browser_click', input: { ref: 'e1' } };

type Reply = (signal: AbortSignal | null | undefined) => Response | Promise<Response>;

/** 응답 머리도 오지 않는 연결. 끊길 때까지 기다린다. */
const silent: Reply = (signal) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
/** 도구 호출까지 다 보내고 끝 표시 전에 조용해진다. */
const stallsAfterTool: Reply = (signal) => sseResponse(sseEvents([click], 'tool_use').slice(0, -2), { hang: true, signal, requestId: 'req_stall' });
const closesEarly: Reply = () => sseResponse(sseEvents([click], 'tool_use').slice(0, -2));
const answers: Reply = (signal) => sseResponse(sseEvents([click], 'tool_use'), { signal, requestId: 'req_ok' });

function setup(replies: Reply[]) {
  let sent = 0;
  const lines: Array<Record<string, unknown>> = [];
  const fetch = (async (_: RequestInfo | URL, init?: RequestInit) => replies[Math.min(sent++, replies.length - 1)]!(init?.signal)) as typeof globalThis.fetch;
  const router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: 'k' }), { fetch, limits: { main: LIMITS }, log: (l) => lines.push(JSON.parse(l)) });
  return { router, lines, sent: () => sent };
}
const step = (router: ReturnType<typeof setup>['router'], abortSignal?: AbortSignal) => runAgentStep({ router, system: 's', messages: [{ role: 'user', content: '비밀 주문' }], tools: computerToolSet(), ...(abortSignal ? { abortSignal } : {}) });

describe('흘려받는 호출', () => {
  const stream = (router: ReturnType<typeof setup>['router'], onText: (d: string) => void = () => {}) => streamAgentStep({ router, system: 's', messages: [{ role: 'user', content: '비밀 주문' }], tools: computerToolSet() }, onText);

  it('내용이 오기 전의 조용함은 다시 하고, 글은 조각으로 넘긴다', async () => {
    const w = setup([silent, () => sseText('안녕')]);
    const got: string[] = [];
    expect((await stream(w.router, (d) => got.push(d))).text).toBe('안녕');
    expect(got.join('')).toBe('안녕');
    expect(w.sent()).toBe(2);
    expect(w.lines).toHaveLength(1);
    expect(w.lines[0]).toMatchObject({ outcome: 'ok', attempts: 2 });
  });

  it('내용이 나간 뒤의 조용함은 다시 하지 않고 ModelTimeoutError 다', async () => {
    const w = setup([stallsAfterTool, answers]);
    await expect(stream(w.router)).rejects.toBeInstanceOf(ModelTimeoutError);
    expect(w.sent()).toBe(1);
    expect(w.lines).toHaveLength(1);
    expect(w.lines[0]).toMatchObject({ outcome: 'timeout', attempts: 1 });
  });
});

describe('모델 호출의 한도·재시도·기록', () => {
  it.each([
    ['아무 조각도 없으면', silent, 'first_chunk_timeout'],
    ['도구 호출 뒤에 조용해지면', stallsAfterTool, 'idle_timeout'],
    ['끝 표시 없이 닫히면', closesEarly, 'interrupted'],
  ])('%s 끊고 다시 하며, 도구 호출은 다 받은 응답의 것 하나만 나온다', async (_, first, failure) => {
    const w = setup([first, answers]);
    const r = await step(w.router);
    expect(r.calls).toEqual([{ id: 'toolu_1', name: 'browser_click', input: { ref: 'e1' } }]);
    expect(w.sent()).toBe(2);
    expect(w.lines).toHaveLength(1);
    expect(w.lines[0]).toMatchObject({ event: 'model_call', role: 'main', outcome: 'ok', attempts: 2, requestId: 'req_ok', tries: [{ failure }, { requestId: 'req_ok' }] });
    expect(w.lines[0]!.firstChunkMs).toBeTypeOf('number');
    expect(w.lines[0]!.elapsedMs).toBeTypeOf('number');
    expect(JSON.stringify(w.lines)).not.toContain('비밀 주문');
  });

  it('다 해도 안 되면 ModelTimeoutError 이고 시도 횟수가 남는다', async () => {
    const w = setup([silent]);
    await expect(step(w.router)).rejects.toBeInstanceOf(ModelTimeoutError);
    expect(w.sent()).toBe(3);
    expect(w.lines[0]).toMatchObject({ outcome: 'timeout', attempts: 3, requestId: null, firstChunkMs: null });
  });

  it('부른 쪽의 시간 한도가 먼저 오면 다시 하지 않는다', async () => {
    const w = setup([silent]);
    await expect(step(w.router, AbortSignal.timeout(5))).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(w.sent()).toBe(1);
    expect(w.lines[0]).toMatchObject({ outcome: 'aborted', attempts: 1 });
  });

  it('스트림 도중의 과부하 오류는 다시 한다', async () => {
    const overloaded: Reply = () => sseResponse([sseEvents([])[0]!, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]);
    const w = setup([overloaded, () => sseText('안녕')]);
    expect((await step(w.router)).text).toBe('안녕');
    expect(w.sent()).toBe(2);
  });

  it('생각 블록의 서명까지 모아 다음 호출에 돌려보낼 수 있다', async () => {
    const w = setup([() => sseResponse(sseEvents([{ type: 'thinking', thinking: '음', signature: 'sig_1' }, { type: 'text', text: '네' }]))]);
    const r = await generateText({ model: w.router.model('main'), prompt: 'hi' });
    expect(r.text).toBe('네');
    expect(r.finishReason).toBe('stop');
    expect(r.response.messages[0]!.content).toMatchObject([{ type: 'reasoning', text: '음', providerOptions: { anthropic: { signature: 'sig_1' } } }, { type: 'text', text: '네' }]);
  });
});
