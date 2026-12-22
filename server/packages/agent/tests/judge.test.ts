import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { judgeAnswer } from '../src/judge.js';
import type { ModelRouter } from '../src/router.js';

const request = { requestId: 'r1', title: '쿠키 세트 주문', rows: [{ label: '수량', value: '1개' }], options: [{ id: 'o1', label: '주문하기' }, { id: 'o2', label: '그만두기' }] };
const usage = { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } };

const judged = (input: unknown) => {
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({ content: [{ type: 'tool-call', toolCallId: 'j', toolName: 'judge', input: JSON.stringify(input) }], finishReason: { unified: 'tool-calls', raw: 'x' }, usage, warnings: [] }) as never,
  });
  const router: ModelRouter = { model: () => model };
  return judgeAnswer(router, '말', [request]);
};
const NOT_ANSWER = { kind: 'other', requestId: null, optionId: null };

describe('판정 지시문', () => {
  it('도는 작업이 없어도 「전부 그만두라」와 여러 카드 가운데 고르는 법을 알려 준다(#285)', async () => {
    let system = '';
    const model = new MockLanguageModelV4({
      doGenerate: async (o) => {
        system = String((o.prompt as Array<{ content: unknown }>)[0]!.content);
        return { content: [{ type: 'tool-call', toolCallId: 'j', toolName: 'judge', input: JSON.stringify({ kind: 'cancel', requestId: 'all', optionId: null }) }], finishReason: { unified: 'tool-calls', raw: 'x' }, usage, warnings: [] } as never;
      },
    });
    expect(await judgeAnswer({ model: () => model }, '다 그만둬', [request])).toMatchObject({ all: true });
    expect(system).toContain('requestId="all"');
    expect(system).toContain('카드가 하나뿐일 때');
  });
});

describe('채팅 답 판정의 해석', () => {
  it('답은 선택지를 함께 돌려주고, 바꾸는 말은 선택지를 버린다', async () => {
    expect(await judged({ kind: 'answer', requestId: 'r1', optionId: 'o1' })).toEqual({ kind: 'answer', requestId: 'r1', optionId: 'o1' });
    expect(await judged({ kind: 'change', requestId: 'r1', optionId: 'o1' })).toEqual({ kind: 'change', requestId: 'r1', optionId: null });
  });

  it('하지 말라는 답만 declines 를 싣는다', async () => {
    expect(await judged({ kind: 'answer', requestId: 'r1', optionId: null, declines: true })).toEqual({ kind: 'answer', requestId: 'r1', optionId: null, declines: true });
    expect(await judged({ kind: 'change', requestId: 'r1', optionId: null, declines: true })).toEqual({ kind: 'change', requestId: 'r1', optionId: null });
  });

  it('종류가 없거나 other 이면 requestId 가 있어도 답이 아니다', async () => {
    expect(await judged({ kind: 'other', requestId: 'r1', optionId: 'o1' })).toEqual(NOT_ANSWER);
    expect(await judged({ requestId: 'r1', optionId: 'o1' })).toEqual(NOT_ANSWER);
    expect(await judged({ kind: 'answer', requestId: 'x', optionId: 'o1' })).toEqual(NOT_ANSWER);
  });
});
