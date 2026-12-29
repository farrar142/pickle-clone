import { naverSearchQuery, stepLabel } from '@pickle/computer';

/** 주소 한 줄의 길이. 넘으면 쿼리를, 그래도 넘으면 경로를 뺀다(잘라 쓰면 열리지 않는 주소가 된다). */
const URL_LIMIT = 200;
/** 같은 사이트(스킴·호스트·포트)에서 남기는 주소 수와 전체 수. */
const PER_ORIGIN = 3;
const ADDRESS_LIMIT = 20;

/** 이름이 비밀값을 가리키는 쿼리(`access_token`, `apiKey`, `sessionid` 등). `keyword` 는 아니다. */
const SECRET_WORDS = new Set(['token', 'secret', 'password', 'passwd', 'pwd', 'pw', 'auth', 'authorization', 'session', 'sid', 'sig', 'signature', 'key', 'apikey', 'credential', 'credentials', 'jwt', 'otp', 'ticket']);
const SECRET_SUFFIX = /(token|secret|password|sessionid|apikey|signature)$/i;

function secretParam(name: string, value: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
  if (words.some((w) => SECRET_WORDS.has(w)) || SECRET_SUFFIX.test(name)) return true;
  // 이름이 평범해도 길고 뜻 없는 값(글자·숫자가 섞인 24자 이상)은 비밀값으로 본다.
  return value.length >= 24 && /^[A-Za-z0-9_\-+/=.~]+$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value);
}

/** 모델이 보는 기록에 싣는 주소: 사용자 정보·비밀값처럼 보이는 쿼리·조각(#)은 뺀다. http(s) 가 아니면 null. */
export function recordAddress(rawUrl: string): string | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u.username = '';
  u.password = '';
  // `#/shop` 꼴의 화면 경로만 남긴다. 그 밖의 조각에는 로그인 토큰이 실리곤 한다.
  if (!/^#\/[^=?&]*$/.test(u.hash)) u.hash = '';
  const drop = [...u.searchParams].filter(([k, v]) => secretParam(k, v)).map(([k]) => k);
  for (const k of drop) u.searchParams.delete(k);
  if (u.href.length > URL_LIMIT) u.search = '';
  return u.href.length > URL_LIMIT ? `${u.origin}/` : u.href;
}

/**
 * `browser_open` 단계(최근 것부터)에서 열린 주소를 고른다. 단계 줄이 「읽었어요」 꼴이 아니면 열지 못한 것이다
 * (포트를 빼먹고 실패한 주소가 다시 쓰이면 안 된다). 검색 주소는 뺀다.
 */
export function openedAddresses(steps: Array<{ url: string | null; label: string }>): string[] {
  const out = new Set<string>();
  const perOrigin = new Map<string, number>();
  for (const s of steps) {
    if (!s.url || naverSearchQuery(s.url) || stepLabel('browser_open', { url: s.url }) !== s.label) continue;
    const address = recordAddress(s.url);
    if (!address || out.has(address)) continue;
    const { origin } = new URL(address);
    const n = perOrigin.get(origin) ?? 0;
    if (n >= PER_ORIGIN) continue;
    perOrigin.set(origin, n + 1);
    out.add(address);
    if (out.size >= ADDRESS_LIMIT) break;
  }
  return [...out];
}
