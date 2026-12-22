// 밖으로 나가는 글에서 값을 가린다(명세 §6). 순수하다: 어느 칸에 지금 무엇이 있는지와 지금 사이트는 부르는 쪽이 준다.

export const MASK = '••••';
/** 이보다 짧은 값은 앞뒤가 글자·숫자가 아닐 때만 바꾼다. */
const LONG = 8;

export interface RedactScope {
  /** 지금 화면의 비밀번호 칸·비밀 도구로 채운 칸의 값. */
  live: readonly string[];
  /** 지금 페이지의 등록 도메인. 짧은 값은 채운 사이트에서만 바꾼다. */
  domain: string | null;
}

export class Redactor {
  /** 이번 작업에서 푼 값 → 채운 프레임과 그 상위 문서의 등록 도메인. 메모리에만 둔다. */
  private readonly released = new Map<string, Set<string>>();

  /** 보여도 되는 값(카드 끝 네 자리). 나뉜 칸 값과 같아도 글에서는 가리지 않고, 칸 값 자리에서만 가린다. */
  private readonly shown = new Set<string>();

  show(value: string): void {
    this.shown.add(value);
  }

  addSecret(value: string, domains: readonly string[]): void {
    if (!value) return;
    const set = this.released.get(value) ?? new Set<string>();
    for (const d of domains) set.add(d);
    this.released.set(value, set);
  }

  redact(text: string, { live, domain }: RedactScope): string {
    const long: string[] = [];
    const short: string[] = [];
    for (const v of live) if (v) (v.length >= LONG ? long : short).push(v);
    for (const [v, domains] of this.released) {
      if (v.length >= LONG) long.push(v);
      else if (domain && domains.has(domain)) short.push(v);
    }
    let out = text;
    for (const needle of [...new Set(long.flatMap(variants))].sort((a, b) => b.length - a.length)) out = out.replaceAll(needle, MASK);
    for (const v of [...new Set(short)].sort((a, b) => b.length - a.length)) out = this.shown.has(v) && !this.released.has(v) ? maskField(out, escapeRegExp(v)) : maskShort(out, v);
    return maskCards(out);
  }
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 접근성 트리의 칸 값 자리. */
const maskField = (text: string, v: string): string => text.replace(new RegExp(`(\\[ref=\\w+\\](?: \\[[^\\]\\n]*\\])*: )"?${v}"?$`, 'gm'), `$1${MASK}`);

function maskShort(text: string, value: string): string {
  const v = escapeRegExp(value);
  // 한두 글자(나뉜 인증번호 칸)는 글 곳곳에 있어, 접근성 트리의 칸 값 자리에서만 바꾼다.
  if (value.length < 3) return maskField(text, v);
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${v}(?![\\p{L}\\p{N}])`, 'gu'), MASK);
}

/** 원문과 URL 인코딩·base64·HTML 이스케이프·JSON 이스케이프 꼴. */
function variants(value: string): string[] {
  const out = [value, JSON.stringify(value).slice(1, -1), new URLSearchParams({ v: value }).toString().slice(2)];
  for (const enc of [encodeURIComponent, encodeURI]) {
    try {
      const e = enc(value);
      out.push(e, e.replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase()), e.replaceAll('%20', '+'));
    } catch {
      // 짝 없는 surrogate 는 인코딩 꼴이 없다.
    }
  }
  const b64 = Buffer.from(value, 'utf8').toString('base64');
  const url = b64.replaceAll('+', '-').replaceAll('/', '_');
  out.push(b64, b64.replace(/=+$/, ''), url, url.replace(/=+$/, ''));
  const html = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  out.push(html.replaceAll("'", '&#39;'), html.replaceAll("'", '&#x27;'));
  return out;
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) d = d > 4 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

/** Luhn 이 맞는 13~19자리(사이에 공백·`-`)는 끝 네 자리만 남긴다. 뒤에 다른 숫자 묶음이 붙어 있어도 찾는다. */
function maskCards(text: string): string {
  return text.replace(/\d(?:[ -]?\d)*/g, (run) => {
    const groups = [...run.matchAll(/\d+/g)];
    let out = '';
    let done = 0;
    for (let i = 0; i < groups.length; i++) {
      let digits = '';
      let end = -1;
      let last4 = '';
      for (let j = i; j < groups.length && digits.length + groups[j]![0].length <= 19; j++) {
        digits += groups[j]![0];
        if (digits.length >= 13 && luhn(digits)) {
          end = j;
          last4 = digits.slice(-4);
        }
      }
      if (end < 0) continue;
      out += `${run.slice(done, groups[i]!.index)}${MASK} ${last4}`;
      done = groups[end]!.index + groups[end]![0].length;
      i = end;
    }
    return out + run.slice(done);
  });
}
