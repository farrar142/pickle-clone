// MCP 서버 설정: 운영자가 정한 목록(명세 18 §9)과 사용자가 더한 서버의 설정(명세 19 §4).
import { readFileSync } from 'node:fs';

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
}

export interface McpSettings {
  servers: McpServerConfig[];
  /** 주소 검사와 https 조건에서 뺄 호스트(`MCP_ALLOW_HOSTS`, 시험용). */
  allowHosts: ReadonlySet<string>;
  env: Record<string, string | undefined>;
  /** 사용자가 더한 서버: 켜짐(`MCP_USER_SERVERS`, `0` 이면 끔)과 주소 검사에서 뺄 호스트(`MCP_USER_ALLOW_HOSTS`). */
  user: { enabled: boolean; allowHosts: ReadonlySet<string> };
}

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

/** `MCP_SERVERS_FILE` 이 없거나 빈 파일이면 빈 목록. 읽지 못하거나 형식이 틀리면 이유를 적어 던진다(서버가 뜨지 않는다). */
export function loadMcpSettings(env: Record<string, string | undefined>): McpSettings {
  const hosts = (text: string | undefined) => new Set((text ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean));
  const allowHosts = hosts(env.MCP_ALLOW_HOSTS);
  const user = { enabled: env.MCP_USER_SERVERS?.trim() !== '0', allowHosts: hosts(env.MCP_USER_ALLOW_HOSTS) };
  const file = env.MCP_SERVERS_FILE?.trim();
  if (!file) return { servers: [], allowHosts, env, user };
  try {
    return { servers: parseServers(readFileSync(file, 'utf8'), allowHosts), allowHosts, env, user };
  } catch (e) {
    throw new Error(`MCP_SERVERS_FILE(${file}) 을 읽지 못했다: ${(e as Error).message}`, { cause: e });
  }
}
