// 채팅에 적은 로그인 인증번호. 값은 그 입력에만 쓰고, 남는 글에는 가린 것만 둔다.

const NAMED = /(?:인증\s*(?:번호|코드)|verification code|security code|\bOTP\b|認証(?:コード|番号)|確認コード)/i;
const DIGITS = /(?<![0-9A-Za-z])\d(?:[ -]?\d){3,7}(?![0-9A-Za-z])/;
/** 인증번호 이름 바로 뒤의 숫자. 조사·「is」·쌍점 정도만 사이에 둔다. */
const NAMED_DIGITS = new RegExp(`(${NAMED.source}\\s*(?:(?:는|은|이|가|is|は)\\s*)?(?:[:=：]\\s*)?)(${DIGITS.source})`, 'gi');
/** 카드가 열려 있을 때만 쓰는 넓은 이름: 「문자로 온 번호가 …」. 카드가 없을 때 쓰면 주문 번호까지 가린다. */
const CARD_WORDS = /(?:번호|코드|\bcode\b|コード|番号|驗證|验证|doğrulama|\bkod)/i;
/** 숫자 뒤·앞의 돈·수량 단위. 그런 숫자는 번호가 아니다. */
const UNIT_AFTER = /^\s?(?:원|만\s?원|천\s?원|억|円|元|달러|%|개|명|년|won\b|dollars?\b|TL\b)/i;
const MONEY_BEFORE = /[$₩¥€₺]\s?$/;
/** 글 전체가 영문·숫자가 섞인 번호 하나인 꼴. 숫자가 셋은 있어야 한다(「iphone15」는 아니다). */
const LONE_TOKEN = /^(?=(?:[A-Z-]*\d){3})[A-Z0-9-]{4,10}$/i;
/** 번호 말고 남는 글이 건네는 말뿐이면 번호로 본다(「482913이야」, 「여기 482913」). */
const HANDOVER = /^(?:여기|이거|자|요|이야|야|이에요|에요|예요|입니다|이요|왔어|왔습니다|넣어줘|넣어주세요|here|its|です|だよ|だ|これ|这是|這是|是|işte)*$/i;
/** 인증번호가 아닌 번호. */
const OTHER_NUMBER = /(?:주문|예약|전화|계좌|운송장|우편)\s*(?:번호|코드)|\b(?:order|phone|booking|zip|postal)\s+(?:number|code)\b/i;

export const LOGIN_CODE_MASK = '••••';

export interface TypedCode {
  /** 입력에 쓸 값. 빈칸과 `-` 는 뺀다. */
  code: string;
  masked: string;
}

/** 인증번호 카드가 열려 있을 때 채팅 글에서 번호를 찾는다. 번호를 건네는 글이 아니면 null. */
export function typedLoginCode(text: string): TypedCode | null {
  const t = text.trim();
  const found = [...t.matchAll(new RegExp(DIGITS.source, 'g'))].find((m) => !UNIT_AFTER.test(t.slice(m.index + m[0].length)) && !MONEY_BEFORE.test(t.slice(0, m.index)));
  if (found) {
    const digits = found[0];
    const before = t.slice(0, found.index);
    const after = t.slice(found.index + digits.length);
    if (!HANDOVER.test((before + after).replace(/[\s.,!~:：'’=]/g, '')) && (OTHER_NUMBER.test(t) || !(CARD_WORDS.test(t) || NAMED.test(t)))) return null;
    return { code: digits.replace(/[ -]/g, ''), masked: before + LOGIN_CODE_MASK + after };
  }
  return LONE_TOKEN.test(t) ? { code: t, masked: LOGIN_CODE_MASK } : null;
}

/** 카드가 없을 때도 「인증번호 482913」처럼 이름을 대고 적은 번호는 가린다. */
export const maskNamedLoginCode = (text: string): string => text.replace(NAMED_DIGITS, `$1${LOGIN_CODE_MASK}`);
