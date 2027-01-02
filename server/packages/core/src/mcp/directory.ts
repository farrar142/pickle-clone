// 이름으로 MCP 주소 찾기(명세 23 §3): 레지스트리 어댑터와, 찾은 후보를 코드가 검사하는 규칙.
import { registrableDomain } from '@pickle/computer';
import { guardedFetch } from './fetch.js';
import type { McpSettings } from './servers.js';
import { refusedAddress } from './userServers.js';

/** 한 번에 올리는 카드의 수(명세 23 §3). */
export const MAX_FOUND = 3;
const REGISTRY_TIMEOUT_MS = 10_000;
const REGISTRY_PAGE = 50;

export interface McpCandidate {
  url: string;
  host: string;
  /** 카드에 보일 출처: `registry` 또는 주소를 읽은 페이지의 호스트. */
  source: string;
}

/** 찾는 것. `domain` 이 있으면 그 등록 도메인의 후보만 받고, 없으면 이름으로 가른다. */
export interface McpWanted {
  name: string;
  /** 모델이 적은 로마자 표기. 이름 비교에만 쓴다. */
  spelling?: string;
  domain?: string;
}

const plain = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

const namesOf = (w: McpWanted): string[] => [w.name, w.spelling ?? ''].map(plain).filter(Boolean);

/** 등록 도메인의 이름 부분. `example.co.kr` 은 `example` 이다. */
const labelOf = (domain: string): string => plain(domain.split('.')[0]!);

/** 그 도메인 이름에 말한 이름이 들어 있다. 한 글자 이름은 통째로 같아야 한다. */
const domainHasName = (domain: string, w: McpWanted): boolean => namesOf(w).some((n) => (n.length > 1 ? labelOf(domain).includes(n) : labelOf(domain) === n));

/** 주소의 모양과 도메인 조건. 받으면 후보다. */
function candidate(text: string, source: string, allowHosts: ReadonlySet<string>): McpCandidate | null {
  const url = URL.parse(text);
  if (!url || refusedAddress(url, allowHosts)) return null;
  return { url: url.href, host: url.host, source };
}

interface RegistryServer {
  server?: { name?: unknown; title?: unknown; remotes?: unknown };
  _meta?: Record<string, { status?: unknown } | undefined>;
}

/** 항목 이름(제목·서버 이름)에 붙는 흔한 낱말. */
const FILLER = /\b(mcp|server|remote|official)\b/gi;

/** 레지스트리 항목 하나에서 받을 후보. 이름이 맞고 원격 주소의 등록 도메인이 이름공간의 것과 같아야 한다. */
function fromEntry(entry: RegistryServer, wanted: McpWanted, allowHosts: ReadonlySet<string>): Array<McpCandidate & { byDomain: boolean }> {
  const { name, title, remotes } = entry.server ?? {};
  if (typeof name !== 'string' || !Array.isArray(remotes)) return [];
  if (entry._meta?.['io.modelcontextprotocol.registry/official']?.status === 'deleted') return [];
  const [namespace = '', server = ''] = name.split('/');
  const owner = registrableDomain(namespace.split('.').reverse().join('.').toLowerCase());
  if (wanted.domain && owner !== wanted.domain) return [];
  const byDomain = namesOf(wanted).includes(labelOf(owner));
  const titles = [typeof title === 'string' ? title : '', server].flatMap((t) => [t, t.replace(FILLER, '')]).map(plain);
  if (!wanted.domain && !byDomain && !namesOf(wanted).some((n) => titles.includes(n))) return [];
  return remotes.flatMap((raw: unknown) => {
    const remote = (raw ?? {}) as { type?: unknown; url?: unknown };
    // `{ }` 가 든 주소는 사용자가 값을 채워야 하는 틀이다.
    if (remote.type !== 'streamable-http' || typeof remote.url !== 'string' || /[{}]/.test(remote.url)) return [];
    const found = candidate(remote.url, 'registry', allowHosts);
    return found && registrableDomain(new URL(found.url).hostname) === owner ? [{ ...found, byDomain }] : [];
  });
}

export interface McpDirectory {
  /** 조건에 맞는 후보. 레지스트리가 꺼졌거나 답하지 않으면 비어 있다. */
  find(wanted: McpWanted): Promise<McpCandidate[]>;
}

/** 공식 MCP 레지스트리의 꼴(`GET /v0.1/servers?search=`). 보내는 것은 말한 이름과 로마자 표기뿐이다. */
export function registryDirectory(settings: McpSettings): McpDirectory {
  const base = settings.registry;
  // 레지스트리 주소는 운영자가 정한다. 시험용 호스트는 두 목록 어느 쪽에 있어도 받는다.
  const fetch = guardedFetch({ allowHosts: new Set([...settings.allowHosts, ...settings.user.allowHosts]), timeoutMs: REGISTRY_TIMEOUT_MS });
  const search = async (query: string): Promise<RegistryServer[]> => {
    const url = new URL('v0.1/servers', base!.endsWith('/') ? base! : `${base}/`);
    url.search = new URLSearchParams({ search: query, version: 'latest', limit: String(REGISTRY_PAGE) }).toString();
    const res = await fetch(url);
    if (!res.ok) throw new Error(`registry ${res.status}`);
    const body = (await res.json()) as { servers?: unknown };
    return Array.isArray(body.servers) ? (body.servers as RegistryServer[]) : [];
  };
  return {
    async find(wanted) {
      if (!base) return [];
      // 도메인으로 찾을 때는 그 이름 부분으로 묻는다(레지스트리의 이름은 거꾸로 적은 도메인이다).
      const queries = [...new Set((wanted.domain ? [wanted.domain.split('.')[0]!] : [wanted.name, wanted.spelling ?? '']).map((q) => q.trim()).filter(Boolean))];
      const pages = await Promise.all(queries.map((q) => search(q).catch((e: Error) => (console.warn('[worker] MCP 레지스트리 조회 실패', { error: e.name }), []))));
      const all = pages.flat().flatMap((entry) => fromEntry(entry, wanted, settings.user.allowHosts));
      // 도메인 이름이 맞는 것을 앞에 둔다.
      const ordered = [...all.filter((c) => c.byDomain), ...all.filter((c) => !c.byDomain)];
      const unique = new Map(ordered.map(({ url, host, source }) => [url, { url, host, source }]));
      return [...unique.values()].slice(0, MAX_FOUND);
    },
  };
}

/** 페이지 글에서 주소로 읽히는 토막. 뒤에 붙은 문장 부호와 한글은 주소가 아니다. */
const PAGE_URL = /https?:\/\/[A-Za-z0-9\-._~:/?#@!$&*+;=%]+/g;
const urlsIn = (text: string): string[] => (text.match(PAGE_URL) ?? []).map((u) => u.replace(/[.:;!?]+$/, ''));

export interface McpReadPage {
  url: string;
  text: string;
}

/**
 * 찾기 작업이 말한 주소 가운데 받을 것(명세 23 §3): 작업이 실제로 읽은 페이지에 글자 그대로 있고, 그 페이지와 주소의
 * 등록 도메인이 같고, 그 도메인 이름에 말한 이름이 들어 있다(도메인으로 찾을 때는 그 도메인이다).
 */
export function verifyFound(asked: readonly string[], pages: readonly McpReadPage[], wanted: McpWanted, allowHosts: ReadonlySet<string>): McpCandidate[] {
  const out = new Map<string, McpCandidate>();
  for (const url of asked.map((u) => u.trim())) {
    const parsed = URL.parse(url);
    if (!parsed) continue;
    const domain = registrableDomain(parsed.hostname);
    if (wanted.domain ? domain !== wanted.domain : !domainHasName(domain, wanted)) continue;
    const page = pages.find((p) => {
      const at = URL.parse(p.url);
      return !!at && registrableDomain(at.hostname) === domain && urlsIn(p.text).includes(url);
    });
    const found = page && candidate(url, new URL(page.url).host, allowHosts);
    if (found) out.set(found.url, found);
  }
  return [...out.values()].slice(0, MAX_FOUND);
}
