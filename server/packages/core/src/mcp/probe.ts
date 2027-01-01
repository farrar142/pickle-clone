// 노드가 토큰을 받은 연결은 api 가 요청을 보낼 수 없어, worker 가 `tools/list` 를 하고 마무리한다.
import { and, eq } from 'drizzle-orm';
import { mcpConnections, pendingActions } from '@pickle/db';
import { postMessage, publishEnvelope, type Envelope } from '@pickle/events';
import type { VaultRecord } from '@pickle/vault';
import type { FeatureDeps } from '../base/feature.js';
import { patchMcpCardTx, type McpAddPayload } from './addCard.js';
import { listTools, listUserTools, withMcpClient, type McpFetch } from './client.js';
import { McpClosed, openMcp, releaseRecord } from './connection.js';
import { mcpChanged } from './devicePoll.js';
import type { GuardOptions } from './fetch.js';
import type { McpServerConfig } from './servers.js';
import { removeConnection } from './userServers.js';

export async function probeConnected(
  deps: FeatureDeps,
  o: { userId: string; server: McpServerConfig; fetch: McpFetch; guard: GuardOptions; env: Record<string, string | undefined> },
): Promise<void> {
  const { userId, server } = o;
  const where = and(eq(mcpConnections.userId, userId), eq(mcpConnections.serverId, server.id));
  const context = `${server.name} 연결`;
  try {
    const access = await openMcp({ ...deps, env: o.env }, { userId, server, fetch: o.fetch, guard: o.guard, context });
    const tools = await withMcpClient(server, access.token, access.fetch, server.user ? listUserTools : listTools);
    await deps.db.update(mcpConnections).set({ tools }).where(where);
  } catch (e) {
    // 접근이 꺼져 있으면 연결을 두고 정리가 다시 읽는다.
    if (e instanceof McpClosed && e.reason === 'locked') return;
    console.warn('[worker] MCP 연결 실패', { server: server.id, step: 'probe', error: (e as Error).name });
    const removed = await removeConnection(deps.db, userId, server.id);
    if (removed.record) await releaseRecord(deps.vault!, { userId, record: removed.record as VaultRecord, server, fetch: o.fetch, revoke: true, context, env: o.env }).catch(() => {});
    await postMessage(deps.db, deps.redis, { userId, role: 'pickle', kind: 'text', body: { text: `${server.name}에 연결하지 못했어요. 잠시 뒤에 다시 연결해 주세요.` }, clientId: `mcp-probe:${(removed.record as VaultRecord | null)?.id ?? server.id}` });
    await mcpChanged(deps, userId);
    return;
  }
  const open = await deps.db.select({ id: pendingActions.id, payload: pendingActions.payload }).from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'mcp_add'), eq(pendingActions.state, 'open')));
  const envs = await deps.db.transaction(async (tx) => {
    const out: Array<Envelope | null> = [];
    for (const a of open) {
      if ((a.payload as McpAddPayload).serverId === server.id) out.push(await patchMcpCardTx(tx, { userId, actionId: a.id, serverId: server.id, state: 'done', statusText: '연결했어요' }));
    }
    return out;
  });
  for (const env of envs) if (env) await publishEnvelope(deps.redis, userId, env);
  await mcpChanged(deps, userId);
}
