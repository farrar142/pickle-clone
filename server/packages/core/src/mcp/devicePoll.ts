// 승인을 기다리는 device grant 를 묻는 일(명세 19 §4). 흐름 행을 잠그고 묻는다: 끊기와 겹쳐도 토큰이 남지 않는다.
import { and, eq } from 'drizzle-orm';
import { appendEvent, mcpDeviceFlows, mcpUserServers, users, vaultKeys } from '@pickle/db';
import { publishEnvelope, type Envelope } from '@pickle/events';
import type { ConnectJob } from '@pickle/queues';
import { VaultError, type VaultRecord } from '@pickle/vault';
import type { FeatureDeps } from '../base/feature.js';
import { patchMcpCardTx } from './addCard.js';
import type { McpFetch } from './client.js';
import type { McpClientInfo } from './oauth.js';
import { endedText, failedText, sayMcp } from './say.js';
import type { McpSettings } from './servers.js';
import { pollDevice, pollSeconds, probe, saveUserConnection, type UserDiscovery } from './userConnect.js';
import { dropUnconnected, userServerConfig } from './userServers.js';

/** 흐름 행의 `oauth`: 토큰을 묻는 데 필요한 것. */
export interface DeviceFlowOAuth {
  metadata: UserDiscovery['metadata'];
  client: McpClientInfo;
  /** 채팅에서 시작한 승인이다. 끝을 채팅에 말한다. */
  chat?: boolean;
}

const FAILED_TEXT = '연결하지 못했어요';

/** 승인을 한 번 묻거나 흐름이 끝날 때마다 알리는 채널. 「했어」의 확인이 기다린다. */
export const deviceChannel = (flowId: string): string => `mcp-device:${flowId}`;

export async function runDevicePoll(deps: FeatureDeps, settings: McpSettings, fetch: McpFetch, job: Extract<ConnectJob, { kind: 'mcp_device_poll' }>): Promise<void> {
  const { userId, flowId } = job;
  const envs: Envelope[] = [];
  /** 커밋 뒤 채팅에 말할 끝. */
  let said: string | null = null;
  const out = await deps.db.transaction(async (tx): Promise<{ next: number } | { done: true; connected?: { serverId: string; chat: boolean }; release?: { serverId: string; record: VaultRecord } } | null> => {
    const [flow] = await tx.select().from(mcpDeviceFlows).where(and(eq(mcpDeviceFlows.id, flowId), eq(mcpDeviceFlows.userId, userId))).for('update');
    if (!flow || flow.round !== job.round) return null;
    const [row] = await tx.select().from(mcpUserServers).where(and(eq(mcpUserServers.id, flow.serverId), eq(mcpUserServers.userId, userId)));
    const drop = () => tx.delete(mcpDeviceFlows).where(eq(mcpDeviceFlows.id, flow.id));
    const oauth = flow.oauth as DeviceFlowOAuth;
    /** 연결 없이 끝낸다. 카드는 열어 둔다(다시 누를 수 있다). `why` 는 채팅에 말할 글이다. */
    const end = async (why?: (name: string) => string) => {
      if (row && oauth.chat) said = why?.(row.name) ?? failedText(row.name, 'mcp_connect_failed');
      await drop();
      await dropUnconnected(tx, userId, flow.serverId);
      if (flow.actionId) {
        const env = await patchMcpCardTx(tx, { userId, actionId: flow.actionId, statusText: FAILED_TEXT });
        if (env) envs.push(env);
      }
      return { done: true as const };
    };
    const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId));
    if (!row || !user) {
      await drop();
      return null;
    }
    const over = (name: string) => endedText(name, !!flow.actionId);
    if (!settings.user.enabled || !deps.vault) return end();
    if (flow.expiresAt <= deps.now()) return end(over);
    const server = userServerConfig({ ...row, auth: 'device' });
    const poll = await pollDevice({ server, metadata: oauth.metadata, client: oauth.client, deviceCode: flow.deviceCode, fetch, now: deps.now().getTime() });
    if (poll.kind === 'ended') return end(over);
    if (poll.kind !== 'token') {
      const intervalSeconds = pollSeconds(flow.intervalSeconds + (poll.kind === 'slow_down' ? 5 : 0));
      await tx.update(mcpDeviceFlows).set({ round: flow.round + 1, intervalSeconds }).where(eq(mcpDeviceFlows.id, flow.id));
      return { next: intervalSeconds };
    }
    let saved: Awaited<ReturnType<typeof saveUserConnection>>;
    try {
      const tools = await probe(server, poll.secret.access, fetch);
      if (tools === 'unauthorized') return end();
      const [key] = await tx.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
      if (!key) return end();
      saved = await saveUserConnection(tx, deps.vault, { userId, keyId: key.keyId, server, secret: poll.secret, tools });
    } catch (e) {
      // 승인한 뒤 접근이 꺼졌으면 토큰을 버린다.
      console.warn('[worker] MCP 연결 실패', { server: server.id, step: 'device', error: e instanceof VaultError ? e.code : (e as Error).name });
      return end(e instanceof VaultError && e.code === 'delegation_absent' ? (name) => failedText(name, 'access_off') : undefined);
    }
    await drop();
    if (flow.actionId) {
      const env = await patchMcpCardTx(tx, { userId, actionId: flow.actionId, state: 'done', statusText: '연결했어요' });
      if (env) envs.push(env);
    }
    const record = 'dropped' in saved ? saved.dropped : saved.replaced;
    return { done: true, connected: { serverId: server.id, chat: !!oauth.chat }, ...(record ? { release: { serverId: server.id, record } } : {}) };
  });
  if (!out) return;
  await deps.redis.publish(deviceChannel(flowId), 'polled');
  if ('next' in out) {
    await enqueueDevicePoll(deps.queues.connect, { userId, flowId, round: job.round + 1 }, out.next);
    return;
  }
  if (said) await sayMcp(deps, { userId, clientId: `mcp-ended:${flowId}`, text: said });
  if (out.connected?.chat) await announceMcp(deps.queues.connect, { userId, serverId: out.connected.serverId });
  for (const env of envs) await publishEnvelope(deps.redis, userId, env);
  if (out.release) await deps.queues.connect.add('mcp_release', { kind: 'mcp_release', userId, serverId: out.release.serverId, record: out.release.record, revoke: false }, { jobId: `mcp-release-${out.release.record.id}` });
  await mcpChanged(deps, userId);
}

export async function announceMcp(queue: { add: FeatureDeps['queues']['connect']['add'] }, o: { userId: string; serverId: string; read?: boolean }): Promise<void> {
  await queue.add('mcp_announce', { kind: 'mcp_announce', ...o }, { jobId: `mcp-announce-${o.serverId}` });
}

export async function mcpChanged(deps: Pick<FeatureDeps, 'db' | 'redis'>, userId: string): Promise<void> {
  const changed = await appendEvent(deps.db, userId, 'mcp.changed', {});
  await publishEnvelope(deps.redis, userId, { id: changed.seq, type: changed.type, ts: changed.createdAt.toISOString(), payload: changed.payload } as Envelope);
}

export async function enqueueDevicePoll(queue: { add: FeatureDeps['queues']['connect']['add'] }, o: { userId: string; flowId: string; round: number }, seconds: number): Promise<void> {
  await queue.add('mcp_device_poll', { kind: 'mcp_device_poll', ...o }, { jobId: `mcp-device-${o.flowId}-${o.round}`, delay: seconds * 1000 });
}
