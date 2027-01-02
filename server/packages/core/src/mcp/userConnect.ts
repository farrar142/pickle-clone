// 사용자가 더한 서버에 연결하기(명세 19 §4): 방식 고르기(없음·device grant·OAuth·토큰)와 저장. 요청은 모두 `MCP_USER_ALLOW_HOSTS` 검사를 쓰는 fetch 로 보낸다.
import { discoverAuthorizationServerMetadata, discoverOAuthProtectedResourceMetadata } from '@modelcontextprotocol/sdk/client/auth.js';
import type { AuthorizationServerMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { and, eq } from 'drizzle-orm';
import { mcpUserServers, type DbExecutor, vaultItems } from '@pickle/db';
import type { MCP_USER_ERRORS } from '@pickle/protocol';
import type { SecretVault, VaultRecord } from '@pickle/vault';
import { listUserTools, withMcpClient, type McpFetch, type McpTool } from './client.js';
import { saveConnection, sealSecret } from './connection.js';
import { McpBlocked } from './fetch.js';
import type { McpClientInfo, McpSecret } from './oauth.js';
import type { McpServerConfig } from './servers.js';

export type McpUserErrorCode = (typeof MCP_USER_ERRORS)[number] | 'mcp_connect_failed' | 'mcp_token_rejected';

export class McpUserError extends Error {
  constructor(readonly code: McpUserErrorCode) {
    super(code);
    this.name = 'McpUserError';
  }
}

/** 서버에 닿지 못한 것과 MCP 가 아닌 것을 가른다. */
function failureOf(e: unknown): McpUserError {
  if (e instanceof McpBlocked) return new McpUserError('mcp_address_blocked');
  const code = (e as { code?: unknown } | null)?.code;
  const name = (e as Error | null)?.name;
  const unreachable = typeof code === 'string' || name === 'AbortError' || name === 'TimeoutError' || (e instanceof McpError && e.code === ErrorCode.RequestTimeout);
  return new McpUserError(unreachable ? 'mcp_unreachable' : 'mcp_not_mcp');
}

/** `initialize` 와 `tools/list`. 토큰이 거절되면 'unauthorized'. */
export async function probe(server: McpServerConfig, token: string, fetch: McpFetch): Promise<McpTool[] | 'unauthorized'> {
  try {
    return await withMcpClient(server, token, fetch, listUserTools);
  } catch (e) {
    if ((e as { code?: unknown }).code === 401 || (e as Error).name === 'UnauthorizedError') return 'unauthorized';
    throw failureOf(e);
  }
}

export interface UserDiscovery {
  metadata: AuthorizationServerMetadata;
  /** device grant 를 시작하는 주소. 있으면 먼저 쓴다. */
  device?: string;
  pkce: boolean;
  /** 서버가 지원한다고 알린 scope. */
  scopes?: string[];
}

const bare = (url: string) => url.replace(/\/+$/, '');

/** 로그인할 수 없는 까닭: OAuth 정보가 아예 없다 · 있지만 동적 등록이나 로그인 방식이 없다. 둘 다 토큰으로 받는다. */
export type McpKeyReason = 'no_oauth' | 'no_register';

/** 인증 서버를 찾는다. 로그인할 수 없으면 그 까닭이다. `resource` 와 `issuer` 가 맞지 않으면 던진다. */
export async function discoverUser(server: McpServerConfig, fetch: McpFetch): Promise<UserDiscovery | McpKeyReason> {
  const blocked = (e: unknown) => {
    if (e instanceof McpBlocked) throw new McpUserError('mcp_address_blocked');
    return undefined;
  };
  const resource = await discoverOAuthProtectedResourceMetadata(server.url, {}, fetch).catch(blocked);
  if (resource?.resource && new URL(resource.resource).origin !== new URL(server.url).origin) throw new McpUserError('mcp_auth_unsupported');
  const issuer = resource?.authorization_servers?.[0] ?? new URL('/', server.url).toString();
  const found = await discoverAuthorizationServerMetadata(issuer, { fetchFn: fetch }).catch(blocked);
  if (!found) return resource ? 'no_register' : 'no_oauth';
  if (bare(found.issuer) !== bare(String(issuer))) throw new McpUserError('mcp_auth_unsupported');
  const extra = found as { device_authorization_endpoint?: unknown; revocation_endpoint?: unknown };
  if (!found.registration_endpoint) return 'no_register';
  const device = typeof extra.device_authorization_endpoint === 'string' ? extra.device_authorization_endpoint : undefined;
  const pkce = !found.code_challenge_methods_supported || found.code_challenge_methods_supported.includes('S256');
  if (!device && !pkce) return 'no_register';
  const metadata = {
    issuer: found.issuer,
    authorization_endpoint: found.authorization_endpoint,
    token_endpoint: found.token_endpoint,
    response_types_supported: found.response_types_supported,
    registration_endpoint: found.registration_endpoint,
    ...(typeof extra.revocation_endpoint === 'string' ? { revocation_endpoint: extra.revocation_endpoint } : {}),
    ...(found.token_endpoint_auth_methods_supported ? { token_endpoint_auth_methods_supported: found.token_endpoint_auth_methods_supported } : {}),
  } as AuthorizationServerMetadata;
  const scopes = [...new Set([...(resource?.scopes_supported ?? []), ...(found.scopes_supported ?? [])])];
  return { metadata, ...(device ? { device } : {}), pkce, ...(scopes.length ? { scopes } : {}) };
}

const MAX_URL = 512;

/** 사용자의 브라우저가 열 주소. https 만, 검사에서 뺀 시험 서버는 http 도 받는다. */
export function browserUrl(server: McpServerConfig, address: string, allowHosts: ReadonlySet<string>): string {
  const url = address.length <= MAX_URL * 4 ? URL.parse(address) : null;
  const http = url?.protocol === 'http:' && allowHosts.has(new URL(server.url).hostname);
  if (!url || url.username || url.password || (url.protocol !== 'https:' && !http)) throw new McpUserError('mcp_auth_unsupported');
  return url.toString();
}

/** 로그인하는 곳이 MCP 서버와 다르면 그 호스트. */
export function otherHost(server: McpServerConfig, address: string): { authHost?: string } {
  const host = new URL(address).host;
  return host === new URL(server.url).host ? {} : { authHost: host };
}

export interface DeviceAuthorization {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  intervalSeconds: number;
  expiresInSeconds: number;
}

const DEVICE_MAX_SECONDS = 15 * 60;
export const pollSeconds = (seconds: unknown): number => Math.min(60, Math.max(5, typeof seconds === 'number' && Number.isFinite(seconds) ? Math.ceil(seconds) : 5));

export async function authorizeDevice(o: { server: McpServerConfig; endpoint: string; client: McpClientInfo; allowHosts: ReadonlySet<string>; fetch: McpFetch }): Promise<DeviceAuthorization> {
  const form = new URLSearchParams({ client_id: o.client.client_id, ...(o.client.client_secret ? { client_secret: o.client.client_secret } : {}), resource: o.server.url });
  const res = await o.fetch(o.endpoint, { method: 'POST', body: form, headers: { accept: 'application/json' } });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !body) throw new McpUserError('mcp_connect_failed');
  const { device_code: deviceCode, user_code: userCode, verification_uri: uri, verification_uri_complete: complete, expires_in: expiresIn, interval } = body;
  if (typeof deviceCode !== 'string' || !deviceCode || deviceCode.length > 4096) throw new McpUserError('mcp_auth_unsupported');
  if (typeof userCode !== 'string' || !/^[A-Za-z0-9 -]{1,32}$/.test(userCode)) throw new McpUserError('mcp_auth_unsupported');
  const pick = typeof complete === 'string' && complete.length <= MAX_URL ? complete : uri;
  if (typeof pick !== 'string' || pick.length > MAX_URL) throw new McpUserError('mcp_auth_unsupported');
  const seconds = typeof expiresIn === 'number' && expiresIn > 0 ? Math.min(expiresIn, DEVICE_MAX_SECONDS) : DEVICE_MAX_SECONDS;
  return { deviceCode, userCode, verificationUri: browserUrl(o.server, pick, o.allowHosts), intervalSeconds: pollSeconds(interval), expiresInSeconds: seconds };
}

export type DevicePoll = { kind: 'token'; secret: McpSecret } | { kind: 'pending' } | { kind: 'slow_down' } | { kind: 'ended' };

export async function pollDevice(o: { server: McpServerConfig; metadata: AuthorizationServerMetadata; client: McpClientInfo; deviceCode: string; fetch: McpFetch; now: number }): Promise<DevicePoll> {
  const form = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: o.deviceCode, client_id: o.client.client_id, ...(o.client.client_secret ? { client_secret: o.client.client_secret } : {}), resource: o.server.url });
  let res: Response;
  try {
    res = await o.fetch(o.metadata.token_endpoint, { method: 'POST', body: form, headers: { accept: 'application/json' } });
  } catch (e) {
    return e instanceof McpBlocked ? { kind: 'ended' } : { kind: 'pending' };
  }
  const body = (await res.json().catch(() => null)) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; error?: unknown } | null;
  if (res.ok && typeof body?.access_token === 'string') {
    const secret: McpSecret = {
      access: body.access_token,
      ...(typeof body.refresh_token === 'string' ? { refresh: body.refresh_token } : {}),
      ...(typeof body.expires_in === 'number' ? { expiresAt: o.now + body.expires_in * 1000 } : {}),
      oauth: { metadata: o.metadata, client: o.client, resource: o.server.url },
    };
    return { kind: 'token', secret };
  }
  if (body?.error === 'slow_down') return { kind: 'slow_down' };
  if (body?.error === 'authorization_pending' || res.status >= 500) return { kind: 'pending' };
  return { kind: 'ended' };
}

/**
 * 토큰을 봉하고 연결을 저장한다. 그 사이 서버나 고른 비밀 정보를 지웠으면 저장하지 않는다.
 * 저장했으면 `replaced` 에 덮인 옛 기록이 있다. `dropped` 는 저장하지 못해 버릴 새 기록이다.
 */
export async function saveUserConnection(
  db: DbExecutor,
  vault: SecretVault,
  o: { userId: string; keyId: string; server: McpServerConfig; secret: McpSecret; tools: McpTool[]; sourceItemId?: string },
): Promise<{ replaced: VaultRecord | null } | { dropped: VaultRecord; sourceGone?: boolean }> {
  const record = await sealSecret(vault, { userId: o.userId, keyId: o.keyId, server: o.server, secret: o.secret, context: `${o.server.name} 연결` });
  return db.transaction(async (tx) => {
    // 비밀 정보를 지우는 쪽과 같은 순서(항목 → 연결)로 잠근다.
    if (o.sourceItemId) {
      const [item] = await tx.select({ id: vaultItems.id }).from(vaultItems).where(and(eq(vaultItems.userId, o.userId), eq(vaultItems.id, o.sourceItemId))).for('key share');
      if (!item) return { dropped: record, sourceGone: true };
    }
    const [row] = await tx.select({ id: mcpUserServers.id }).from(mcpUserServers).where(and(eq(mcpUserServers.userId, o.userId), eq(mcpUserServers.id, o.server.id))).for('update');
    if (!row) return { dropped: record };
    await tx.update(mcpUserServers).set({ auth: o.server.auth }).where(eq(mcpUserServers.id, row.id));
    return { replaced: await saveConnection(tx, { userId: o.userId, serverId: o.server.id, record, tools: o.tools, ...(o.sourceItemId ? { sourceItemId: o.sourceItemId } : {}) }) };
  });
}
