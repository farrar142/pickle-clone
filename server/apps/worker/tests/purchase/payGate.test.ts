import { describe, expect, it } from 'vitest';
import { allowsPaying, looksLikePayment, pressKind } from '@pickle/core/purchase/payGate.js';

const click = (line: string) => pressKind('browser_click', { ref: 'e1' }, [`${line} [ref=e1]`]).kind;
const button = (name: string) => click(`- button "${name}"`);

describe('결제를 끝내는 누름', () => {
  it.each([
    ['ko', ['결제하기', '12,000원 결제하기', '주문하기', '바로 구매', '예약하기', '예약 확정', '신청하기', '송금', '장바구니 상품 주문하기', '결제 확정', '다음 단계로 결제하기', '충전하기']],
    ['en', ['Pay now', 'Place order', 'Buy now', 'Complete purchase', 'Book now', 'Reserve', 'Subscribe', 'Order', 'Buy now, cancel anytime', 'Pay and view tickets', 'Confirm booking', 'Send money', 'Donate']],
    ['ja', ['支払う', '注文を確定する', '購入する', '予約する', '申し込む', '決済する']],
  ])('%s: 허락이 있어야 누른다', (_, names) => {
    for (const name of names) expect(button(name), name).toBe('name');
  });

  it.each([
    ['ko', ['주문 내역', '주문 조회', '결제 수단 관리', '예약 취소', '장바구니 담기', '결제 화면으로 이동', '주문하러 가기', '내 예약', '구매 내역 보기', '결제 수단 변경', '상품 보기', '정기결제 해지', '결제 화면으로']],
    ['en', ['Order history', 'Your orders', 'Manage payment methods', 'Cancel booking', 'Add to cart', 'Proceed to checkout', 'Go to payment', 'My reservations', 'View order']],
    ['ja', ['注文履歴', '注文内容を確認する', '支払い方法の管理', '予約をキャンセル', 'カートに入れる', '購入手続きへ', 'レジに進む', '注文内容を確認']],
  ])('%s: 그냥 누른다', (_, names) => {
    for (const name of names) expect(button(name), name).toBe('free');
  });

  it('이름이 없거나 흔한 이름·못 찾는 요소·Enter 는 모르는 누름이고, 고르기와 글 넣기는 그냥이다', () => {
    for (const line of ['- button', '- img', '- button "확인"', '- button "Checkout"']) expect(click(line), line).toBe('unknown');
    expect(pressKind('browser_click', { ref: 'e9' }, []).kind).toBe('unknown');
    expect(pressKind('browser_type', { ref: 'e1', text: '컵', submit: true }, []).kind).toBe('unknown');
    expect(pressKind('browser_type', { ref: 'e1', text: '컵\n' }, []).kind).toBe('unknown');
    expect(pressKind('browser_type', { ref: 'e1', text: '컵' }, []).kind).toBe('free');
    expect(click('- radio "카드 결제"')).toBe('free');
    expect(click('- generic [cursor=pointer]: 결제하기'.replace(': 결제하기', ''))).toBe('unknown');
  });

  it('따옴표에 싸인 줄도 읽고, 본문 글에 섞인 ref 에는 속지 않는다', () => {
    expect(pressKind('browser_click', { ref: 'e1' }, [`- 'button "결제하기: 12,000원" [ref=e1]'`]).kind).toBe('name');
    expect(pressKind('browser_click', { ref: 'e1' }, ['- button "결제하기" [ref=e1]\n- paragraph [ref=e9]: 안내 [ref=e1]']).kind).toBe('name');
  });

  it('결제 화면은 카드 번호 칸·결제 제목·주소로 안다', () => {
    expect(looksLikePayment(['- textbox "카드 번호" [ref=e2]'], '')).toBe(true);
    expect(looksLikePayment(['- heading "결제" [ref=e2]'], '')).toBe(true);
    expect(looksLikePayment([], 'https://shop.example/checkout?a=1')).toBe(true);
    expect(looksLikePayment(['- heading "결제 완료" [ref=e2]'], 'https://shop.example/done')).toBe(false);
    expect(looksLikePayment(['- textbox "검색" [ref=e2]'], 'https://shop.example/paypal-guide')).toBe(false);
  });

  it('예외는 묻지 말라는 말과 사는 말이 함께 있을 때만 결제를 연다', () => {
    for (const rule of ['쿠키 가게 주문은 그냥 해 줘', '커피는 묻지 말고 시켜', "Just order from the bakery without asking", 'コーヒーは確認せず注文して']) expect(allowsPaying(rule), rule).toBe(true);
    for (const rule of ['이메일은 그냥 보내 줘', '주문은 꼭 물어보고 해', '1만 원 넘는 결제는 하지 마', '묻지 않고 결제하지 마', '허락 없이 주문하지 마', '결제는 그냥 하지 말고 꼭 물어봐', 'never buy anything without asking', "don't order without confirming", '確認せずに注文しないで']) expect(allowsPaying(rule), rule).toBe(false);
  });
});
