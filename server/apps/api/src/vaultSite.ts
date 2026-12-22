import { parse } from 'tldts';

const OPTIONS = { allowPrivateDomains: true } as const;

/** 저장하는 사이트의 꼴(명세 §5): punycode 소문자 호스트, `www.` 없음, IP·공개 접미사 아님. */
export function isStorableSite(site: string): boolean {
  if (site.startsWith('www.') || site.length > 253) return false;
  let host: string;
  try {
    host = new URL(`https://${site}`).hostname;
  } catch {
    return false;
  }
  const p = parse(site, OPTIONS);
  return host === site && !site.endsWith('.') && p.isIp !== true && p.domain !== null;
}

/** 카드에 보인 호스트를 저장하는 꼴로. */
export const storedSiteOf = (host: string): string => host.replace(/^www\./, '');

/** 로그인 상태를 묶는 등록 도메인(명세 §9). */
export const registrableDomain = (site: string): string => parse(site, OPTIONS).domain ?? site;
