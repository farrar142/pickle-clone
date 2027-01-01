// MCP 서버의 OAuth(명세 18 §9): 찾기, 동적 등록, 교환, 갱신, 철회. 토큰과 코드는 로그에 남기지 않는다.
import { discoverAuthorizationServerMetadata, discoverOAuthProtectedResourceMetadata, exchangeAuthorization, refreshAuthorization, registerClient, startAuthorization } from '@modelcontextprotocol/sdk/client/auth.js';
import type { AuthorizationServerMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';
import { eq } from 'drizzle-orm';
import { mcpClients, type Db } from '@pickle/db';
import type { McpFetch } from './client.js';
import type { McpServerConfig, McpSettings } from './servers.js';

export interface McpClientInfo {
  client_id: string;
  client_secret?: string;
}

/** 갱신과 철회에 다시 쓰는 값. 토큰과 함께 봉한다. */
export interface McpOAuth {
  metadata: AuthorizationServerMetadata;
  client: McpClientInfo;
  resource?: string;
}

export interface McpSecret {
  access: string;
  refresh?: string;
  /** epoch ms. 서버가 알리지 않으면 없다. */
  expiresAt?: number;
  oauth?: McpOAuth;
  /** 노드가 들 수 없어 봉해 둔 것. 이 표시가 없는 노드 대상 OAuth 연결은 다시 연결하게 한다. */
  sealed?: true;
}

export async function discover(server: McpServerConfig, fetch: McpFetch): Promise<{ metadata: AuthorizationServerMetadata; resource?: string }> {
  if (server.metadata) return { metadata: server.metadata };
  const resourceMetadata = await discoverOAuthProtectedResourceMetadata(server.url, {}, fetch).catch(() => undefined);
  const authorizationServer = resourceMetadata?.authorization_servers?.[0] ?? new URL('/', server.url).toString();
  const found = await discoverAuthorizationServerMetadata(authorizationServer, { fetchFn: fetch });
  if (!found) throw new Error('mcp: 인증 서버를 찾지 못했다');
  if (found.code_challenge_methods_supported && !found.code_challenge_methods_supported.includes('S256')) throw new Error('mcp: PKCE 를 지원하지 않는다');
  const metadata = {
    issuer: found.issuer,
    authorization_endpoint: found.authorization_endpoint,
    token_endpoint: found.token_endpoint,
    response_types_supported: found.response_types_supported,
    ...(found.registration_endpoint ? { registration_endpoint: found.registration_endpoint } : {}),
    ...('revocation_endpoint' in found && found.revocation_endpoint ? { revocation_endpoint: found.revocation_endpoint } : {}),
    ...(found.token_endpoint_auth_methods_supported ? { token_endpoint_auth_methods_supported: found.token_endpoint_auth_methods_supported } : {}),
  } as AuthorizationServerMetadata;
  return { metadata, ...(resourceMetadata?.resource ? { resource: resourceMetadata.resource } : {}) };
}

/** 운영자가 등록한 값이 있으면 그것, 없으면 동적 등록한 값(서버마다 한 번). */
export async function clientFor(
  o: { db: Db; settings: McpSettings; server: McpServerConfig; metadata: AuthorizationServerMetadata; redirectUri: string; fetch: McpFetch; grantTypes?: string[] },
): Promise<McpClientInfo> {
  const { server, settings } = o;
  if (server.clientIdEnv) {
    const id = settings.env[server.clientIdEnv]?.trim();
    const secret = server.clientSecretEnv ? settings.env[server.clientSecretEnv]?.trim() : undefined;
    if (!id || (server.clientSecretEnv && !secret)) throw new Error(`mcp: ${server.id} 의 등록 값 환경 변수가 비었다`);
    return { client_id: id, ...(secret ? { client_secret: secret } : {}) };
  }
  const [row] = await o.db.select().from(mcpClients).where(eq(mcpClients.serverId, server.id)).limit(1);
  const saved = row?.registration as (McpClientInfo & { redirectUri: string; issuer: string }) | undefined;
  if (saved && saved.redirectUri === o.redirectUri && saved.issuer === o.metadata.issuer) {
    return { client_id: saved.client_id, ...(saved.client_secret ? { client_secret: saved.client_secret } : {}) };
  }
  const made = await registerClient(o.metadata.issuer, {
    metadata: o.metadata,
    clientMetadata: { client_name: 'pickle', redirect_uris: [o.redirectUri], grant_types: o.grantTypes ?? ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
    fetchFn: o.fetch,
  });
  const client = { client_id: made.client_id, ...(made.client_secret ? { client_secret: made.client_secret } : {}) };
  const registration = { ...client, redirectUri: o.redirectUri, issuer: o.metadata.issuer };
  await o.db.insert(mcpClients).values({ serverId: server.id, registration }).onConflictDoUpdate({ target: mcpClients.serverId, set: { registration } });
  return client;
}

export async function authorizationUrl(o: McpOAuth & { redirectUri: string; state: string; scope?: string }): Promise<{ url: string; codeVerifier: string }> {
  const { authorizationUrl: url, codeVerifier } = await startAuthorization(o.metadata.issuer, {
    metadata: o.metadata,
    clientInformation: o.client,
    redirectUrl: o.redirectUri,
    state: o.state,
    ...(o.scope ? { scope: o.scope } : {}),
    ...(o.resource ? { resource: new URL(o.resource) } : {}),
  });
  return { url: url.toString(), codeVerifier };
}

const secretOf = (oauth: McpOAuth, tokens: { access_token: string; refresh_token?: string; expires_in?: number }, now: number): McpSecret => ({
  access: tokens.access_token,
  ...(tokens.refresh_token ? { refresh: tokens.refresh_token } : {}),
  ...(tokens.expires_in ? { expiresAt: now + tokens.expires_in * 1000 } : {}),
  oauth,
});

export async function exchangeCode(o: McpOAuth & { code: string; codeVerifier: string; redirectUri: string; fetch: McpFetch; now: number }): Promise<McpSecret> {
  const oauth: McpOAuth = { metadata: o.metadata, client: o.client, ...(o.resource ? { resource: o.resource } : {}) };
  const tokens = await exchangeAuthorization(o.metadata.issuer, {
    metadata: o.metadata,
    clientInformation: o.client,
    authorizationCode: o.code,
    codeVerifier: o.codeVerifier,
    redirectUri: o.redirectUri,
    ...(o.resource ? { resource: new URL(o.resource) } : {}),
    fetchFn: o.fetch,
  });
  return secretOf(oauth, tokens, o.now);
}

export async function refreshSecret(secret: McpSecret & { refresh: string; oauth: McpOAuth }, fetch: McpFetch, now: number): Promise<McpSecret> {
  const { oauth } = secret;
  const tokens = await refreshAuthorization(oauth.metadata.issuer, {
    metadata: oauth.metadata,
    clientInformation: oauth.client,
    refreshToken: secret.refresh,
    ...(oauth.resource ? { resource: new URL(oauth.resource) } : {}),
    fetchFn: fetch,
  });
  return secretOf(oauth, tokens, now);
}

/** 서버가 철회 주소를 알리지 않으면 아무것도 하지 않는다. 거절되면 던진다. */
export async function revokeSecret(secret: McpSecret, fetch: McpFetch): Promise<void> {
  const endpoint = (secret.oauth?.metadata as { revocation_endpoint?: string } | undefined)?.revocation_endpoint;
  if (!endpoint || !secret.oauth) return;
  const { client } = secret.oauth;
  const form = new URLSearchParams({ token: secret.refresh ?? secret.access, client_id: client.client_id, ...(client.client_secret ? { client_secret: client.client_secret } : {}) });
  const res = await fetch(endpoint, { method: 'POST', body: form });
  await res.body?.cancel();
  if (!res.ok) throw new Error(`mcp revoke ${res.status}`);
}
