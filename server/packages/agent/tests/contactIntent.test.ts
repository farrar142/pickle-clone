import { describe, expect, it } from 'vitest';
import { asksToCall, cardContacts, withoutInternalMarks } from '../src/index.js';

describe('전화를 거는 것이 목적인 말', () => {
  it.each([
    '동네 식당에 전화 예약해줘',
    '엄마한테 전화해 줘',
    '치과에 전화해서 진료 시간 물어봐 줘',
    '미용실에 전화로 토요일 3시 예약해 줘',
    '거기 전화 걸어서 주차 되는지 확인해 줘',
    '아빠에게 전화 좀',
    '전화해서 영업하는지 알아봐',
    '식당에 연습 전화 해 줘',
    '치과에 전화 넣어 줘',
    '병원에 전화 부탁해',
    '꽃집에 전화 한 통만 해 줄래',
  ])('%s', (said) => expect(asksToCall(said)).toBe(true));

  it.each([
    '치과 전화번호 찾아 줘',
    '식당 전화번호 알려 줘',
    '전화 말고 앱으로 예약해 줘',
    '전화하지 말고 사이트에서 예약해 줘',
    '전화 안 하고 예약할 수 있는 곳 알아봐 줘',
    '전화 예약만 받는 곳인지 확인해 줘',
    '근처 치과 찾아서 전화해 줘',
    '아까 전화 왔어?',
    '내일 전화해야 하는데 알림 맞춰 줘',
    '전화 요금제 비교해 줘',
    '예약해 줘',
  ])('%s 는 아니다', (said) => expect(asksToCall(said)).toBe(false));
});

describe('전화·문자를 하겠다는 허락 카드', () => {
  const card = (title: string, label = '진행하기') => ({ title, rows: [{ label: '연락처', value: '전화번호 확인' }], options: [{ label, declines: false }, { label: '하지 않기', declines: true }] });
  it.each([['치과 전화 예약', 'call'], ['식당에 전화 걸기', 'call'], ['친구에게 문자 보내기', 'sms'], ['예약 확인 SMS 발송', 'sms']])('%s', (title, kind) => expect(cardContacts(card(title))).toBe(kind));
  it('첫 버튼의 글도 본다', () => expect(cardContacts(card('치과 예약', '전화하기'))).toBe('call'));
  it.each(['본인 인증 문자 보내기', '전화 상담 신청', '전화번호 저장', '꽃다발 1개 주문', '상담 신청'])('%s 는 아니다', (title) => expect(cardContacts(card(title))).toBeNull());
});

describe('영어·일본어로 적은 전화·문자 허락 카드', () => {
  const card = (title: string) => ({ title, rows: [], options: [{ label: 'OK', declines: false }] });
  it.each([
    ['Call the dentist', 'call'], ['Phone the restaurant', 'call'], ['Make a phone call to Mom', 'call'], ['歯医者に電話する', 'call'], ['レストランに電話をかける', 'call'], ['電話で予約', 'call'],
    ['Send a text to Alex', 'sms'], ['Send SMS reminder', 'sms'], ['Text message to the shop', 'sms'], ['友だちにSMSを送る', 'sms'], ['ショートメールを送信', 'sms'],
  ])('%s', (title, kind) => expect(cardContacts(card(title))).toBe(kind));
  it.each([
    'Send a verification text', 'Request a call back', 'Save the phone number', 'Call a taxi', 'Order a phone case', 'Send a message', 'Change the text size',
    '電話番号を保存', '認証SMSを送信', '電話相談を申し込む', 'メッセージを送る',
  ])('%s 는 아니다', (title) => expect(cardContacts(card(title))).toBeNull());
});

describe('묻지 않은 현재 시각 문장', () => {
  const NOW = '지금은 2026년 12월 28일 08:31이에요.';
  it('답의 앞뒤에서 뗀다', () => {
    expect(withoutInternalMarks(`${NOW} 예약해 뒀어요.`, '매일 날씨 알려 줘', false)).toBe('예약해 뒀어요.');
    expect(withoutInternalMarks(`예약해 뒀어요.\n\n현재 시각은 오전 8시 31분입니다.`, '매일 날씨 알려 줘', false)).toBe('예약해 뒀어요.');
    expect(withoutInternalMarks(`참고로 지금은 12월 28일 (월) 8시 31분이에요! 좋은 하루 보내세요.`, '고마워', false)).toBe('좋은 하루 보내세요.');
  });
  it('시각을 물었거나 다른 내용이 있는 문장은 둔다', () => {
    for (const said of ['지금 몇 시야?', '오늘 며칠이야', '무슨 요일이지']) expect(withoutInternalMarks(NOW, said, false)).toBe(NOW);
    const other = '지금은 8시 31분이라 가게가 아직 안 열었어요.';
    expect(withoutInternalMarks(other, '가게 열었어?', false)).toBe(other);
  });
  it('그 문장뿐인 답은 그대로 둔다', () => expect(withoutInternalMarks(NOW, '안녕', false)).toBe(NOW));
});
