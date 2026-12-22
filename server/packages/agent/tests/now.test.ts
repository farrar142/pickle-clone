import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, NOW_GUIDE, nowLine, runAgentStep, type ModelRouter } from '../src/index.js';

describe('지금 시각', () => {
  it('한국 시간의 날짜·요일·시각이다(UTC 로는 전날이어도)', () => {
    expect(nowLine(new Date('2026-12-21T15:05:00Z'))).toBe('[지금] 2026년 12월 22일 (화) 00:05 (한국 시간)');
  });

  it('호출의 맨 끝에만 붙고 넘긴 이력은 그대로다. 시스템 프롬프트에는 시각이 없다', async () => {
    const seen: Array<Array<{ role: string; content: unknown }>> = [];
    const model = new MockLanguageModelV4({
      doGenerate: async (o) => {
        seen.push(o.prompt as never);
        return { content: [{ type: 'text', text: '네' }], finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } }, warnings: [] } as never;
      },
    });
    const router: ModelRouter = { model: () => model };
    const system = buildSystemPrompt({ userName: 'a', pickleName: 'b' });
    const messages = [{ role: 'user' as const, content: '오늘 며칠이야?' }];
    await runAgentStep({ router, system, messages, tools: {}, now: new Date('2026-12-22T01:00:00Z') });
    expect(seen[0]!.map((m) => m.role)).toEqual(['system', 'user', 'user']);
    expect(JSON.stringify(seen[0]!.at(-1))).toContain('2026년 12월 22일 (화) 10:00');
    expect(messages).toHaveLength(1);
    expect(system).toContain(NOW_GUIDE);
    expect(system).not.toContain('2026년 12월');
  });
});
