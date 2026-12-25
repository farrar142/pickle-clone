import { generateText, type ModelMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, computerToolSet, createModelRouter, loadLlmConfig, runAgentStep, STATIC_PROMPT_END, streamAgentStep, withModelPurpose } from '../src/index.js';
import { sseEvents, sseResponse, sseText } from './sse.js';

interface Block {
  type: string;
  text?: string;
  cache_control?: unknown;
}
interface Body {
  system: Block[];
  messages: Array<{ role: string; content: Block[] }>;
  tools?: Array<{ name: string; cache_control?: unknown }>;
}

const EPHEMERAL = { type: 'ephemeral' };

function setup(...replies: Array<() => Response>) {
  const bodies: Body[] = [];
  const lines: Array<Record<string, unknown>> = [];
  const fetch = (async (_: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Body);
    return (replies[bodies.length - 1] ?? replies.at(-1) ?? (() => sseText('네')))();
  }) as typeof globalThis.fetch;
  const router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: 'k' }), { fetch, log: (l) => lines.push(JSON.parse(l)) });
  return { router, bodies, lines };
}

/** message_start 의 입력 쪽 usage 를 바꾼 응답 조각. */
function events(usage: Record<string, number>): Array<Record<string, unknown>> {
  const [start, ...rest] = sseEvents([{ type: 'text', text: '네' }]);
  return [{ ...start!, message: { ...(start!.message as object), usage } }, ...rest];
}

const marks = (body: Body) => JSON.stringify(body).split('"cache_control"').length - 1;

describe('토큰 사용량 기록', () => {
  it('공급자가 준 값을 적고, 쓰임을 남긴다', async () => {
    const w = setup(() => sseResponse(events({ input_tokens: 3, output_tokens: 1, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 })));
    await withModelPurpose('chat', () => generateText({ model: w.router.model('main'), prompt: '비밀 주문' }));
    expect(w.lines).toHaveLength(1);
    expect(w.lines[0]).toMatchObject({ event: 'model_call', purpose: 'chat', model: 'claude-sonnet-5-5', inputTokens: 123, outputTokens: 1, cacheReadTokens: 100, cacheWriteTokens: 20 });
    expect(JSON.stringify(w.lines)).not.toContain('비밀 주문');
  });

  it('주지 않은 값은 0 이 아니라 null 이다', async () => {
    const w = setup(() => sseText('네'));
    await generateText({ model: w.router.model('main'), prompt: 'hi' });
    expect(w.lines[0]).toMatchObject({ purpose: null, inputTokens: 1, outputTokens: 1, cacheReadTokens: null, cacheWriteTokens: null });
  });

  it('흘려받다 실패한 호출과 다시 한 시도의 입력도 센다', async () => {
    const overloaded = () =>
      sseResponse([events({ input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 7 })[0]!, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]);
    const w = setup(overloaded, () => sseText('네'));
    await withModelPurpose('call', () => streamAgentStep({ router: w.router, system: 's', messages: [{ role: 'user', content: 'hi' }], tools: {} }, () => {}));
    expect(w.lines).toHaveLength(1);
    expect(w.lines[0]).toMatchObject({ purpose: 'call', outcome: 'ok', attempts: 2, inputTokens: 13, outputTokens: 1, cacheReadTokens: 7, cacheWriteTokens: null });
    expect((w.lines[0]!.tries as Array<{ usage: object }>)[0]!.usage).toEqual({ inputTokens: 12, outputTokens: null, cacheReadTokens: 7, cacheWriteTokens: null });

    const failed = setup(overloaded);
    await expect(generateText({ model: failed.router.model('main'), prompt: 'hi', maxRetries: 0 })).rejects.toBeDefined();
    expect(failed.lines[0]).toMatchObject({ outcome: 'error', attempts: 3, inputTokens: 36, outputTokens: null });
  });
});

describe('프롬프트 캐시', () => {
  const system = buildSystemPrompt({ userName: '가', pickleName: '나', computer: true, autonomy: 'ask_always', rules: [{ no: 1, text: '예외' }] });
  const history: ModelMessage[] = [{ role: 'user', content: '찾아 줘' }];

  it('도구·바뀌지 않는 안내문·안내문 끝·「[지금]」 앞 메시지에 표시하고 글은 그대로다', async () => {
    const w = setup(() => sseText('네'));
    await runAgentStep({ router: w.router, system, messages: history, tools: computerToolSet(), now: new Date(0) });
    const body = w.bodies[0]!;
    expect(body.system.map((b) => b.cache_control)).toEqual([EPHEMERAL, EPHEMERAL]);
    expect(body.system.map((b) => b.text).join('')).toBe(system);
    expect(body.system[0]!.text!.endsWith(`${STATIC_PROMPT_END}\n`)).toBe(true);
    expect(body.tools!.map((t) => t.cache_control)).toEqual([...body.tools!.slice(1).map(() => undefined), EPHEMERAL]);
    // 이어지는 user 메시지는 하나로 합쳐 나간다: 표시는 「[지금]」 앞 블록에만 있다.
    expect(body.messages.flatMap((m) => m.content).map((b) => [b.text!.slice(0, 4), b.cache_control])).toEqual([
      ['찾아 줘', EPHEMERAL],
      ['[지금]', undefined],
    ]);
    expect(marks(body)).toBe(4);
  });

  it('도구를 부른 뒤에는 마지막 도구 결과에 표시한다', async () => {
    const w = setup(() => sseText('네'));
    const messages: ModelMessage[] = [
      ...history,
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 't1', toolName: 'browser_read', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 't1', toolName: 'browser_read', output: { type: 'text', value: '페이지' } }] },
    ];
    await runAgentStep({ router: w.router, system, messages, tools: computerToolSet(), now: new Date(0), nowAfterSaid: true });
    const blocks = w.bodies[0]!.messages.flatMap((m) => m.content);
    expect(blocks.filter((b) => b.cache_control).map((b) => b.type)).toEqual(['tool_result']);
    expect(marks(w.bodies[0]!)).toBe(4);
  });

  it('도구가 없는 한 번짜리 호출은 안내문에만 표시한다', async () => {
    const w = setup(() => sseText('네'));
    await generateText({ model: w.router.model('light'), system: '제목을 짓는다', prompt: 'hi' });
    expect(w.bodies[0]!.system).toEqual([{ type: 'text', text: '제목을 짓는다', cache_control: EPHEMERAL }]);
    expect(marks(w.bodies[0]!)).toBe(1);
  });
});
