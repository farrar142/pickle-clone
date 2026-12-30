// 사용자의 MCP 연결(명세 18 §9). 토큰은 비밀 보관의 기록 하나에 봉하고, 여는 것은 worker 만 한다(api 는 봉하기만 한다).
import { randomInt } from 'node:crypto';
import { isIP } from 'node:net';
import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { and, eq } from 'drizzle-orm';
import { mcpConnections, vaultKeys, type Db, type DbExecutor } from '@pickle/db';
import { VaultError, type SecretVault, type VaultRecord } from '@pickle/vault';
import type { McpFetch, McpTool } from './client.js';
import { refreshSecret, revokeSecret, type McpSecret } from './oauth.js';
import type { McpServerConfig } from './servers.js';

/** 만료가 이만큼 남으면 미리 갱신한다. */
const EARLY_MS = 60_000;
const NAME_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const recordName = (): string => `CONN_${Array.from({ length: 8 }, () => NAME_CHARS[randomInt(NAME_CHARS.length)]).join('')}`;

/** 기록의 `sites`. IP 나 점이 없는 호스트(시험 서버)는 사이트가 될 수 없어 고정 이름을 쓴다. */
const siteOf = (server: Pick<McpServerConfig, 'url'>): string => {
  const host = new URL(server.url).hostname;
  return host.includes('.') && !isIP(host.replace(/^\[|\]$/g, '')) ? host : 'modelcontextprotocol.io';
};

export type McpClosedReason = 'locked' | 'reconnect' | 'gone' | 'error';

export class McpClosed extends Error {
  constructor(readonly reason: McpClosedReason) {
    super(`mcp connection ${reason}`);
    this.name = 'McpClosed';
  }
}

export async function sealSecret(vault: SecretVault, o: { userId: string; keyId: string; server: McpServerConfig; secret: McpSecret; context: string }): Promise<VaultRecord> {
  const { record } = await vault.store({ userId: o.userId, keyId: o.keyId, name: recordName(), sites: [siteOf(o.server)], value: JSON.stringify(o.secret), context: o.context });
  return record;
}

/** 저장하고, 덮인 옛 기록이 있으면 돌려준다(worker 가 버린다). */
export async function saveConnection(db: DbExecutor, o: { userId: string; serverId: string; record: VaultRecord; tools: McpTool[] }): Promise<VaultRecord | null> {
  return db.transaction(async (tx) => {
    const where = and(eq(mcpConnections.userId, o.userId), eq(mcpConnections.serverId, o.serverId));
    const [before] = await tx.select({ keyRecord: mcpConnections.keyRecord }).from(mcpConnections).where(where).for('update');
    const values = { keyRecord: o.record, tools: o.tools, status: 'connected' as const };
    await tx.insert(mcpConnections).values({ userId: o.userId, serverId: o.serverId, ...values }).onConflictDoUpdate({ target: [mcpConnections.userId, mcpConnections.serverId], set: values });
    return (before?.keyRecord as VaultRecord | undefined) ?? null;
  });
}

async function openSecret(vault: SecretVault, o: { userId: string; record: VaultRecord; server: Pick<McpServerConfig, 'url'>; context: string }): Promise<McpSecret> {
  try {
    const { value } = await vault.release({ userId: o.userId, source: { record: o.record }, field: 'value', origin: `https://${siteOf(o.server)}`, context: o.context });
    return JSON.parse(value) as McpSecret;
  } catch (e) {
    throw new McpClosed(e instanceof VaultError && e.code === 'delegation_absent' ? 'locked' : 'error');
  }
}

const discard = (vault: SecretVault, userId: string, record: VaultRecord, context: string): Promise<unknown> =>
  vault.discard({ userId, keyId: record.key_id, ids: [record.id], context });

export interface McpAccessDeps {
  db: Db;
  vault?: SecretVault;
  now: () => Date;
}

/**
 * 연결의 access token 을 연다(worker). 만료가 가깝거나 [force] 면 갱신해 새로 봉한다.
 * 갱신이 안 되거나 암호화 키가 바뀌었으면 「다시 연결」로 바꾸고 던진다.
 */
export async function openMcpAccess(deps: McpAccessDeps, o: { userId: string; server: McpServerConfig; fetch: McpFetch; context: string; force?: boolean }): Promise<string> {
  const { vault } = deps;
  if (!vault) throw new McpClosed('error');
  const where = and(eq(mcpConnections.userId, o.userId), eq(mcpConnections.serverId, o.server.id));
  // 갱신 토큰이 한 번만 쓰이는 서버가 있어 연결 행을 잠그고 갱신한다.
  const result = await deps.db.transaction(async (tx): Promise<{ token: string } | { closed: McpClosedReason }> => {
    const [row] = await tx.select().from(mcpConnections).where(where).for('update');
    if (!row?.keyRecord) return { closed: 'gone' };
    if (row.status === 'reconnect') return { closed: 'reconnect' };
    const record = row.keyRecord as VaultRecord;
    const reconnect = async () => {
      await tx.update(mcpConnections).set({ status: 'reconnect' }).where(where);
      return { closed: 'reconnect' as const };
    };
    const [key] = await tx.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, o.userId)).limit(1);
    if (key?.keyId !== record.key_id) return reconnect();
    const secret = await openSecret(vault, { userId: o.userId, record, server: o.server, context: o.context });
    const stale = secret.expiresAt !== undefined && secret.expiresAt - EARLY_MS <= deps.now().getTime();
    if (!stale && !o.force) return { token: secret.access };
    if (!secret.refresh || !secret.oauth) return reconnect();
    let next: McpSecret;
    try {
      next = await refreshSecret({ ...secret, refresh: secret.refresh, oauth: secret.oauth }, o.fetch, deps.now().getTime());
    } catch (e) {
      return e instanceof InvalidGrantError ? reconnect() : { closed: 'error' };
    }
    // 새 갱신 토큰을 주지 않는 서버는 옛 것을 계속 쓴다.
    const sealed = await sealSecret(vault, { userId: o.userId, keyId: key.keyId, server: o.server, secret: { refresh: secret.refresh, ...next }, context: o.context });
    await tx.update(mcpConnections).set({ keyRecord: sealed }).where(where);
    await discard(vault, o.userId, record, o.context).catch(() => {});
    return { token: next.access };
  });
  if ('closed' in result) throw new McpClosed(result.closed);
  return result.token;
}

/**
 * 버리는 기록을 정리한다(worker). [revoke] 면 서버에 철회를 먼저 부른다. 철회에 실패해도 기록은 버리고 던진다.
 * 접근이 꺼져 있으면 `McpClosed('locked')`.
 */
export async function releaseRecord(
  vault: SecretVault,
  o: { userId: string; record: VaultRecord; server: McpServerConfig | undefined; fetch: McpFetch; revoke: boolean; context: string },
): Promise<void> {
  try {
    if (o.revoke && o.server) await revokeSecret(await openSecret(vault, { userId: o.userId, record: o.record, server: o.server, context: o.context }), o.fetch);
  } finally {
    await discard(vault, o.userId, o.record, o.context).catch(() => {});
  }
}
