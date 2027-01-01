import { walletOptionLabel } from '@pickle/protocol';
import { describe, expect, it } from 'vitest';
import type { OpenPermission } from '../src/cards.js';
import { canApprove, onlyPayTalk, pickOption, picksOnly, pointsAtOption } from '../src/gate.js';

const card = (title: string, rows: [string, string][], labels = ['주문하기'], requestId = 'r1'): OpenPermission => ({
  requestId,
  title,
  rows: rows.map(([label, value]) => ({ label, value })),
  options: [...labels.map((label, i) => ({ id: `o${i}`, label })), { id: 'no', label: '주문하지 않기', declines: true }],
});

const PAY = card('머그컵을 주문할까요?', [
  ['가게', '쿠키 가게'],
  ['상품', '머그컵'],
  ['수량', '1개'],
  ['합계', '12,000원'],
  ['받는 주소', '서울 호두로 3 우리집'],
  ['결제 카드', '바나나카드'],
  ['참고', '사과 쿠폰 적용'],
]);
const CALL = card(
  '쿠키 가게에 전화할까요?',
  [
    ['상대', '쿠키 가게'],
    ['용건', '케이크 예약'],
    ['확정해도 되는 조건', '내일 3시 · 2명'],
    ['알려 줄 것', '알레르기는 땅콩'],
  ],
  ['전화하기'],
);
const PC = card('「서재」에서 파일을 정리할까요?', [['PC', '서재'], ['프로그램', '탐색기'], ['할 일', '사진 폴더 정리']], ['서재']);
const PEER = card('점심 약속을 잡을까요?', [['시각', '금요일 12시'], ['장소', '호두 식당'], ['메모', '자두 선물']], ['약속 잡기']);

const table = (name: string, c: OpenPermission, yes: string[], no: string[]) =>
  describe(name, () => {
    it.each(yes)('승인: %s', (text) => expect(canApprove(text, c, [c], false)).toBe(true));
    it.each(no)('승인 아님: %s', (text) => expect(canApprove(text, c, [c], false)).toBe(false));
  });

table(
  '결제 카드',
  PAY,
  [
    '응',
    '주문해 줘',
    '머그컵 주문해 줘',
    '주문하기',
    '머그컵 1개 주문해 줘',
    '머그컵 하나 주문해 줘',
    '머그컵 한 개만 주문해',
    '12,000원 결제해',
    '쿠키 가게에서 주문해',
    '우리집으로 보내줘',
    '바나나카드로 결제해',
  ],
  [
    '쿠키 1개 주문해 줘',
    '쿠키 주문해 줘',
    '가게 쿠키 주문해',
    '다른 가게에서 주문해',
    '머그컵 3개 주문해 줘',
    '머그컵 세 개 주문해',
    '머그컵 두 잔 주문해',
    '머그컵 둘 주문해',
    '13,000원 결제해',
    '호두 주문해',
    '바나나 주문해',
    '사과 주문해',
  ],
);
table('통화 카드', CALL, ['응', '전화하기', '케이크 예약 부탁해', '내일 3시 진행해', '2명 진행해', '쿠키 가게에 해 줘', '쿠키 가게 예약 부탁해'], ['쿠키 주문해 줘', '쿠키 예약해 줘', '3명 예약해', '땅콩 주문해']);
table('PC 카드', PC, ['해 줘', '서재', '서재에서 해 줘', '사진 폴더 정리 부탁해', '탐색기 해 줘'], ['거실에서 해 줘', '음악 정리해 줘']);
table('일정 카드', PEER, ['좋아', '약속 잡기', '점심 약속 부탁해', '금요일 12시 진행해', '호두 식당에서 진행해', '호두 식당 부탁해'], ['호두 주문해', '자두 주문해', '식당 주문해']);

describe('카드가 여럿일 때', () => {
  const cookie = card('쿠키를 주문할까요?', [['가게', '머그컵 가게'], ['상품', '쿠키'], ['수량', '1개']], ['주문하기'], 'r2');
  const open = [PAY, cookie];
  it('부른 물건의 카드만 승인한다', () => {
    expect(canApprove('쿠키 1개 주문해 줘', cookie, open, false)).toBe(true);
    expect(canApprove('쿠키 1개 주문해 줘', PAY, open, false)).toBe(false);
    expect(canApprove('머그컵 주문해 줘', PAY, open, false)).toBe(true);
    expect(canApprove('머그컵 주문해 줘', cookie, open, false)).toBe(false);
    expect(canApprove('둘 다 주문해 줘', PAY, open, false)).toBe(true);
  });
});

describe('허락을 기다릴 때 온 말', () => {
  const tell = (title: string, yes: string, no: string): OpenPermission => ({ requestId: 'r1', title, options: [{ id: 'o1', label: yes }, { id: 'o2', label: no, declines: true }] });
  table(
    '한국어 카드',
    tell('유나에게 전할까요?', '보내 주세요', '보내지 않기'),
    ['응', '네', '보내 주세요', '좋아 보내줘'],
    ['네, 그리고 아빠한테도 안부 전해', '아빠한테 언제 오는지 물어봐', '응 佐藤にも聞いて', '네 позвони 해 줘'],
  );
  table(
    '영어 카드',
    tell('Tell Yuna?', 'Send it', 'Don’t send'),
    ['yes', 'Yes, send it', 'ok', 'sure, go ahead', 'send it', 'Yes please.', 'OK, do it'],
    ['Ask Dad when he gets home', 'yes, and ask Dad too', 'ok, tell Dad as well', 'no', 'thanks', 'send it to Dad', 'yes?'],
  );
  table(
    '일본어 카드',
    tell('佐藤さんに伝えますか？', '送ってください', '送らないで'),
    ['はい', 'うん', '送ってください', 'はい、送ってください。', 'お願いします', 'ええ、そうしてください', 'それでお願いします', 'OK、送って'],
    ['お父さんにいつ帰るか聞いて', '部長に資料を渡したと伝えて', 'はい、お父さんにも聞いて', 'いいえ', 'いいです', '送らないで', 'ありがとう', 'はい？', '네 お父さん', 'Ask Dad'],
  );
});

describe('선택지가 여럿인 카드', () => {
  const pay = card('머그컵을 주문할까요?', [['수량', '1개']], ['카드 결제', '계좌 이체']);

  it.each(['응', '좋아', '진행해', '이걸로 해 줘', '결제해', '주문해', 'yes', 'OK, go ahead', 'はい', 'お願いします', '好的', '可以', 'evet', 'tamam'])('동의뿐인 「%s」는 어느 것도 가리키지 않는다', (said) => {
    expect(pointsAtOption(said, pay)).toBe(false);
    expect(picksOnly(said, pay, [pay])).toBe(false);
  });

  it.each(['두 번째', '두 번째 걸로 해', '2번으로 해 줘', '더 싼 거', '싼 걸로 해', '마지막 거', '계좌 이체', '카드로 해', 'the second one', 'the cheaper one, please', '二番目でお願いします', '安い方で', '第二個', '就便宜的那個', 'ikinci olan', 'daha ucuz olanı'])('「%s」는 가리키는 말이다', (said) => {
    expect(pointsAtOption(said, pay)).toBe(true);
    expect(picksOnly(said, pay, [pay])).toBe(true);
  });

  it.each(['두 번째는 말고', '더 싼 거 있어?', '두 번 눌러', 'do it later', 'not the second one'])('「%s」는 고른 것이 아니다', (said) => {
    expect(picksOnly(said, pay, [pay])).toBe(false);
  });

  it('카드가 여러 장이면 순서 말만으로는 고르지 않는다', () => {
    expect(picksOnly('두 번째', pay, [pay, card('쿠키 1개 주문', [], ['주문하기'], 'r2')])).toBe(false);
  });
});

describe('말이 가리키는 선택지', () => {
  const three = card('머그컵을 주문할까요?', [['수량', '1개']], ['카드 결제', '계좌 이체']);
  const picked = (said: string, c = three) => {
    const p = pickOption(said, c);
    return p.kind === 'one' ? p.optionId : p.kind;
  };

  it.each([
    ['두 번째', 'o1'],
    ['첫째 걸로 해', 'o0'],
    ['the second one', 'o1'],
    ['二番目でお願いします', 'o1'],
    ['第二個', 'o1'],
    ['ikinci olan', 'o1'],
    ['계좌 이체', 'o1'],
    ['카드로 해', 'o0'],
    ['세 번째', 'no'],
    ['마지막 거', 'no'],
    ['주문하지 않기', 'no'],
  ])('「%s」 → %s', (said, id) => expect(picked(said)).toBe(id));

  it.each(['응', '주문해 줘', '好的', 'evet'])('「%s」는 아무것도 가리키지 않는다', (said) => expect(picked(said)).toBe('none'));

  it.each(['첫 번째랑 두 번째', '두 번째 말고', 'not the second one', '네 번째', '첫 번째 계좌 이체', '세 번째 가게에서 해', '마지막 거 얼마야?', '더 싼 거', '더 빠른 거'])('「%s」는 하나로 정할 수 없다', (said) => expect(picked(said)).toBe('unclear'));

  it('두 선택지에 겹치는 낱말로는 정하지 않는다', () => {
    const pizza = card('피자를 주문할까요?', [], ['치즈 라지', '감자 라지']);
    expect(picked('라지로 해', pizza)).toBe('none');
    expect(picked('감자로 해', pizza)).toBe('o1');
  });

  it('값이 선택지마다 있으면 더 싼 것과 더 빠른 것을 정한다', () => {
    const priced = card('어느 것을 주문할까요?', [], ['보통 9,000원', '특급 12,000원']);
    expect(picked('더 싼 거', priced)).toBe('o0');
    expect(picked('the more expensive one', priced)).toBe('o1');
    expect(picked('더 빠른 거', priced)).toBe('unclear');
    const timed = card('어느 배송으로 할까요?', [['일반', '2일 뒤 도착'], ['퀵', '30분 뒤 도착']], ['일반', '퀵']);
    expect(picked('더 빠른 거', timed)).toBe('o1');
    expect(picked('더 싼 거', timed)).toBe('unclear');
  });

  it('간편결제 선택지는 말해야 고른다', () => {
    const wallet: OpenPermission = { ...card('머그컵을 주문할까요?', [], ['주문하기']), options: [{ id: 'o1', label: '주문하기' }, { id: 'o2', label: '주문하지 않기', declines: true }, { id: 'o3', label: '바나나페이 결제', wallet: true }] };
    expect(picked('응 주문해', wallet)).toBe('none');
    expect(picked('바나나페이로 해', wallet)).toBe('o3');
    expect(picked('세 번째', wallet)).toBe('o3');
  });
});

describe('간편결제는 그 이름을 말해야 고른다', () => {
  const cardOf = (order: string, wallet: string): OpenPermission => ({
    requestId: 'r1',
    title: '머그컵을 주문할까요?',
    options: [{ id: 'order', label: order }, { id: 'no', label: '주문하지 않기', declines: true }, { id: 'wallet', label: wallet, wallet: true }],
  });
  const picked = (said: string, c: OpenPermission) => {
    const p = pickOption(said, c);
    return p.kind === 'one' ? p.optionId : p.kind;
  };

  describe.each([
    ['ko', '주문하기', ['응 결제해', '결제해 줘', '네 주문해'], ['stub pay 로 해', '네 Stub Pay로 결제해', '세 번째']],
    ['en', 'Place order', ['yes, pay', 'pay now please', 'ok, place the order', 'yes pay with it'], ['use Stub Pay', 'Pay with Stub Pay please', 'the third one']],
    ['ja', '注文する', ['はい、支払って', 'お支払いお願いします', '支払うで'], ['Stub Payで', 'Stub Payで払ってください']],
    ['zh-Hant', '下單', ['好，付款吧', '請付款', '用付款'], ['用Stub Pay付款', '用 Stub Pay']],
    ['tr', 'Sipariş ver', ['evet öde', 'ödeme yap', 'lütfen öde'], ['Stub Pay ile', 'evet Stub Pay ile öde']],
  ])('%s', (locale, order, generic, named) => {
    const c = cardOf(order, walletOptionLabel('Stub Pay', locale));

    it.each(generic)('「%s」는 어느 것도 가리키지 않고 결제의 말뿐이다', (said) => {
      expect(picked(said, c)).toBe('none');
      expect(onlyPayTalk(said)).toBe(true);
    });
    it.each(named)('「%s」 → 간편결제', (said) => expect(picked(said, c)).toBe('wallet'));
    it('단추 이름 그대로면 그 단추다', () => {
      expect(picked(order, c)).toBe('order');
      expect(picked(walletOptionLabel('Stub Pay', locale), c)).toBe('wallet');
    });
    it('고유 낱말이 없는 지갑 이름은 이름 전체와 순번으로만 고른다', () => {
      const bare = cardOf(order, walletOptionLabel('Pay', locale));
      for (const said of generic) expect(picked(said, bare)).toBe('none');
      expect(picked(walletOptionLabel('Pay', locale), bare)).toBe('wallet');
    });
  });

  it.each(['응', 'yes', '바나나카드로 결제해', '머그컵 주문해 줘', 'stub pay 로 결제해', 'yes, and pay Dad', 'evet yap', 'yes, confirm'])('「%s」는 결제의 말뿐이 아니다', (said) => expect(onlyPayTalk(said)).toBe(false));
});
