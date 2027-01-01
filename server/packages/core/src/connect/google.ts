// 구글·Microsoft OAuth 의 worker 쪽: 코드 교환·회수와 연결의 access token 열기(명세 06 §7·§12). 토큰은 로그에 남기지 않는다.
import { randomInt } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { connections, vaultKeys } from '@pickle/db';
import { isOAuthProvider, type ConnectSettings, type OAuthProvider } from '@pickle/protocol';
import { VaultError, type VaultRecord } from '@pickle/vault';
import type { FeatureDeps } from '../base/feature.js';
import { bearerFetch, type AuthedFetch } from './authed.js';
import { ConnectionClosed } from './closed.js';
import { nodeFetch, nodeOAuth } from './node.js';
import { markReconnect } from './reconnect.js';

/** 보관 기록의 이름. */
const NAME_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
export const recordName = (): string => `CONN_${Array.from({ length: 8 }, () => NAME_CHARS[randomInt(NAME_CHARS.length)]).join('')}`;

export const GOOGLE_SITE = 'googleapis.com';
export const MICROSOFT_SITE = 'graph.microsoft.com';
export const OAUTH_SITES: Record<OAuthProvider, string> = { google: GOOGLE_SITE, microsoft: MICROSOFT_SITE };

export interface OAuthApp {
  clientId: string;
  clientSecret: string;
  authUrl: string;
  tokenUrl: string;
  /** Microsoft 는 회수 주소가 없다. */
  revokeUrl?: string;
  redirectUri: string;
}

/** 그 서비스의 앱 등록 값. 설정이 없으면 null. */
export const oauthApp = (connect: ConnectSettings, provider: OAuthProvider): OAuthApp | null => (provider === 'google' ? connect.google : (connect.microsoft ?? null));
const TIMEOUT_MS = 20_000;

/** 제공자가 거절했거나 닿지 않았다. `code` 는 OAuth 의 `error` 값이나 상태 코드뿐이다. */
export class OAuthError extends Error {
  constructor(readonly code: string) {
    super(`oauth ${code}`);
    this.name = 'OAuthError';
  }
}

export interface TokenAnswer {
  accessToken: string;
  refreshToken: string | null;
  scopes: string[];
  idToken: string | null;
}

async function post(url: string, form: Record<string, string>): Promise<Response> {
  try {
    return await fetch(url, { method: 'POST', body: new URLSearchParams(form), redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new OAuthError('unreachable');
  }
}

/** 실패의 종류와 상태 코드만 남긴다(0 은 닿지 않음). 토큰·주소·응답 본문은 싣지 않는다. */
const failed = (what: 'authorization_code' | 'refresh_token' | 'revoke', status: number, code?: unknown) =>
  console.warn('[worker] 토큰 요청 실패', { what, status, ...(typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? { code } : {}) });

async function token(app: OAuthApp, form: Record<string, string> & { grant_type: 'authorization_code' | 'refresh_token' }): Promise<TokenAnswer> {
  const res = await post(app.tokenUrl, { client_id: app.clientId, client_secret: app.clientSecret, ...form }).catch((e: unknown) => {
    failed(form.grant_type, 0);
    throw e;
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: unknown; refresh_token?: unknown; scope?: unknown; id_token?: unknown; error?: unknown };
  if (!res.ok || typeof body.access_token !== 'string') {
    failed(form.grant_type, res.status, body.error);
    throw new OAuthError(typeof body.error === 'string' ? body.error : String(res.status));
  }
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : null,
    scopes: typeof body.scope === 'string' ? body.scope.split(' ') : [],
    idToken: typeof body.id_token === 'string' ? body.id_token : null,
  };
}

export const exchangeCode = (app: OAuthApp, code: string, codeVerifier: string): Promise<TokenAnswer> =>
  token(app, { grant_type: 'authorization_code', code, code_verifier: codeVerifier, redirect_uri: app.redirectUri });

/** 회수했으면 true. 실패는 던지지 않는다. */
export async function revokeToken(app: OAuthApp, value: string): Promise<boolean> {
  if (!app.revokeUrl) return false;
  return post(app.revokeUrl, { token: value }).then(
    (r) => {
      if (!r.ok) failed('revoke', r.status);
      return r.ok;
    },
    () => {
      failed('revoke', 0);
      return false;
    },
  );
}

/** Microsoft 의 ID 토큰에는 `email` 이 없을 수 있어 로그인 이름을 쓴다. */
export function accountFrom(claims: { sub?: unknown; email?: unknown; preferred_username?: unknown } | undefined): { sub: string; email: string } | null {
  const email = claims?.email ?? claims?.preferred_username;
  return typeof claims?.sub === 'string' && typeof email === 'string' ? { sub: claims.sub, email } : null;
}

/** 토큰 끝점에서 TLS 로 바로 받은 것이라 서명은 보지 않는다(OpenID Connect Core 의 ID 토큰 검증). */
export function accountOf(idToken: string | null): { sub: string; email: string } | null {
  try {
    return accountFrom(JSON.parse(Buffer.from(idToken!.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>);
  } catch {
    return null;
  }
}

export { ConnectionClosed };

type OpenDeps = Pick<FeatureDeps, 'db' | 'redis' | 'push' | 'connect' | 'vault'>;

/** 저장한 refresh token 을 비밀 보관에서 연다. 소유를 다시 확인한다. */
export async function openRefreshToken(deps: Pick<OpenDeps, 'vault'>, row: { userId: string; keyRecord: unknown }, context: string, site: string = GOOGLE_SITE): Promise<string> {
  if (!deps.vault || !row.keyRecord) throw new ConnectionClosed('error');
  try {
    const { value } = await deps.vault.release({ userId: row.userId, source: { record: row.keyRecord as VaultRecord }, field: 'value', origin: `https://${site}`, context });
    return value;
  } catch (e) {
    throw new ConnectionClosed(e instanceof VaultError && e.code === 'delegation_absent' ? 'locked' : 'error');
  }
}

/**
 * 저장한 연결의 토큰을 제공자에게 돌려준다. 회수했으면 true, 못 했으면 false.
 * 접근이 꺼져 열 수 없으면 `ConnectionClosed('locked')`.
 */
export async function revokeGoogle(deps: Pick<OpenDeps, 'vault' | 'connect'>, row: { userId: string; keyRecord: unknown }, context: string): Promise<boolean> {
  const google = deps.connect.google;
  if (!google || !row.keyRecord) return false;
  const record = row.keyRecord as VaultRecord;
  if (record.kind !== 'oauth') return revokeToken(google, await openRefreshToken(deps, row, context));
  const node = nodeOAuth(deps.connect, 'google', deps.vault);
  if (!node) return false;
  try {
    await node.connected.revoke({ userId: row.userId, definitions: node.definitions, context, record, client: node.client });
    return true;
  } catch (e) {
    if (e instanceof VaultError && e.code === 'delegation_absent') throw new ConnectionClosed('locked');
    failed('revoke', 0);
    return false;
  }
}

/** 쓸 수 있는 연결의 행. 소유, 상태, 암호화 키를 다시 본다. */
async function openRow(deps: OpenDeps, o: { userId: string; connectionId: string }) {
  const [row] = await deps.db.select().from(connections).where(and(eq(connections.id, o.connectionId), eq(connections.userId, o.userId))).limit(1);
  const provider = row?.provider;
  if (!row || !provider || !isOAuthProvider(provider) || row.status === 'disconnecting') throw new ConnectionClosed('gone');
  if (row.status === 'reconnect') throw new ConnectionClosed('reconnect');
  const app = oauthApp(deps.connect, provider);
  if (!app) throw new ConnectionClosed('error');
  const [key] = await deps.db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, o.userId)).limit(1);
  if (key?.keyId !== (row.keyRecord as VaultRecord | null)?.key_id) {
    await markReconnect(deps, o);
    throw new ConnectionClosed('reconnect');
  }
  return { row, provider, app, keyId: key!.keyId };
}

/** 다른 방식으로 저장한 연결은 옮기지 않고 다시 연결하게 한다. */
async function otherKind(deps: OpenDeps, o: { userId: string; connectionId: string }): Promise<never> {
  await markReconnect(deps, o);
  throw new ConnectionClosed('reconnect');
}

/** Microsoft 는 갱신할 때마다 새 refresh token 을 준다. 옛것은 기한이 있어 새것을 봉해 둔다. */
async function reseal(deps: OpenDeps, o: { userId: string; connectionId: string }, keyId: string, value: string): Promise<void> {
  try {
    const stored = await deps.vault!.store({ userId: o.userId, keyId, name: recordName(), sites: [MICROSOFT_SITE], value, context: '연결 갱신' });
    await deps.db.update(connections).set({ keyRecord: stored.record }).where(and(eq(connections.id, o.connectionId), eq(connections.userId, o.userId), eq(connections.status, 'connected')));
  } catch {
    console.warn('[worker] 새 연결 정보를 남기지 못함', { connectionId: o.connectionId });
  }
}

async function accessOf(deps: OpenDeps, o: { userId: string; connectionId: string; context: string }, opened: Awaited<ReturnType<typeof openRow>>): Promise<string> {
  const { row, provider, app, keyId } = opened;
  const record = row.keyRecord as VaultRecord;
  if (record.kind === 'oauth') return otherKind(deps, o);
  const refresh = await openRefreshToken(deps, row, o.context, OAUTH_SITES[provider]);
  try {
    const answer = await token(app, { grant_type: 'refresh_token', refresh_token: refresh });
    if (provider === 'microsoft' && answer.refreshToken && answer.refreshToken !== refresh) await reseal(deps, o, keyId, answer.refreshToken);
    return answer.accessToken;
  } catch (e) {
    if (e instanceof OAuthError && e.code === 'invalid_grant') {
      await markReconnect(deps, o);
      throw new ConnectionClosed('reconnect');
    }
    throw new ConnectionClosed('error');
  }
}

/**
 * 연결의 access token 을 연다. 일 하나(묶음·look_up·실행)를 시작할 때 한 번 부르고 메모리에만 둔다.
 * `invalid_grant` 와 바뀐 암호화 키는 「다시 연결 필요」로 바꾸고 던진다.
 */
export async function openOAuthAccess(deps: OpenDeps, o: { userId: string; connectionId: string; context: string }): Promise<string> {
  return accessOf(deps, o, await openRow(deps, o));
}

/**
 * 연결의 자격으로 보내는 요청 함수. 일 하나 동안 쓴다.
 * 노드를 거치는 배포에서는 접근이 켜져 있는지만 보고, 토큰은 노드에 둔 채 보낸다.
 */
export async function openOAuth(deps: OpenDeps, o: { userId: string; connectionId: string; context: string }): Promise<AuthedFetch> {
  const opened = await openRow(deps, o);
  const node = nodeOAuth(deps.connect, opened.provider, deps.vault);
  if (!node) return bearerFetch(await accessOf(deps, o, opened));
  const record = opened.row.keyRecord as VaultRecord;
  if (record.kind !== 'oauth') return otherKind(deps, o);
  const held = await deps.vault!.query({ userId: o.userId, keyIds: [opened.keyId] }).catch(() => null);
  if (!held) throw new ConnectionClosed('error');
  if (!held.delegations.some((d) => d.present)) throw new ConnectionClosed('locked');
  return nodeFetch(deps, node, { ...o, record });
}
