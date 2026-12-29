import { describe, expect, it } from 'vitest';
import { EXTERNAL_RECORD, modelTextOf } from '@pickle/core/chat/turn.js';

describe('메일·일정을 옮긴 말풍선', () => {
  it('모델에는 원문 대신 기록 한 줄만 싣는다', () => {
    expect(modelTextOf({ text: '보낸이가 이렇게 썼어요', external: true })).toBe(EXTERNAL_RECORD);
    expect(modelTextOf({ text: '안녕하세요' })).toBe('안녕하세요');
  });
});
