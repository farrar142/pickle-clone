import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../src/prompt.js';

const prompt = (o: { settingTools?: boolean }) => buildSystemPrompt({ userName: '가', pickleName: '나', autonomy: 'ask_always', ...o } as Parameters<typeof buildSystemPrompt>[0]);

describe('앱 설정의 값(명세 16 §10)', () => {
  it('대화 차례에는 말풍선 색과 사진 크기 값이 있고, 정해 둔 시간만 끄는 것은 없다고 한다', () => {
    const text = prompt({ settingTools: true });
    expect(text).toContain('기본·검정·크림·연보라·청록·분홍');
    expect(text).toContain('숨기기·작게·보통·크게·매우 크게');
    expect(text).toContain('시간을 정해 끄는 것은 없');
  });

  it('작업에는 넣지 않는다', () => {
    expect(prompt({})).not.toContain('연보라');
  });
});
