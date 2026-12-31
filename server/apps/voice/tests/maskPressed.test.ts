import { describe, expect, it } from 'vitest';
import { maskPressed } from '../src/maskPressed.js';

describe('누른 값 가리기', () => {
  it.each([
    ['1234#', '입력하신 1234 번', '입력하신 [가림] 번'],
    ['1234#', '1-2-3-4# 맞습니까', '[가림] 맞습니까'],
    ['4812', '사팔일이 라고 누르셨습니다', '[가림] 라고 누르셨습니다'],
    ['*9', '이일 영업일, *9 입니다', '이일 영업일, [가림] 입니다'],
  ])('%s: %s', (value, heard, kept) => {
    expect(maskPressed(heard, [value])).toBe(kept);
  });
});
