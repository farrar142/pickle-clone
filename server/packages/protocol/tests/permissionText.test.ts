import { describe, expect, it } from 'vitest';
import { answerBubbleText, answerView, localize, openCardView, paysFor } from '../src/index.js';

const order = { title: '「가람마트」 주문', options: [{ id: 'o1', label: '주문하기' }, { id: 'o2', label: '주문하지 않기', declines: true }] };
const button = (optionId: string, card = order) => answerView({ ...card, optionId, answerText: card.options.find((o) => o.id === optionId)!.label, answeredBy: 'button', declined: card.options.find((o) => o.id === optionId)!.declines });
const chat = (answerText: string, o: { optionId?: string; superseded?: boolean; declined?: boolean; system?: boolean } = {}, card = order) =>
  answerView({ ...card, optionId: o.optionId ?? null, answerText, answeredBy: 'chat', ...o });

describe('답한 허락 카드의 글', () => {
  it('누른 답은 지난 일 문장이고 완료가 아니다', () => {
    expect(button('o1')).toEqual({ resultText: '주문하기로 답했어요', result: 'answered', resultNote: null, myAnswer: '내 답: 주문하기' });
    expect(button('o2')).toEqual({ resultText: '주문하지 않았어요', result: 'no', resultNote: null, myAnswer: '내 답: 주문하지 않기' });
  });

  it('「…기」가 아닌 버튼은 누른 말 그대로, 거절이면 첫 줄에서 안 했다고 읽힌다', () => {
    const card = { title: '쿠키 세트 주문', options: [{ id: 'o1', label: '네, 주문해 주세요' }, { id: 'o2', label: '아니요, 그만둘게요', declines: true }] };
    expect(button('o1', card)).toMatchObject({ resultText: '내 답: 네, 주문해 주세요', resultNote: null });
    expect(button('o2', card)).toMatchObject({ resultText: '주문하지 않았어요', resultNote: '내 답: 아니요, 그만둘게요' });
  });

  it('글로 답하거나 먼저 닫힌 주문 카드는 첫 줄에서 주문 여부가 읽힌다', () => {
    expect(chat('하나만 주문해 주세요', { superseded: true })).toMatchObject({ resultText: '이대로는 주문하지 않았어요', result: 'no', resultNote: '내 답: 하나만 주문해 주세요' });
    expect(chat('그만둬', { declined: true })).toMatchObject({ resultText: '주문하지 않았어요', resultNote: '내 답: 그만둬' });
    expect(chat('응 주문해', { optionId: 'o1' })).toMatchObject({ resultText: '주문하기로 답했어요', resultNote: '내 답: 응 주문해' });
    expect(chat('시간이 지나 그만뒀어요', { declined: true, system: true })).toEqual({ resultText: '주문하지 않았어요', result: 'no', resultNote: '시간이 지나 그만뒀어요', myAnswer: null });
  });

  it('결제가 아니거나 되돌리는 카드에는 「하지 않았어요」를 지어내지 않는다', () => {
    const cancel = { title: '예약 취소', options: [{ id: 'o1', label: '취소하기' }, { id: 'o2', label: '그냥 두기', declines: true }] };
    expect(button('o2', cancel)).toMatchObject({ resultText: '내 답: 그냥 두기', resultNote: null });
    expect(chat('내일 것만', { superseded: true }, cancel)).toMatchObject({ resultText: '내 답: 내일 것만', resultNote: null });
  });
});

describe('열린 허락 카드의 상태', () => {
  it('금액 줄 하나를 뒤로 보내 표시한다', () => {
    const rows = [{ label: '합계', value: '12,400원' }, { label: '상품', value: '우유 2개' }, { label: '배송비', value: '3,000원' }];
    expect(openCardView({ ...order, rows }).rows).toEqual([rows[1], rows[2], { ...rows[0], kind: 'amount' }]);
    expect(openCardView({ ...order, rows: [rows[1]!] }).rows).toEqual([rows[1]]);
  });

  it('선택지마다 내 답을, 주문하는 쪽에는 확인 못 했을 때의 글을 싣는다', () => {
    expect(openCardView({ ...order, rows: [] }).options).toEqual([
      { id: 'o1', label: '주문하기', myAnswer: '내 답: 주문하기', unconfirmedText: '주문됐는지 아직 몰라요. 다시 주문하지 말고 가게의 주문 내역을 확인해 주세요.' },
      { id: 'o2', label: '주문하지 않기', myAnswer: '내 답: 주문하지 않기' },
    ]);
  });
});

describe('영어·일본어로 적은 카드', () => {
  it('내는 일의 낱말은 언어와 무관하게 알아본다', () => {
    expect(['Place order', 'Book a table', 'Pay $12', '注文する', '予約を確定'].map((t) => paysFor([t]))).toEqual([true, true, true, true, true]);
    expect(['Open the page', 'Check out the new menu', 'Send a message'].map((t) => paysFor([t]))).toEqual([false, false, false]);
  });

  it.each([
    '장바구니에 담기', '주문할 상품 장바구니 담기', '장바구니에 넣기', '장바구니에 추가', '예약 상품 담기', '장바구니에 담아 두기', '장바구니에 담아 줘',
    'Add to cart', 'Add to cart to order later', 'Add the pre-order item to your shopping cart', 'Put it in the basket to buy later',
    'カートに入れる', '予約商品をカートに追加', '注文する商品をカートに入れる', 'カートに入れておく',
  ])('장바구니에 담기만 하는 「%s」는 내는 일이 아니다', (title) => expect(paysFor([title])).toBe(false));

  it.each([
    '장바구니 상품 주문', '장바구니에 담긴 상품 결제', '장바구니에 담은 것 구매', '장바구니에 담아 주문하기', '장바구니에 담고 결제', '장바구니 담기 후 주문',
    'Check out your cart', 'Checkout cart', 'Order the items in your cart', 'Buy what you added to your cart', 'Add to cart and check out', 'Add to cart, then pay',
    'カートの商品を注文', 'カートに入れた商品を購入', 'カートに追加した商品を注文する', 'カートに入れて注文',
  ])('장바구니의 것을 사는 「%s」는 내는 일이다', (title) => expect(paysFor([title])).toBe(true));

  it('확인 못 했을 때의 글을 싣고, 그 글은 보는 언어로 옮겨진다', () => {
    const card = { title: 'Order from Garam Mart', rows: [], options: [{ id: 'o1', label: 'Place order' }, { id: 'o2', label: 'Don’t order', declines: true }] };
    const [yes, no] = openCardView(card).options;
    expect(yes!.unconfirmedText).toBe('주문됐는지 아직 몰라요. 다시 주문하지 말고 가게의 주문 내역을 확인해 주세요.');
    expect(no!.unconfirmedText).toBeUndefined();
    expect(localize('en', yes!.unconfirmedText!)).not.toMatch(/[가-힣]/);
    expect(localize('ja', yes!.unconfirmedText!)).not.toMatch(/[가-힣]/);
    expect(openCardView({ ...card, title: 'Cancel order', options: [{ id: 'o1', label: 'Cancel it' }] }).options[0]!.unconfirmedText).toBeUndefined();
  });
});

describe('답한 내 말풍선의 글', () => {
  it('요청의 물건 줄을 붙이고, 줄이 없으면 새로 내는 카드의 제목을 붙인다', () => {
    const rows = [{ label: '가게', value: '가람마트' }, { label: '상품', value: '머그컵 2개' }];
    expect(answerBubbleText({ ...order, rows }, '주문하지 않기')).toBe('주문하지 않기 · 머그컵 2개');
    expect(answerBubbleText({ ...order, rows: [] }, '주문하기')).toBe('주문하기 · 「가람마트」 주문');
    expect(answerBubbleText({ ...order, rows: [{ label: '상품', value: '컵'.repeat(40) }] }, '주문하기')).toBe(`주문하기 · ${'컵'.repeat(30)}…`);
  });

  it('주문도 물건 줄도 없는 카드는 버튼 글 그대로다', () => {
    expect(answerBubbleText({ title: '계속할까요?', rows: [], options: [{ id: 'o1', label: '계속하기' }] }, '계속하기')).toBe('계속하기');
  });
});
