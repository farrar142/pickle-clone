import { describe, expect, it } from 'vitest';
import { receiptsIn } from '../src/receipt.js';

describe('receiptsIn', () => {
  it('완료 화면의 번호를 읽는다(줄이 갈려도)', () => {
    expect(receiptsIn('주문이 끝났어요\n주문 번호 P-1A2B3C4D')).toEqual(['주문 번호 P-1A2B3C4D']);
    expect(receiptsIn('예약번호\n20261222-07\n예약번호: 20261222-07')).toEqual(['예약 번호 20261222-07']);
  });
  it('번호가 없는 말은 읽지 않는다', () => {
    expect(receiptsIn('주문 번호를 확인해 주세요. 접수 번호 없음 ORDER')).toEqual([]);
  });
});
