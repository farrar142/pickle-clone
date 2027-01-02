// MCP 서버 설정: 운영자가 정한 목록(명세 18 §9)과 사용자가 더한 서버의 설정(명세 19 §4).
import { readFileSync } from 'node:fs';
import type { AuthorizationServerMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';
import { knownServers } from './known.js';

export interface McpServerConfig {
  id: string;
  name: string;
  url: string;
  auth: 'oauth' | 'token' | 'device' | 'none';
  /** 사용자가 더한 서버. 그 사용자의 것이고 요청은 [McpSettings.user] 의 검사를 쓴다. */
  user?: true;
  /** 동적 등록이 없는 서버: 운영자가 등록한 값을 담은 환경 변수 이름. */
  clientIdEnv?: string;
  clientSecretEnv?: string;
  /** 기본 목록의 서버만: 인증 서버를 찾지 않고 쓰는 값과 요청할 범위. 파일에는 적을 수 없다. */
  metadata?: AuthorizationServerMetadata;
  scope?: string;
}

export interface McpSettings {
  servers: McpServerConfig[];
  /** 주소 검사와 https 조건에서 뺄 호스트(`MCP_ALLOW_HOSTS`, 시험용). */
  allowHosts: ReadonlySet<string>;
  env: Record<string, string | undefined>;
  /** 사용자가 더한 서버: 켜짐(`MCP_USER_SERVERS`, `0` 이면 끔)과 주소 검사에서 뺄 호스트(`MCP_USER_ALLOW_HOSTS`). */
  user: { enabled: boolean; allowHosts: ReadonlySet<string> };
  /** 기본 목록에서 짝의 한쪽이 비어 숨긴 항목의 빠진 환경값 이름. */
  missing: string[];
  /** 이름으로 주소를 찾는 MCP 레지스트리(`MCP_REGISTRY_URL`). 빈 값으로 두면 null 이고 레지스트리를 묻지 않는다. */
  registry: string | null;
}

/** 공식 MCP 레지스트리(명세 23 §3). */
export const DEFAULT_REGISTRY_URL = 'https://registry.modelcontextprotocol.io';

const ID = /^[a-z0-9-]{1,16}$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const KEYS = new Set(['id', 'name', 'url', 'auth', 'clientIdEnv', 'clientSecretEnv']);

function parseServers(text: string, allowHosts: ReadonlySet<string>): McpServerConfig[] {
  if (!text.trim()) return [];
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    throw new Error('JSON 이 아니다');
  }
  if (!Array.isArray(list)) throw new Error('배열이어야 한다');
  const ids = new Set<string>();
  return list.map((raw: unknown, i) => {
    const bad = (why: string): never => {
      throw new Error(`${i + 1}번째 서버: ${why}`);
    };
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return bad('객체여야 한다');
    const unknownKey = Object.keys(raw).find((k) => !KEYS.has(k));
    if (unknownKey) return bad(`모르는 항목 ${unknownKey}`);
    const s = raw as Partial<McpServerConfig>;
    if (typeof s.id !== 'string' || !ID.test(s.id)) return bad('id 는 [a-z0-9-] 1~16자다');
    if (ids.has(s.id)) return bad(`id ${s.id} 가 겹친다`);
    ids.add(s.id);
    // 사용자가 더한 서버의 id 앞머리다.
    if (s.id.startsWith('u-')) return bad('u- 로 시작하는 id 는 쓸 수 없다');
    if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > 40) return bad('name 은 1~40자다');
    const url = typeof s.url === 'string' ? URL.parse(s.url) : null;
    if (!url || url.username || url.password) return bad('url 이 주소가 아니다');
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowHosts.has(url.hostname))) return bad('url 은 https 여야 한다');
    if (s.auth !== 'oauth' && s.auth !== 'token') return bad('auth 는 oauth 나 token 이다');
    for (const key of ['clientIdEnv', 'clientSecretEnv'] as const) {
      if (s[key] !== undefined && (typeof s[key] !== 'string' || !ENV_NAME.test(s[key]))) return bad(`${key} 는 환경 변수 이름이다`);
    }
    if (s.clientSecretEnv && !s.clientIdEnv) return bad('clientSecretEnv 만 적을 수 없다');
    return s as McpServerConfig;
  });
}

/**
 * 운영자 파일(`MCP_SERVERS_FILE`)의 목록 뒤에 켜진 기본 항목을 붙인다. 파일이 없거나 비면 기본 항목만이고,
 * 읽지 못하거나 형식이 틀리면 이유를 적어 던진다(서버가 뜨지 않는다).
 */
export function loadMcpSettings(env: Record<string, string | undefined>): McpSettings {
  const hosts = (text: string | undefined) => new Set((text ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean));
  const allowHosts = hosts(env.MCP_ALLOW_HOSTS);
  const user = { enabled: env.MCP_USER_SERVERS?.trim() !== '0', allowHosts: hosts(env.MCP_USER_ALLOW_HOSTS) };
  const file = env.MCP_SERVERS_FILE?.trim();
  let listed: McpServerConfig[] = [];
  try {
    if (file) listed = parseServers(readFileSync(file, 'utf8'), allowHosts);
  } catch (e) {
    throw new Error(`MCP_SERVERS_FILE(${file}) 을 읽지 못했다: ${(e as Error).message}`, { cause: e });
  }
  const known = knownServers(env, new Set(listed.map((s) => s.id)));
  const registry = env.MCP_REGISTRY_URL === undefined ? DEFAULT_REGISTRY_URL : env.MCP_REGISTRY_URL.trim() || null;
  return { servers: [...listed, ...known.servers], missing: known.missing, allowHosts, env, user, registry };
}

/** 서버가 뜰 때 한 번: 값은 적지 않고 빠진 환경값의 이름만 남긴다. */
export function warnMissingMcpEnv({ missing }: McpSettings): void {
  if (missing.length) console.warn('MCP 기본 목록에서 숨긴 항목이 있다. 빠진 환경값:', missing.join(', '));
}
