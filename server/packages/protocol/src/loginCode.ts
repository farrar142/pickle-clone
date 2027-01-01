// 채팅에 적은 로그인 인증번호. 값은 그 입력에만 쓰고, 남는 글에는 가린 것만 둔다.

const NAMED = /(?:인증\s*(?:번호|코드)|verification code|security code|\bOTP\b|認証(?:コード|番号)|確認コード)/i;
const DIGITS = /(?<![0-9A-Za-z])\d(?:[ -]?\d){3,7}(?![0-9A-Za-z])/;
/** 인증번호 이름 바로 뒤의 숫자. 조사·「is」·쌍점 정도만 사이에 둔다. */
const NAMED_DIGITS = new RegExp(`(${NAMED.source}\\s*(?:(?:는|은|이|가|is|は)\\s*)?(?:[:=：]\\s*)?)(${DIGITS.source})`, 'gi');
/** 글 전체가 영문·숫자가 섞인 번호 하나인 꼴. */
const LONE_TOKEN = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,10}$/i;
/** 번호 말고 남는 글이 이만큼이면 번호를 건네는 말로 본다(「482913이야」, 「여기 482913」). */
const SHORT_REST = 10;

export const LOGIN_CODE_MASK = '••••';

export interface TypedCode {
  /** 입력에 쓸 값. 빈칸과 `-` 는 뺀다. */
  code: string;
  masked: string;
}

/** 인증번호 카드가 열려 있을 때 채팅 글에서 번호를 찾는다. 번호를 건네는 글이 아니면 null. */
export function typedLoginCode(text: string): TypedCode | null {
  const t = text.trim();
  const digits = DIGITS.exec(t)?.[0];
  if (digits) {
    const rest = t.replace(digits, '').replace(/[\s.,!~]/g, '');
    if (rest.length > SHORT_REST && !NAMED.test(t)) return null;
    return { code: digits.replace(/[ -]/g, ''), masked: t.replace(digits, LOGIN_CODE_MASK) };
  }
  return LONE_TOKEN.test(t) ? { code: t, masked: LOGIN_CODE_MASK } : null;
}

/** 카드가 없을 때도 「인증번호 482913」처럼 이름을 대고 적은 번호는 가린다. */
export const maskNamedLoginCode = (text: string): string => text.replace(NAMED_DIGITS, `$1${LOGIN_CODE_MASK}`);
