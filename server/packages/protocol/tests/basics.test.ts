import { describe, expect, it } from 'vitest';
import { BUILT_SCREEN_TARGETS, parseFeedbackEmail, SCREEN_TARGETS } from '../src/index.js';

describe('명세 16 뼈대', () => {
  it('의견 받는 주소는 메일 주소 모양만 받는다', () => {
    expect(parseFeedbackEmail(' feedback@example.com ')).toBe('feedback@example.com');
    for (const raw of [undefined, '', 'feedback', 'a@b', 'a b@example.com', 'a@example.com,b@example.com', 'mailto:a@example.com', 'a@example.com?subject=x']) {
      expect(parseFeedbackEmail(raw), String(raw)).toBeNull();
    }
  });

  it('만든 화면은 명세의 화면 이름 안에 있다', () => {
    expect(SCREEN_TARGETS).toHaveLength(15);
    for (const target of BUILT_SCREEN_TARGETS) expect(SCREEN_TARGETS).toContain(target);
    expect(BUILT_SCREEN_TARGETS).toEqual(expect.arrayContaining(['display', 'account', 'pickle']));
  });
});
