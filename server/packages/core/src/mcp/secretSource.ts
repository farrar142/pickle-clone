// 저장한 비밀 정보로 하는 MCP 연결(명세 23 §5). 값은 worker 만 연다. 평문은 확인과 봉인에만 쓰고 남기지 않는다.
import { and, eq, isNotNull } from 'drizzle-orm';
import { underSite } from '@pickle/computer';
import { mcpConnections, pendingActions, vaultItems, vaultKeys, type DbExecutor } from '@pickle/db';
import { publishEnvelope } from '@pickle/events';
import type { ConnectJob } from '@pickle/queues';
import { itemBindBytes, VaultError, verifyVaultSignature, type VaultRecord } from '@pickle/vault';
import type { FeatureDeps } from '../base/feature.js';
import { patchMcpCardTx, type McpAddPayload } from './addCard.js';
import { connectMcpKey, featureAttachDeps, mcpFailure } from './attach.js';
import type { McpFetch } from './client.js';
import { failureReason } from './say.js';
import type { McpSettings } from './servers.js';
import { dropUnconnected, findUserServer } from './userServers.js';

/** 쓸 수 있는 비밀 정보: 「특정 사이트에서만 사용」을 껐거나, 적어 둔 사이트가 MCP 호스트와 같거나 그 상위다. */
export const secretFits = (sites: string[] | null, url: string): boolean => !sites?.length || underSite(new URL(url).hostname, sites);

/** 헤더에 실을 수 있는 키. 다른 값은 보내지 않는다(요청 오류의 글에 값이 실린다). */
const HEADER_SAFE = /^[\x21-\x7e]{1,4096}$/;

export const CHECKING_KEY_TEXT = '저장한 비밀 정보를 확인하고 있어요';

/**
 * 비밀 정보를 지우기 전에, 그것으로 한 연결의 기록을 버리고 「다시 연결」로 둔다. [itemId] 가 없으면 모든 항목이다.
 * 지우는 트랜잭션 안에서 부른다. 돌려준 기록은 커밋 뒤에 버린다. 연결 행과 공유 설정은 남는다.
 */
export async function forgetSecretSource(tx: DbExecutor, userId: string, itemId?: string): Promise<Array<{ serverId: string; record: VaultRecord }>> {
  // 연결을 저장하는 쪽과 같은 순서(항목 → 연결)로 잠근다.
  await tx.select({ id: vaultItems.id }).from(vaultItems).where(and(eq(vaultItems.userId, userId), itemId ? eq(vaultItems.id, itemId) : undefined)).for('update');
  const where = and(eq(mcpConnections.userId, userId), itemId ? eq(mcpConnections.sourceItemId, itemId) : isNotNull(mcpConnections.sourceItemId));
  const rows = await tx.select({ serverId: mcpConnections.serverId, keyRecord: mcpConnections.keyRecord }).from(mcpConnections).where(where).for('update');
  if (rows.length === 0) return [];
  await tx.update(mcpConnections).set({ keyRecord: null, status: 'reconnect', sourceItemId: null }).where(where);
  return rows.flatMap((r) => (r.keyRecord ? [{ serverId: r.serverId, record: r.keyRecord as VaultRecord }] : []));
}

/** 항목의 키·서명·사이트를 확인하고 값을 연다. 열 수 없으면 카드에 적을 까닭. */
async function openSavedKey(deps: FeatureDeps, o: { userId: string; itemId: string; url: string; context: string }): Promise<{ value: string; keyId: string } | { refused: string }> {
  const [key] = await deps.db.select().from(vaultKeys).where(eq(vaultKeys.userId, o.userId)).limit(1);
  const [item] = await deps.db.select().from(vaultItems).where(and(eq(vaultItems.userId, o.userId), eq(vaultItems.id, o.itemId), eq(vaultItems.kind, 'secret'))).limit(1);
  if (!key || !item || item.keyId !== key.keyId) return { refused: '고른 비밀 정보를 찾지 못했어요. 다시 골라 주세요.' };
  const record = item.record as VaultRecord;
  const sites = item.sites ?? [];
  if (!item.bind || !verifyVaultSignature(key.signPk, itemBindBytes({ userId: o.userId, recordIds: [record.id], sites, allowPlain: item.allowPlain }), item.bind)) {
    return { refused: '저장한 비밀 정보의 서명이 맞지 않아 쓰지 않았어요. 지우고 다시 저장해 주세요.' };
  }
  if (!secretFits(sites, o.url)) return { refused: '이 서버에는 쓸 수 없는 비밀 정보예요. 「추가 비밀 정보」에서 사이트를 더해 주세요.' };
  try {
    const { value } = await deps.vault!.release({ userId: o.userId, source: { record }, field: 'value', origin: `https://${new URL(o.url).hostname}`, context: o.context });
    const trimmed = value.trim();
    return HEADER_SAFE.test(trimmed) ? { value: trimmed, keyId: key.keyId } : { refused: '저장한 값이 키의 모양이 아니에요. 값을 확인해 주세요.' };
  } catch (e) {
    return { refused: e instanceof VaultError && e.code === 'delegation_absent' ? '접근이 꺼져 있어요.' : '비밀 정보를 열지 못했어요. 잠시 뒤에 다시 해 주세요.' };
  }
}

/**
 * 카드에서 고른 비밀 정보를 키로 확인해 연결한다. 이 작업은 다시 돌지 않으므로 어떤 실패든 카드에 까닭을 적고 열어 둔다.
 */
export async function runKeyCheck(deps: FeatureDeps, settings: McpSettings, fetch: McpFetch, job: Extract<ConnectJob, { kind: 'mcp_key_check' }>): Promise<void> {
  const { userId, actionId, serverId, itemId } = job;
  const [action] = await deps.db.select({ payload: pendingActions.payload }).from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.id, actionId), eq(pendingActions.kind, 'mcp_add'), eq(pendingActions.state, 'open')));
  // 그 사이 카드를 닫았으면 쓰지 않는다.
  if ((action?.payload as McpAddPayload | undefined)?.serverId !== serverId) return;

  const fail = async (reason: string) => {
    await dropUnconnected(deps.db, userId, serverId);
    const env = await deps.db.transaction((tx) => patchMcpCardTx(tx, { userId, actionId, statusText: reason }));
    if (env) await publishEnvelope(deps.redis, userId, env);
  };
  try {
    const row = await findUserServer(deps.db, userId, serverId);
    if (!row) return await fail('연결하지 못했어요. 다시 눌러 주세요.');
    const opened = await openSavedKey(deps, { userId, itemId, url: row.url, context: `${row.name} 연결` });
    if ('refused' in opened) return await fail(opened.refused);
    await connectMcpKey(featureAttachDeps(deps, settings, fetch), { userId, keyId: opened.keyId, row, actionId, sourceItemId: itemId }, opened.value);
  } catch (e) {
    const code = mcpFailure(e);
    if (!code) console.warn('[worker] MCP 연결 실패', { server: serverId, step: 'key_check', error: (e as Error).name });
    await fail(['연결하지 못했어요.', ...(code ? [failureReason(code)] : [])].filter(Boolean).join(' '));
  }
}
