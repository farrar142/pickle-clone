import { describe, expect, it } from 'vitest';
import { asksForNumber, callbackWords, mentionsContact } from '@pickle/core/phone/realRules.js';

describe('되걸기 표시는 통화 언어마다 선다', () => {
  it.each([
    ['다시 전화 주세요', '연락처 남겨 주시겠어요', '저희가 연락 드릴게요'],
    ['Could you call us back later?', 'May I have your phone number?', "We'll call you back."],
    ['後でお電話ください', 'ご連絡先の番号をお願いします', 'こちらから連絡します'],
    ['麻煩你晚點再打過來', '請留電話號碼', '我們會回電給你'],
    ['Lütfen sonra arayın', 'Telefon numaranızı alabilir miyim?', 'Biz sizi ararız'],
    ['Call me back later', 'What number can we reach you at?', "I'll call back."],
  ])('%s', (back, number, offer) => {
    const said = (text: string) => [{ speaker: 'other', text }];
    expect(callbackWords(said(back))).toBe(back);
    expect(mentionsContact(number)).toBe(true);
    if (!number.startsWith('What number')) expect(asksForNumber(number)).toBe(true);
    // 상대가 걸겠다는 말은 분류 모델이 골라도 되걸 까닭이 아니다.
    expect(callbackWords(said(offer))).toBe('');
    expect(callbackWords(said(offer), [1])).toBe('');
  });

  it.each([
    'お電話いただきありがとうございます', 'I will call again tomorrow.', 'Thank you for your call. Call again anytime.', 'Can I call back later?',
    'Sizi sonra arayabilir miyim?', 'Sizi geri arayabilir miyim?', '不用再打來了',
  ])('되걸어 달라는 말이 아니다: %s', (text) => {
    expect(callbackWords([{ speaker: 'other', text }])).toBe('');
  });
});
