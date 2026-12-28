import { describe, expect, it } from 'vitest';
import { checkPhoneNumber, normalizePhoneNumber, type PhoneBlockReason, maskPhoneNumbers, phoneNumbersIn } from '../src/index.js';

const reason = (raw: string, source: 'user' | 'web' = 'user', own?: string): PhoneBlockReason | 'ok' => {
  const r = checkPhoneNumber(raw, source, own);
  return r.ok ? 'ok' : r.reason;
};

describe('번호 정규화', () => {
  it.each([
    ['02-1234-5678', '0212345678'],
    ['(031) 123.4567', '0311234567'],
    ['+82 10-1234-5678', '01012345678'],
    ['+82 (0)10 1234 5678', '01012345678'],
    ['+1 650 555 0100', null],
    ['010-1234-5678#', null],
    ['*23#', null],
    ['', null],
  ])('%s → %s', (raw, out) => expect(normalizePhoneNumber(raw)).toBe(out));
});

describe('번호 규칙', () => {
  it.each([
    '02-234-5678', '02-2345-6789', '031-234-5678', '064-2345-6789', '070-1234-5678',
    '0502-123-4567', '0505-1234-5678', '080-123-4567', '080-1234-5678', '1544-1234', '1666-1234', '1899-1234',
  ])('직접·웹 모두 허용: %s', (n) => {
    expect(reason(n, 'user')).toBe('ok');
    expect(reason(n, 'web')).toBe('ok');
  });

  it('010 은 직접 적은 것만', () => {
    expect(reason('010-1234-5678', 'user')).toBe('ok');
    expect(reason('010-1234-5678', 'web')).toBe('web_mobile');
    expect(reason('010-123-4567')).toBe('blocked');
  });

  it.each(['111', '112', '119', '122'])('긴급: %s', (n) => expect(reason(n)).toBe('emergency'));

  it.each(['234-5678', '2345-6789'])('지역번호 없음: %s', (n) => expect(reason(n)).toBe('no_area_code'));

  it.each([
    '110', '114', '1330', '060-123-4567', '00700-1234-5678', '001-82-10-1234-5678', '+1 650 555 0100',
    '1541', '1541-1234', '1633-1234', '1677-1234', '1682-1234',
    '011-234-5678', '034-234-5678', '02-134-5678', '02-23456', '02-23456-78901', '070-123-4567', '050-12-34567', '1544-123', '15441-2345',
  ])('막음: %s', (n) => expect(reason(n)).toBe('blocked'));

  it('자기 번호는 070 모양이어도 막는다', () => {
    expect(reason('070-1234-5678', 'user', '07012345678')).toBe('blocked');
  });
});

it('글에서 전화번호 하나로 끊어지는 것만 고르고 가린다. 예약·송장 번호는 남긴다', () => {
  const text = '010-1234-5678, +82 (0)2 345 6789, 15881234 / 예약 20261229-0012 송장 4012345678901 12월 29일';
  expect(phoneNumbersIn(text)).toEqual(['01012345678', '023456789', '15881234']);
  expect(maskPhoneNumbers(text)).toBe('○○○, ○○○, ○○○ / 예약 20261229-0012 송장 4012345678901 12월 29일');
});
