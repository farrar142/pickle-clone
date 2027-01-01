// 금고가 켜진 서버에서 OAuth 로 붙는 MCP 앱은 노드가 토큰을 들고 요청을 보낸다(명세 03 §11).
// 앱마다 정의 하나를 만들어 준다. 노드가 받는 주소(포트 없는 https)가 아니거나 우리 정의를 받지 않는 노드면 쓰지 않는다.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, eq } from 'drizzle-orm';
import { mcpConnections, vaultKeys } from '@pickle/db';
import { grantGone, oauthDefinitions, sentNothing, VaultError, type ConnectedVault, type Definitions, type SecretVault, type VaultRecord } from '@pickle/vault';
import type { McpFetch } from './client.js';
import { McpClosed } from './closed.js';
import type { McpAccessDeps } from './connection.js';
import { checkAddress, McpBlocked, MCP_TIMEOUT_MS, type GuardOptions } from './fetch.js';
import type { McpOAuth } from './oauth.js';
import type { McpServerConfig } from './servers.js';

export const MCP_NODE_PROVIDER = 'mcp_app';

/** 노드 기록에 우리가 다시 부를 때 쓰는 값을 붙여 둔다. 노드에는 떼고 보낸다. */
export type NodeMcpRecord = VaultRecord & {
  mcp: { definitions: string; clientId: string; clientSecret?: string; refresh: boolean };
};

/** 노드에서 동의를 시작할 때 함께 보내는 값. */
export const nodeBeginParams = (server: Pick<McpServerConfig, 'scope'>): Record<string, string> => (server.scope ? { scope: server.scope } : {});

export function mcpDefinitions(server: Pick<McpServerConfig, 'url' | 'scope'>, oauth: Pick<McpOAuth, 'metadata' | 'client' | 'resource'>, node?: ConnectedVault): Definitions | null {
  const { metadata, client, resource } = oauth;
  // 노드는 클라이언트 비밀을 본문으로만 보낸다. 그것을 받지 않는 서비스(X)는 토큰을 봉해 두는 방식으로 간다.
  const methods = metadata.token_endpoint_auth_methods_supported;
  if (client.client_secret && methods && !methods.includes('client_secret_post')) return null;
  const revokeUrl = (metadata as { revocation_endpoint?: string }).revocation_endpoint ?? null;
  return oauthDefinitions(
    MCP_NODE_PROVIDER,
    { authUrl: node?.definedAuthorizeUrl?.(metadata.authorization_endpoint) ?? metadata.authorization_endpoint, tokenUrl: metadata.token_endpoint, revokeUrl, api: [{ url: server.url }] },
    { secretless: !client.client_secret, params: Object.keys(nodeBeginParams(server)), fixed: resource ? [['resource', resource]] : [] },
  );
}

const definitionsOf = (encoded: string): Definitions => {
  const bytes = Buffer.from(encoded, 'base64');
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
};

function parts(record: NodeMcpRecord, server: McpServerConfig | undefined, env: McpAccessDeps['env']) {
  const { mcp, ...plain } = record;
  const fromEnv = server?.clientSecretEnv ? env?.[server.clientSecretEnv]?.trim() : undefined;
  return { record: plain, definitions: definitionsOf(mcp.definitions), client: { clientId: mcp.clientId, clientSecret: mcp.clientSecret ?? fromEnv ?? '' } };
}

export async function revokeNodeRecord(
  vault: SecretVault,
  o: { userId: string; record: NodeMcpRecord; server: McpServerConfig | undefined; context: string; env?: McpAccessDeps['env'] },
): Promise<void> {
  if (!vault.connected) return;
  try {
    await vault.connected.revoke({ userId: o.userId, context: o.context, ...parts(o.record, o.server, o.env) });
  } catch (e) {
    if (e instanceof VaultError && e.code === 'delegation_absent') throw new McpClosed('locked');
    throw e;
  }
}

/** 노드를 거치는 `McpFetch`. 주소 검사를 한 뒤에 보내고, 401 이면 노드가 갱신해 한 번 더 보낸다. */
export async function nodeMcpFetch(
  deps: McpAccessDeps,
  row: typeof mcpConnections.$inferSelect,
  o: { userId: string; server: McpServerConfig; guard: GuardOptions; context: string },
): Promise<McpFetch> {
  const vault = deps.vault!;
  const node: ConnectedVault = vault.connected!;
  const where = and(eq(mcpConnections.userId, o.userId), eq(mcpConnections.serverId, o.server.id));
  const reconnect = async (): Promise<never> => {
    await deps.db.update(mcpConnections).set({ status: 'reconnect' }).where(where);
    throw new McpClosed('reconnect');
  };
  if (row.status === 'reconnect') throw new McpClosed('reconnect');
  let record = row.keyRecord as NodeMcpRecord;
  const [key] = await deps.db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, o.userId)).limit(1);
  if (key?.keyId !== record.key_id) return reconnect();
  const held = await vault.query({ userId: o.userId, keyIds: [record.key_id] }).catch(() => null);
  if (!held) throw new McpClosed('error');
  if (!held.delegations.some((d) => d.present)) throw new McpClosed('locked');
  const closed = async (e: unknown): Promise<never> => {
    if (!(e instanceof VaultError)) throw e;
    if (e.code === 'delegation_absent') throw new McpClosed('locked');
    if (e.code === 'record_invalid' || e.code === 'key_mismatch' || grantGone(e)) return reconnect();
    throw new McpClosed('error');
  };

  // 갱신 토큰이 한 번만 쓰이는 서버가 있어 연결 행을 잠그고 갱신한다. 그사이 남이 갱신했으면 그 기록을 쓴다.
  const renew = (stale: NodeMcpRecord): Promise<NodeMcpRecord> =>
    deps.db.transaction(async (tx) => {
      const [now] = await tx.select().from(mcpConnections).where(where).for('update');
      if (!now?.keyRecord) throw new McpClosed('gone');
      if (now.status === 'reconnect') throw new McpClosed('reconnect');
      const current = now.keyRecord as NodeMcpRecord;
      if (!isDeepStrictEqual(current, stale)) return current;
      const next = await node.refresh({ userId: o.userId, context: o.context, ...parts(current, o.server, deps.env) });
      const renewed = { ...next.record, mcp: current.mcp };
      await tx.update(mcpConnections).set({ keyRecord: renewed }).where(where);
      return renewed;
    });

  return async (input, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    // 서버가 먼저 말하는 열린 스트림은 받지 않는다(노드는 답 하나를 통째로 돌려준다).
    if (method === 'GET') return new Response(null, { status: 405 });
    await checkAddress(input, o.guard);
    const headers = new Headers(init.headers);
    headers.delete('authorization');
    const body = init.body == null ? new Uint8Array() : Buffer.from(String(init.body));
    // 노드가 나가기 전에 거절한 것만 닫힌 연결로 옮긴다. 그 밖에는 닿았는지 몰라 그대로 올린다.
    const refused = (e: unknown): boolean =>
      sentNothing(e) || (e instanceof VaultError && !e.used && (e.code === 'delegation_absent' || e.code === 'record_invalid' || e.code === 'key_mismatch' || grantGone(e)));
    const send = async () => {
      const { record: plain, definitions } = parts(record, o.server, deps.env);
      try {
        return await node.forward({ userId: o.userId, definitions, record: plain, method, url: String(input), headers: [...headers], body, timeoutMs: MCP_TIMEOUT_MS, context: o.context });
      } catch (e) {
        if (!refused(e)) throw e;
        return closed(e);
      }
    };
    let answer = await send();
    if (answer.status === 401) {
      if (!record.mcp.refresh) return await reconnect();
      record = await renew(record).catch(closed);
      answer = await send();
    }
    // 옮겨 가라는 답은 따르지 않는다: 허용한 주소가 아니면 노드도 보내지 않는다.
    if (answer.status >= 300 && answer.status < 400) throw new McpBlocked('redirect');
    return new Response([204, 205].includes(answer.status) ? null : new Uint8Array(answer.body), { status: answer.status, headers: answer.headers });
  };
}
