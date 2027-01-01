// 금고가 켜진 서버에서 연결한 계정의 토큰은 금고 노드가 받아 들고, 요청도 노드가 붙여서 보낸다(명세 03 §11).
// 노드는 보내기 전에 접근 기록을 남기고, 남기지 못하면 보내지 않는다. worker 는 토큰을 보지 않는다.
import { and, eq } from 'drizzle-orm';
import { connections } from '@pickle/db';
import type { ConnectSettings, GoogleSettings, MicrosoftSettings, OAuthProvider } from '@pickle/protocol';
import { grantGone, oauthDefinitions, VaultError, type ConnectedVault, type Definitions, type SecretVault, type VaultRecord } from '@pickle/vault';
import type { FeatureDeps } from '../base/feature.js';
import type { AuthedFetch } from './authed.js';
import { ConnectionClosed } from './closed.js';
import { markReconnect } from './reconnect.js';

const TIMEOUT_MS = 20_000;
/** 첨부·파일을 실은 요청. 노드가 한 덩어리 답에 허용하는 가장 긴 시간이다. */
const LARGE_BODY_BYTES = 1024 * 1024;
const LARGE_TIMEOUT_MS = 120_000;

export const GOOGLE_PROVIDER = 'google_workspace';
/** 노드가 교환하는 연결 흐름의 표시. PKCE 를 노드가 들어 흐름 행에 verifier 가 없다. */
export const NODE_FLOW = 'vault-node';

export interface NodeGoogle {
  connected: ConnectedVault;
  definitions: Definitions;
  client: { clientId: string; clientSecret: string; redirectUri: string };
}

/** 이 배포의 구글 연결이 노드를 거치면 그 설정. 금고가 없거나 주소가 노드가 받는 꼴이 아니면 `null`(개발용 가짜 구글). */
export function nodeGoogle(google: GoogleSettings | null, vault: SecretVault | null | undefined): NodeGoogle | null {
  if (!google || !vault?.connected) return null;
  const definitions = oauthDefinitions(
    GOOGLE_PROVIDER,
    {
      authUrl: vault.connected.definedAuthorizeUrl?.(google.authUrl) ?? google.authUrl,
      tokenUrl: google.tokenUrl,
      revokeUrl: google.revokeUrl,
      api: [
        { url: google.gmailUrl, prefixes: ['/gmail/v1/', '/upload/gmail/v1/'] },
        { url: google.calendarUrl, prefixes: ['/'] },
        ...(google.driveUrl ? [{ url: google.driveUrl, prefixes: ['/drive/v3/', '/upload/drive/v3/'] }] : []),
      ],
    },
    { params: ['scope', 'access_type', 'prompt'], idClaims: ['sub', 'email'] },
  );
  return definitions && { connected: vault.connected, definitions, client: { clientId: google.clientId, clientSecret: google.clientSecret, redirectUri: google.redirectUri } };
}

export const MICROSOFT_PROVIDER = 'microsoft_graph';

export function nodeMicrosoft(ms: MicrosoftSettings | null | undefined, vault: SecretVault | null | undefined): NodeGoogle | null {
  if (!ms || !vault?.connected) return null;
  const definitions = oauthDefinitions(
    MICROSOFT_PROVIDER,
    { authUrl: vault.connected.definedAuthorizeUrl?.(ms.authUrl) ?? ms.authUrl, tokenUrl: ms.tokenUrl, revokeUrl: null, api: [{ url: ms.graphUrl, prefixes: ['/me/'] }] },
    { params: ['scope', 'prompt'], idClaims: ['sub', 'email', 'preferred_username'] },
  );
  return definitions && { connected: vault.connected, definitions, client: { clientId: ms.clientId, clientSecret: ms.clientSecret, redirectUri: ms.redirectUri } };
}

export const nodeOAuth = (connect: ConnectSettings, provider: OAuthProvider, vault: SecretVault | null | undefined): NodeGoogle | null =>
  provider === 'google' ? nodeGoogle(connect.google, vault) : nodeMicrosoft(connect.microsoft, vault);

/** 노드의 거절을 연결의 상태로. 나머지는 그대로 던진다. */
export async function closedBy(deps: Pick<FeatureDeps, 'db' | 'redis' | 'push'>, o: { userId: string; connectionId: string }, e: unknown): Promise<never> {
  if (!(e instanceof VaultError)) throw e;
  if (e.code === 'delegation_absent') throw new ConnectionClosed('locked');
  if (e.code === 'record_invalid' || e.code === 'key_mismatch' || grantGone(e)) {
    await markReconnect(deps, o);
    throw new ConnectionClosed('reconnect');
  }
  throw e;
}

/** 노드를 거치는 `AuthedFetch`. access token 이 끝났으면 노드가 갱신하고, 새 기록을 연결에 남긴 뒤 한 번 더 보낸다. */
export function nodeFetch(
  deps: Pick<FeatureDeps, 'db' | 'redis' | 'push'>,
  node: NodeGoogle,
  o: { userId: string; connectionId: string; context: string; record: VaultRecord },
): AuthedFetch {
  let record = o.record;
  return async (url, init = {}) => {
    const call = { userId: o.userId, definitions: node.definitions, context: o.context };
    const body = typeof init.body === 'string' ? Buffer.from(init.body) : init.body instanceof Uint8Array ? init.body : new Uint8Array();
    const send = () => node.connected.forward({ ...call, record, method: init.method ?? 'GET', url: String(url), headers: [...new Headers(init.headers)], body, timeoutMs: body.byteLength > LARGE_BODY_BYTES ? LARGE_TIMEOUT_MS : TIMEOUT_MS });
    try {
      let answer = await send();
      if (answer.status === 401) {
        record = (await node.connected.refresh({ ...call, record, client: node.client })).record;
        await deps.db.update(connections).set({ keyRecord: record }).where(and(eq(connections.id, o.connectionId), eq(connections.userId, o.userId), eq(connections.status, 'connected')));
        answer = await send();
      }
      return new Response([204, 205, 304].includes(answer.status) ? null : new Uint8Array(answer.body), { status: answer.status, headers: answer.headers });
    } catch (e) {
      return closedBy(deps, o, e);
    }
  };
}
