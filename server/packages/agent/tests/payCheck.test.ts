import type { ModelMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { judgePay, PAY_VERDICT_UNKNOWN } from '../src/payJudge.js';
import { withNow } from '../src/now.js';
import { PROGRESS_NUDGE, progressNudge } from '../src/progress.js';

const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
const step = { press: 'step', relation: 'none', rule: 0 } as const;

describe('결제 판정의 쉬어 가기', () => {
  it('잇달아 세 번 실패하면 잠깐 부르지 않고 실패로 답한다', async () => {
    let calls = 0;
    let up = false;
    const model = new MockLanguageModelV4({
      modelId: 'pay-rest',
      doGenerate: async () => {
        calls += 1;
        if (!up) throw new Error('없음');
        return { content: [{ type: 'text', text: JSON.stringify(step) }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] } as never;
      },
    });
    let now = 0;
    const judge = () => judgePay({ model: () => model }, {} as never, new AbortController().signal, () => now);
    for (let i = 0; i < 3; i++) expect(await judge()).toEqual(PAY_VERDICT_UNKNOWN);
    up = true;
    const before = calls;
    expect(await judge()).toEqual(PAY_VERDICT_UNKNOWN);
    expect(calls).toBe(before);
    now = 30_001;
    expect(await judge()).toEqual(step);
  });
});

describe('진행 단계 안내', () => {
  it('「[지금]」 줄은 안내가 아니라 사용자 말 뒤에 둔다', () => {
    const said: ModelMessage[] = [{ role: 'user', content: '찾아줘' }, { role: 'assistant', content: 'x' }, { role: 'user', content: PROGRESS_NUDGE }];
    expect(withNow(said, new Date(0), true)[1]!.content).toMatch(/^\[지금\]/);
  });

  const turn = (...calls: Array<[string, string?]>): ModelMessage[] => [
    { role: 'assistant', content: 'x' },
    { role: 'tool', content: calls.map(([toolName, value = 'ok'], i) => ({ type: 'tool-result', toolCallId: `${i}`, toolName, output: { type: 'text', value } })) },
  ];
  const plan = turn(['report_progress', '3단계 중 0단계 끝']);
  const reads = (n: number) => Array.from({ length: n }, () => turn(['browser_read'])).flat();

  it.each<[string, ModelMessage[], boolean]>([
    ['단계를 나눈 뒤 도구 결과가 네 번', [...plan, ...reads(4)], true],
    ['세 번', [...plan, ...reads(3)], false],
    ['이미 한 번 붙인 구간', [...plan, ...reads(5)], false],
    ['done 을 알린 뒤에는 다시 센다', [...plan, ...reads(5), ...turn(['report_progress', '3단계 중 1단계 끝']), ...reads(4)], true],
    ['한 응답에 여럿', [...plan, ...reads(3), ...turn(['browser_read'], ['browser_read'])], true],
    ['단계를 나누지 않음', reads(4), false],
    ['모두 끝남', [...turn(['report_progress', '3단계 중 3단계 끝']), ...reads(4)], false],
    ['결과 뒤의 사용자 말', [...plan, ...reads(4), { role: 'user', content: '[재개]' }], true],
  ])('%s', (_, messages, due) => expect(progressNudge(messages)).toBe(due ? PROGRESS_NUDGE : null));
});
