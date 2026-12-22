// 사이트 판정의 순수 규칙(명세 §5). 입력은 Playwright 가 읽은 주소뿐이다.
import { isIP } from 'node:net';
import { getDomain, getPublicSuffix } from 'tldts';

const PSL = { allowPrivateDomains: true };

const bareHost = (host: string): string => host.replace(/^\[|\]$/g, '').replace(/\.$/, '');

/** IP 주소·공개 접미사 자체(라벨 하나짜리 이름 포함)는 사이트가 될 수 없다. */
export function isSiteHost(host: string): boolean {
  const h = bareHost(host);
  return h !== '' && !isIP(h) && getPublicSuffix(h, PSL) !== h;
}

/** 등록 도메인(eTLD+1, private 목록 포함). 없으면 호스트 그대로. */
export const registrableDomain = (host: string): string => getDomain(bareHost(host), PSL) ?? bareHost(host);

export const underSite = (host: string, sites: string[]): boolean => sites.some((s) => host === s || host.endsWith(`.${s}`));

/** `https`(또는 스테이징의 허용 호스트의 `http`) 사이트 주소면 노드에 말할 `origin` 과 호스트, 아니면 `null`. */
export function siteOf(url: string, allowHttpHosts: readonly string[] = []): { origin: string; host: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const http = u.protocol === 'http:' && allowHttpHosts.includes(u.hostname);
  if ((u.protocol !== 'https:' && !http) || !isSiteHost(u.hostname)) return null;
  return { origin: `https://${u.host}`, host: u.hostname };
}

/** 이어서 같은 호스트는 하나로 센다. */
export const squash = (hosts: string[]): string[] => hosts.filter((h, i) => h !== hosts[i - 1]);

/** 컨테이너 자신을 가리키는 IP 글자. */
export function isLoopbackAddress(address: string): boolean {
  const a = bareHost(address).toLowerCase();
  if (isIP(a) === 4) return /^(127\.|0\.|169\.254\.)/.test(a);
  if (isIP(a) !== 6) return false;
  // `::`, `::1`, IPv4 를 품은 꼴(`::ffff:7f00:1`), link-local
  return a === '::' || a === '::1' || /^::ffff:(7f|0:|a9fe|127\.|0\.|169\.254\.)/.test(a) || a.startsWith('fe80:');
}

export const isLocalName = (host: string): boolean => {
  const h = bareHost(host).toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost');
};
