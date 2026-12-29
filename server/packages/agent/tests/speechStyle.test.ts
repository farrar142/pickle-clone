import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../src/index.js';

const base = { userName: '지은', pickleName: '콩이', autonomy: 'ask_always' as const };

describe('말투(명세 16 §9)', () => {
  it('기본은 존댓말이고 반말이면 답·결과 글·통화의 말투가 바뀐다', () => {
    expect(buildSystemPrompt(base)).toContain('간결한 존댓말입니다');
    expect(buildSystemPrompt(base)).not.toContain('반말');
    for (const extra of [{}, { call: true }, { computer: true }]) {
      const prompt = buildSystemPrompt({ ...base, ...extra, speechStyle: 'casual' });
      expect(prompt).toContain('간결한 반말입니다');
      expect(prompt).not.toContain('간결한 존댓말입니다');
    }
  });
});
