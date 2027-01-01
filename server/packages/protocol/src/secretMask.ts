// 남의 눈이나 표본에 실리는 글에서 비밀 값을 가린다.
import { maskCardNumbers } from './peer.js';

export function maskSecrets(text: string): string {
  return (
    text
      // 「비밀번호·암호·인증번호」 바로 뒤의 값. 값은 영문·숫자가 든 것만 본다(「비밀번호 바꿔 줘」는 그대로).
      .replace(/((?:비밀\s*번호|패스워드|비번|암호|인증\s*번호)\s*(?:(?:는|은|이|가|를|을)(?![0-9A-Za-z]))?\s*(?:[:=：]|->)?\s*["'「]?)[!-~]*[0-9A-Za-z][!-~]*/g, '$1••••')
      // `-`·공백을 사이에 둔 10자리 이상 숫자.
      .replace(/\d(?:[- ]?\d){9,}/g, '••••')
  );
}

/** 비밀번호·인증번호를 말하는 글. */
const SECRET_TALK = /비밀\s*번호|패스워드|비번|암호|인증|코드|passw|passcode|\bPIN\b|\bOTP\b|code|パスワード|暗証|認証/i;

export const asksSecret = (text: string): boolean => SECRET_TALK.test(text);

/** 카드 번호·비밀번호를 가리고, 비밀을 말하는 글은 짧은 숫자도 가린다. 피클이 비밀을 물은 바로 다음 답(`asked`)은 통째로 가린다. */
export function maskPrivate(text: string, asked: boolean): string {
  if (asked) return '••••';
  const masked = maskSecrets(maskCardNumbers(text))
    .replace(/((?:passw(?:or)?d|passcode|PIN|パスワード|暗証番号)\s*(?:is|は|[:=：])?\s*)[!-~]*[0-9A-Za-z][!-~]*/gi, '$1••••');
  return asksSecret(text) ? masked.replace(/\d(?:[- ]?\d){3,}/g, '••••') : masked;
}
