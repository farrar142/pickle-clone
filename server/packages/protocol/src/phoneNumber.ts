// 실제 전화의 번호 정규화와 허용·막음 규칙(명세 14 §6.3). 카드를 만들 때와 걸기 직전에 본다.
import type { PhoneNumberSource } from './calls.js';
import { FAKE_PHONE_NUMBER, isFakePhone } from './phoneFake.js';

export type PhoneBlockReason = 'web_mobile' | 'no_area_code' | 'emergency' | 'blocked' | 'opted_out' | 'abuse';

/** 숫자만 남기고 `+82` 를 `0` 으로 바꾼다. 전화번호 꼴이 아니거나 `+82` 가 아닌 나라면 null. */
export function normalizePhoneNumber(raw: string): string | null {
  const text = raw.trim();
  if (!/^\+?[\d\s().-]+$/.test(text)) return null;
  const digits = text.replace(/\D/g, '');
  if (!text.startsWith('+')) return digits || null;
  if (!digits.startsWith('82')) return null;
  // `+82 (0)10` 의 `0` 은 한 번만.
  return `0${digits.slice(2).replace(/^0/, '')}`;
}

const EMERGENCY = new Set(['111', '112', '113', '117', '118', '119', '122', '125']);
/** 수신자 부담 접속 번호. 15XX·16XX 번호와 모양이 같아 먼저 막는다. */
const COLLECT = /^(1541|1633|1655|1677|1682)/;
const ALLOWED: readonly RegExp[] = [
  /^02[2-9]\d{6,7}$/,
  /^0(3[1-3]|4[1-4]|5[1-5]|6[1-4])[2-9]\d{6,7}$/,
  /^070\d{8}$/,
  /^050\d{8,9}$/,
  /^080\d{7,8}$/,
  /^1[568]\d{6}$/,
];
const MOBILE = /^010\d{8}$/;

export type PhoneNumberCheck = { ok: true; number: string } | { ok: false; reason: PhoneBlockReason; number: string | null };

/** `own` 은 자기 070 번호(숫자만). */
export function checkPhoneNumber(raw: string, source: PhoneNumberSource, own?: string): PhoneNumberCheck {
  const number = normalizePhoneNumber(raw);
  const no = (reason: PhoneBlockReason): PhoneNumberCheck => ({ ok: false, reason, number });
  if (!number) return no('blocked');
  if (EMERGENCY.has(number)) return no('emergency');
  if (number === own || COLLECT.test(number)) return no('blocked');
  if (MOBILE.test(number)) return source === 'web' ? no('web_mobile') : { ok: true, number };
  if (ALLOWED.some((shape) => shape.test(number))) return { ok: true, number };
  if (FAKE_PHONE_NUMBER.test(number) && isFakePhone()) return { ok: true, number };
  if (/^[2-9]\d{6,7}$/.test(number)) return no('no_area_code');
  return no('blocked');
}

/** 글 안의 전화번호 모양(`0`·`+82` 로 시작, 15·16·18XX). 앞뒤에 숫자가 이어지는 것(예약·송장 번호)은 아니다. */
const SHAPE = /(?<![\d+]|\d[-.])(?:(?:\+82[-. ]?(?:\(0\))?[-. ]?\d{1,2}|\(?0\d{1,3})[-. )]{0,2}\d{3,4}[-. ]?\d{4}|1[568]\d{2}[-. ]?\d{4})(?![-.]?\d)/g;

/** 글에 전화번호 하나로 끊어져 있는 것들(`normalizePhoneNumber` 꼴). */
export const phoneNumbersIn = (text: string): string[] => (text.match(SHAPE) ?? []).flatMap((t) => normalizePhoneNumber(t) ?? []);

export const maskPhoneNumbers = (text: string): string => text.replace(SHAPE, '○○○');

export function phoneBlockedText(reason: PhoneBlockReason, number: string | null = null): string {
  switch (reason) {
    case 'web_mobile':
      return '010 번호는 찾아서 걸지 않아요. 걸어도 되는 번호면 직접 적어 주세요.';
    case 'no_area_code':
      return '지역번호까지 적어 주세요.';
    case 'emergency':
      return `긴급 전화는 대신 걸 수 없어요. 바로 ${number ?? '그 번호'}에 직접 전화해 주세요.`;
    case 'blocked':
      return '이 번호에는 대신 전화할 수 없어요.';
    case 'opted_out':
      return '이 번호는 AI 전화를 받지 않겠다고 해서 걸 수 없어요.';
    case 'abuse':
      return '이런 내용의 전화는 대신 걸 수 없어요.';
  }
}

const NUMBER_LIKE = /(?:\+?\d{1,3}[-.\s]?)?\(?0?\d{2,3}\)?[-.\s]?\d{3,4}[-.\s]?\d{4}/g;
/** 주인이 적은 답에서 번호 꼴을 가린다(통화 중 답과 늦은 답). */
export const maskNumberLike = (text: string): string => text.replace(NUMBER_LIKE, '[가림]');
