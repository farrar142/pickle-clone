import { describe, expect, it } from 'vitest';
import { mergeLook, parseLookInput, saysLook } from '../src/lookTools.js';

describe('모습 바꾸기 도구', () => {
  it('목록 밖 값·바꿀 값 없음·낱말 없는 말은 거절한다', () => {
    expect(parseLookInput({ color: 'black', quote: '까만색' }).ok).toBe(false);
    expect(parseLookInput({ quote: '모습 바꿔' }).ok).toBe(false);
    expect(saysLook('귀엽게 해 줘')).toBe(false);
    expect(saysLook('I am bored')).toBe(false);
    expect(['파란색으로', 'make it red', '丸にして', '얼음 재질로', '울 느낌으로', '남색으로', 'make it glow'].every(saysLook)).toBe(true);
    expect(saysLook('어제 울었어')).toBe(false);
  });

  it('말하지 않은 값은 지금 값, 없으면 초록·민무늬', () => {
    expect(mergeLook(null, { color: 'blue', quote: 'q' })).toEqual({ kind: 'plain', color: 'blue' });
    expect(mergeLook({ kind: 'shape', shape: 'star', color: 'red', material: 'knit' }, { color: 'blue', quote: 'q' })).toEqual({ kind: 'shape', shape: 'star', color: 'blue', material: 'knit' });
    expect(mergeLook({ kind: 'plain', color: 'pink' }, { shape: 'ㅎ', quote: 'q' })).toEqual({ kind: 'shape', shape: 'ㅎ', color: 'pink', material: 'matte' });
    expect(mergeLook({ kind: 'plain', color: 'pink' }, { kind: 'default', quote: 'q' })).toBeNull();
  });
});
