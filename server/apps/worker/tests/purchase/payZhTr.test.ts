import { describe, expect, it } from 'vitest';
import { dateConflict } from '@pickle/core/phone/saidDates.js';
import { moneyIn, pageAmounts, payable } from '@pickle/core/purchase/money.js';
import { allowsPaying } from '@pickle/core/purchase/payRule.js';

const twd = (value: number) => ({ currency: 'TWD', value });
const lira = (value: number) => ({ currency: 'TRY', value });

describe('대만 달러·튀르키예 리라', () => {
  it.each([
    ['1,200元', twd(1200)],
    ['NT$ 350', twd(350)],
    ['１，２００元', twd(1200)],
    ['三百五十元', twd(350)],
    ['兩千塊', twd(2000)],
    ['一萬二千元', twd(12000)],
    ['1.500,50 TL', lira(1500.5)],
    ['₺2.000', lira(2000)],
    ['250 TL', lira(250)],
  ])('「%s」', (text, money) => expect(moneyIn(text)).toEqual([money]));

  it('결제 줄에서 낼 돈만 고른다', () => {
    expect(payable(['原價 900元', '應付金額 700元'])).toEqual([twd(700)]);
    expect(payable(['İndirim 100 TL', 'Ödenecek tutar: 1.250 TL'])).toEqual([lira(1250)]);
    expect(pageAmounts('總計 一百二十元')).toContainEqual(twd(120));
  });
});

describe('번체 중국어·튀르키예어의 결제 규칙', () => {
  it.each(['付款不用問我', '以後不用問我直接付款', 'Sormadan öde', 'Bana sormadan satın alabilirsin', 'Ödemeleri onay almadan yap'])('「%s」는 두루 허용이다', (rule) => expect(allowsPaying(rule)).toBe('yes'));
  it.each(['500元以下不用問我直接付款', '五百元以下不用問我直接付款', '500 TL altında sormadan öde', "500 TL'ye kadar sormadan öde"])('「%s」는 한도 안에서만이다', (rule) => {
    const currency = /TL/.test(rule) ? lira : twd;
    expect(allowsPaying(rule, [currency(400)])).not.toBe('no');
    expect(allowsPaying(rule, [currency(600)])).toBe('no');
    expect(allowsPaying(rule, [{ currency: 'USD', value: 1 }])).toBe('no');
  });
  it.each(['咖啡不用問直接買', 'Kahveyi sormadan al'])('「%s」는 그 물건만이다', (rule) => expect(allowsPaying(rule)).toBe('scoped'));
  it.each([
    '付款前先問我',
    '不要直接付款',
    '超過500元的付款要問我',
    '不用問我，但超過一千元就不要付',
    '不用問就付，五百以內',
    'Ödemeden önce sor',
    'ÖDEMEDEN ÖNCE SOR',
    'Sormadan ödeme yapma',
    'Sormadan ödeme',
    'Sakın sormadan satın alma',
    'Sormadan öde ama 500 TL üzeri olursa sor',
    'Sormadan beş yüz liraya kadar öde',
    'Eğer ucuzsa sormadan al',
    'Sormadan sipariş verme',
    'Hayır, ödeme yapmadan önce bana söyle',
  ])('「%s」는 허용이 아니다', (rule) => expect(allowsPaying(rule, [twd(600)])).toBe('no'));
});

describe('번체 중국어·튀르키예어의 날짜', () => {
  const today = '2027-01-01'; // 금요일
  it.each([
    ['1月8號去看牙', '2027-01-08'],
    ['一月八日去看牙', '2027-01-08'],
    ['明天去看牙', '2027-01-02'],
    ['後天去看牙', '2027-01-03'],
    ['下週三去看牙', '2027-01-06'],
    ['8 Ocak diş randevusu', '2027-01-08'],
    ['Yarın dişçiye', '2027-01-02'],
    ['ÖBÜR GÜN dişçiye', '2027-01-03'],
    ['Pazartesi dişçiye', '2027-01-04'],
    ['Cumartesi dişçiye', '2027-01-02'],
  ])('「%s」', (source, date) => {
    expect(dateConflict([source], [date], today)).toBeNull();
    expect(dateConflict([source], ['2027-02-15'], today)).not.toBeNull();
  });
});
