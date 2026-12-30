import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../src/prompt.js';

const prompt = (o: { settingTools?: boolean; accountDeletion?: boolean }) => buildSystemPrompt({ userName: '가', pickleName: '나', autonomy: 'ask_always', ...o } as Parameters<typeof buildSystemPrompt>[0]);

describe('앱 설정의 값(명세 16 §10)', () => {
  it('대화 차례에는 말풍선 색과 사진 크기 값이 있고, 정해 둔 시간만 끄는 것은 없다고 한다', () => {
    const text = prompt({ settingTools: true });
    expect(text).toContain('기본·검정·크림·연보라·청록·분홍');
    expect(text).toContain('숨기기·작게·보통·크게·매우 크게');
    expect(text).toContain('시간을 정해 끄는 것은 없');
  });

  it('계정 삭제를 켠 서버의 대화 차례에만 탈퇴 뒤 남는 것이 있다(§7)', () => {
    expect(prompt({ settingTools: true, accountDeletion: true })).toContain('탈퇴해도 남는 것');
    for (const kept of ['보관함 사용 기록(365일)', '모델 제공자', '남의 대화에 적힌']) expect(prompt({ settingTools: true, accountDeletion: true })).toContain(kept);
    expect(prompt({ settingTools: true })).not.toContain('탈퇴');
  });

  it('작업에는 넣지 않는다', () => {
    expect(prompt({})).not.toContain('연보라');
  });
});
