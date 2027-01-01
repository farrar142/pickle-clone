// 글 속의 웹 주소와 링크 미리보기를 받을 주소의 판정(명세 21 §16.3).

// 앱의 `findLinks` 와 같은 주소를 뽑는다.
const FOUND = /(?:https:\/\/|(?<![\w.@/-])www\.)[^\s<>"'`\\「」]+/gi;
const TRAILING = /[.,!?;:…。、*~]+$/;
const PARTICLE = /(?<=[A-Za-z0-9])[가-힣ぁ-ヿ]+$/;

const count = (s: string, c: string) => s.split(c).length - 1;

function trimEnd(raw: string): string {
  let s = raw;
  for (;;) {
    const before = s;
    s = s.replace(TRAILING, '');
    if (s.endsWith(')') && count(s, ')') > count(s, '(')) s = s.slice(0, -1);
    else if (s.endsWith(']') && count(s, ']') > count(s, '[')) s = s.slice(0, -1);
    if (s === before) return s.replace(PARTICLE, '');
  }
}

export function extractUrls(text: string): string[] {
  return [...text.matchAll(FOUND)].map((m) => {
    const url = trimEnd(m[0]);
    return /^www\./i.test(url) ? `https://${url}` : url;
  });
}

const WORDS =
  /(?<![a-z])(log[-_]?in|sign[-_]?in|sign[-_]?up|auth|authorize|authenticate|oauth2?|sso|token|invite|invitation|reset|passwd|password|verify|verification|confirm|activate|activation|unsubscribe|opt[-_]?out|magic|otp|session)(?![a-z])|로그인|인증|초대|비밀번호|재설정|수신거부|ログイン|認証|招待|パスワード|配信停止/;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** 사람이 지은 이름이 아니라 만들어 낸 값으로 보이는 긴 조각. */
function random(value: string): boolean {
  if (UUID.test(value)) return true;
  if (value.split(/[-_.~+=]/).some((piece) => piece.length >= 16 && /\d/.test(piece) && /[a-z]/i.test(piece))) return true;
  return value.length >= 24 && /^[\w.~+=-]+$/.test(value) && /\d/.test(value) && /[a-z]/.test(value) && /[A-Z]/.test(value);
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function isOneTimeUrl(url: URL): boolean {
  const rest = `${url.pathname}${url.search}${url.hash}`;
  if (WORDS.test(decode(rest).toLowerCase().replace(/수신\s+거부/g, '수신거부'))) return true;
  return [...url.hostname.split('.'), ...rest.split(/[/?#&=;]/)].some((part) => random(decode(part)));
}
