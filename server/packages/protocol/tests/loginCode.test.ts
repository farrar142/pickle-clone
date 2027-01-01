import { describe, expect, it } from 'vitest';
import { maskNamedLoginCode, typedLoginCode } from '../src/loginCode.js';

describe('채팅에 적은 인증번호', () => {
  it('번호만 적거나 짧게 건네면 번호를 찾고 가린다', () => {
    expect(typedLoginCode('482913')).toEqual({ code: '482913', masked: '••••' });
    expect(typedLoginCode(' 482 913 이야')).toEqual({ code: '482913', masked: '•••• 이야' });
    expect(typedLoginCode('인증번호는 482913이에요, 빨리 해 줘')).toEqual({ code: '482913', masked: '인증번호는 ••••이에요, 빨리 해 줘' });
    expect(typedLoginCode('A1B2C3')).toEqual({ code: 'A1B2C3', masked: '••••' });
  });

  it('번호를 건네는 말이 아니면 그대로 둔다', () => {
    expect(typedLoginCode('그만해 줘')).toBeNull();
    expect(typedLoginCode('2027년 예산은 1200만 원이고 다음 주에 다시 보자')).toBeNull();
  });

  it('번호만 적었거나 번호를 알려 주는 말만 번호로 본다', () => {
    const table: Array<[string, string | null]> = [
      ['482913', '482913'],
      [' 482 913 이야', '482913'],
      ['여기 482913', '482913'],
      ['482913 왔어요', '482913'],
      ['it\'s 4821', '4821'],
      ['482913です', '482913'],
      ['인증번호는 482913이에요, 빨리 해 줘', '482913'],
      ['문자로 온 번호가 482913인데 빨리 넣어 줘', '482913'],
      ['簡訊收到的驗證碼是 482913 請幫我輸入一下', '482913'],
      ['Doğrulama kodu 482913', '482913'],
      ['A1B2C3', 'A1B2C3'],
      ['3000원만 써', null],
      ['2027년 예약해', null],
      ['3시 30분으로 해 줘', null],
      ['1234로 예약해', null],
      ['150000원 넘으면 취소해', null],
      ['$1500 까지만', null],
      ['주문번호 1234567 취소해', null],
      ['iphone15', null],
      ['그만해 줘', null],
    ];
    expect(table.map(([said]) => [said, typedLoginCode(said)?.code ?? null])).toEqual(table);
  });

  it('카드가 없으면 이름을 대고 적은 번호만 가린다', () => {
    expect(maskNamedLoginCode('인증번호 482913 받았어')).toBe('인증번호 •••• 받았어');
    expect(maskNamedLoginCode('my verification code is 4821')).toBe('my verification code is ••••');
    expect(maskNamedLoginCode('認証コードは 482913 です')).toBe('認証コードは •••• です');
    expect(maskNamedLoginCode('482913번 버스 타고 가')).toBe('482913번 버스 타고 가');
  });
});
