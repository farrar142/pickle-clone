import { describe, expect, it } from 'vitest';
import type { Press } from '@pickle/computer';
import { looksLikePayment, pressKind, seenPress } from '@pickle/core/purchase/payGate.js';
import { moneyIn, pageAmounts, payable } from '@pickle/core/purchase/money.js';
import { nameKey, nameKind, paysLast } from '@pickle/core/purchase/payName.js';
import { allowsPaying } from '@pickle/core/purchase/payRule.js';
import { covered, sameSite } from '@pickle/core/purchase/purchase.js';
import { paysFor } from '@pickle/protocol';

const press = (over: Partial<Press> = {}): Press => ({ names: [], pick: false, url: 'https://shop.example/', cardField: false, headings: [], text: '', ...over });
const kind = (...names: string[]) => pressKind(press({ names })).kind;

describe('누름의 이름', () => {
  it.each([
    '결제하기', '12,000원 결제하기', '주문하기', '바로 구매', '예약하기', '신청하기', '송금하기', '이체', '충전하기', '후원하기', '구독하기', '정기구독 시작', '멤버십 가입하기', '납부하기', '보증금 내기', '입금하기',
    'Pay $900', 'Place order', 'Buy now', 'Transfer', 'Send $20', 'Top up', 'Add funds', 'Buy with Pay', 'Book now, cancel anytime', 'Reserve · cancel anytime', 'Subscribe, cancel anytime', 'Order now · change anytime', 'Confirm order (free cancel)',
    '注文を確定する（キャンセル無料）', '予約を確定する（変更可）', '送金する', '振込する', 'チャージする', '寄付する', '定期購読',
  ])('「%s」 는 결제 누름이고, 그 말을 쓴 카드는 결제 승인이다', (name) => {
    expect(kind(name)).toBe('name');
    expect(paysFor([name])).toBe(true);
  });

  it.each(['예약 확인', '예약 가능 시간', '예약 날짜 선택', '구매 후기 128', '주문 상태', '주문 검색', '상품 문의 신청', '주문 내역', '예약 취소', '장바구니 담기', '결제 수단 변경', 'Order summary', 'Sort order', 'Book club', 'Cancel order', '注文履歴'])('「%s」 는 막지 않는다', (name) => {
    expect(kind(name)).toBe('free');
  });

  it('무엇을 누르는지 모르는 것', () => {
    for (const names of [[], ['확인'], ['결제 확인'], ['Upgrade now'], ['Join now'], ['12,000원'], ['주문하기 '.repeat(20)]]) expect(kind(...names), names.join()).toBe('unknown');
    expect(kind('다음', '결제하기')).toBe('name');
    expect(pressKind(press({ pick: true, names: ['결제하기'] })).kind).toBe('free');
  });

  it('다음 결제 화면이 있을 수 있는 이름은 마지막이 아니다', () => {
    for (const name of ['주문하기', '구매하기', '예약하기', '신청하기', 'Checkout']) expect(paysLast(name), name).toBe(false);
    for (const name of ['결제하기', '12,000원 주문하기', 'Place order', '송금하기', '注文を確定する', '예약 확정']) expect(paysLast(name), name).toBe(true);
    expect(nameKey('12,000원 결제하기')).toBe(nameKey('결제하기'));
    expect(nameKind('결제하러 가기')).toBe('other');
  });
});

describe('결제 화면', () => {
  it.each<[string, Partial<Press>]>([
    ['카드 번호 칸', { cardField: true }],
    ['제목', { headings: ['결제'] }],
    ['주소', { url: 'https://shop.example/checkout?a=1' }],
    ['결제 금액', { text: '총 결제 금액 12,000원' }],
  ])('%s', (_, page) => expect(looksLikePayment(press(page))).toBe(true));

  it('완료·내역·안내 화면과 상품 목록은 아니다', () => {
    for (const page of [{ headings: ['결제 완료'] }, { headings: ['결제 안내'] }, { url: 'https://shop.example/paypal-guide' }, { text: '머그컵 9,000원' }]) expect(looksLikePayment(press(page))).toBe(false);
  });

  it('내 PC 는 본 이름이 결제 말일 때만 이름으로 본다', () => {
    const seen = ['- heading "결제" [ref=e9]\n- button "결제하기" [ref=e1]\n- button "닫기" [ref=e2]'];
    expect(seenPress('browser_click', { ref: 'e1' }, seen, '').names).toEqual(['결제하기']);
    expect(pressKind(seenPress('browser_click', { ref: 'e2' }, seen, '')).kind).toBe('unknown');
    expect(looksLikePayment(seenPress('browser_click', { ref: 'e2' }, seen, ''))).toBe(true);
  });
});

describe('금액', () => {
  const approval = (...lines: string[]) => ({ id: 'a', title: '결제', lines });

  it('결제·합계 줄의 금액, 통화까지 본다', () => {
    expect(payable(['정가 15,000원', '금액 12,000원'])).toEqual(moneyIn('12,000원'));
    expect(payable(['상품 10,000원', '배송비 3,000원', '합계 13,000원'])).toEqual(moneyIn('13,000원'));
    expect(pageAmounts('합계 안내\n총 결제 금액: 12,000원')).toEqual(moneyIn('12,000원'));
    expect(covered(approval('금액 12,000원'), ['금액 12,000원'])).toBe(true);
    expect(covered(approval('금액 $12'), ['금액 12원'])).toBe(false);
  });

  it('아래 도메인은 같은 사이트다', () => {
    expect(sameSite('shop.example', 'pay.shop.example')).toBe(true);
    expect(sameSite('shop.example', 'other.example')).toBe(false);
  });
});

describe('사용자의 말로 저장한 예외', () => {
  it.each(['쿠키 가게 주문은 그냥 해 줘', '커피는 묻지 말고 시켜', '묻지 말고 결제해', '확인 없이 주문해도 돼', 'Just order from the bakery without asking', 'コーヒーは確認せず注文して'])('허락: %s', (rule) => {
    expect(allowsPaying(rule)).toBe(true);
  });

  it.each([
    '결제는 알아서 하지 말고 나한테 말해', '주문 전에 반드시 확인해, 알아서 하지 마', '주문은 그냥 하지 마', '예약은 그냥 하면 안 돼', '알아서 골라 주되 결제 전에는 꼭 확인해', '결제할 때 그냥 넘어가지 말고 확인해', '구매는 알아서 판단하지 말고 물어', '그냥 장바구니에 담아만 줘, 결제는 내가 해',
    '이메일은 그냥 보내 줘', '주문은 꼭 물어보고 해', '1만 원 넘는 결제는 하지 마', '묻지 않고 결제하지 마', '허락 없이 주문하지 마', 'never buy anything without asking', "don't order without confirming", '確認せずに注文しないで',
  ])('허락 아님: %s', (rule) => {
    expect(allowsPaying(rule)).toBe(false);
  });

  it('말한 가게와 금액 안에서만 인정한다', () => {
    const at = (text: string, won: string) => ({ text, amounts: moneyIn(won) });
    expect(allowsPaying('쿠키 가게 주문은 그냥 해 줘', at('쿠키 가게 장바구니', ''))).toBe(true);
    expect(allowsPaying('쿠키 가게 주문은 그냥 해 줘', at('가전 매장', ''))).toBe(false);
    expect(allowsPaying('3만원 이하 결제는 묻지 말고 해', at('가게', '12,000원'))).toBe(true);
    expect(allowsPaying('3만원 이하 결제는 묻지 말고 해', at('가게', '40,000원'))).toBe(false);
    expect(allowsPaying('3만원 이하 결제는 묻지 말고 해', at('가게', ''))).toBe(false);
  });
});
