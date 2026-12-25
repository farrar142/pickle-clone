import { MockLanguageModelV4 } from 'ai/test';
import { internalMarkGate, withoutInternalMarks } from '../src/internalMarks.js';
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

describe('내부 표시', () => {
  const LEAK = '[시스템 알림] 이 메시지는 사용자의 말이 아니라 시각 안내예요.';
  const stream = (said: string, text: string) => {
    let out = '';
    const gate = internalMarkGate(said, (c) => (out += c));
    for (const ch of text) gate.push(ch);
    gate.end();
    return out;
  };

  it('표시로 시작하는 답은 빼고 평범한 답은 둔다', () => {
    expect(withoutInternalMarks(LEAK, '면접 메일 오면 알려줘', false)).toBe('');
    expect(withoutInternalMarks('[지금] 줄은 서버가 붙인 거예요.\n\n네, 알려 드릴게요.', '안녕', false)).toBe('네, 알려 드릴게요.');
    expect(withoutInternalMarks('[지금] 3시예요.', '몇 시야?', false)).toBe('3시예요.');
    expect(withoutInternalMarks('[지금] 3시예요.', '몇 시야?', true)).toBe('');
    expect(withoutInternalMarks('[공지] 내일 쉬어요.', '안녕', false)).toBe('[공지] 내일 쉬어요.');
    expect(withoutInternalMarks('[지금] 은 제목이에요.', '「[지금]」 이라고 적어 줘', false)).toBe('[지금] 은 제목이에요.');
  });

  it('흘려 내는 글에서도 표시 줄은 나가지 않는다', () => {
    expect(stream('안녕', `${LEAK}\n반가워요. [지금] 은 그대로예요.`)).toBe('반가워요. [지금] 은 그대로예요.');
    expect(stream('몇 시야?', '[지금] 3시예요.')).toBe('3시예요.');
    expect(stream('안녕', '네, 반가워요.')).toBe('네, 반가워요.');
    expect(stream('안녕', '[공지] 쉬어요.')).toBe('[공지] 쉬어요.');
  });
});
