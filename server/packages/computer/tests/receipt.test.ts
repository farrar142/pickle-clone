import { describe, expect, it } from 'vitest';
import { receiptLabel, receiptOf, receiptsInLabels } from '../src/receipt.js';

describe('완료 화면의 번호', () => {
  it('끝났다는 화면의 번호 하나를 읽는다', () => {
    expect(receiptOf('주문 완료\n주문 번호 P-1A2B3C4D')).toBe('주문 번호 P-1A2B3C4D');
    expect(receiptOf('예약이 접수되었습니다. 예약번호: 20261222-07')).toBe('예약 번호 20261222-07');
  });
  it('끝난 화면이 아니거나 번호가 여럿이면 읽지 않는다', () => {
    expect(receiptOf('주문 번호를 입력하세요 ABCD1234')).toBeNull();
    expect(receiptOf('배송 완료\n주문 번호 P-1111\n주문 번호 P-2222')).toBeNull();
    expect(receiptOf('주문 완료')).toBeNull();
  });
  it('단계 줄에서 다시 읽는다', () => {
    expect(receiptsInLabels(['화면에서 눌렀어요', receiptLabel('주문 번호 P-1111'), receiptLabel('주문 번호 P-1111')])).toEqual(['주문 번호 P-1111']);
  });
});
