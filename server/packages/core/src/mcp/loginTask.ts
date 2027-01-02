// 서버 브라우저에서 로그인 화면을 지나는 연결 작업의 worker 쪽(명세 23 §6·§7).
import { and, eq } from 'drizzle-orm';
import { inLocale, material, runReader } from '@pickle/agent';
import { mcpConnections, vaultKeys } from '@pickle/db';
import { userLocale } from '@pickle/events';
import type { FeatureDeps, LoginTask } from '../base/feature.js';
import { offerPhoneCard } from './addCard.js';
import { mcpFailure, featureAttachDeps } from './attach.js';
import type { McpFetch } from './client.js';
import { finishTaskFlow, MCP_STOPS, McpPhoneOnly, McpStopped, startTaskFlow } from './connectTask.js';
import { announceMcp } from './devicePoll.js';
import { internalAddress } from './fetch.js';
import { probeConnected } from './probe.js';
import { failedText } from './say.js';
import type { McpSettings } from './servers.js';
import { dropUnconnected, findUserServer, userServerConfig } from './userServers.js';

/** 사용자가 더한 서버의 연결 작업. 서버 행이나 키가 없으면 null. */
export async function mcpLoginTask(settings: McpSettings, fetch: McpFetch, deps: FeatureDeps, o: { userId: string; taskId: string; serverId: string }): Promise<LoginTask | null> {
  const { userId, taskId, serverId } = o;
  if (!deps.vault) return null;
  const row = await findUserServer(deps.db, userId, serverId);
  const [key] = await deps.db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
  if (!row || !key) return null;
  const d = featureAttachDeps(deps, settings, fetch);
  const flow = { userId, keyId: key.keyId, taskId, row };
  const where = and(eq(mcpConnections.userId, userId), eq(mcpConnections.serverId, serverId));
  return {
    name: row.name,
    serverId,
    url: row.url,
    redirectUri: d.redirectUri,
    deny: (url) => internalAddress(url, settings.user),
    read: async (system, data) => (await runReader({ router: deps.router, userId, allowed: deps.connect.personalDataProviders, system: inLocale(system, await userLocale(deps.db, userId)), prompt: material(data), priority: 'urgent' })).text,
    start: () => startTaskFlow(d, flow),
    async finish(caught) {
      const done = await finishTaskFlow(d, { ...flow, ...caught });
      if (done !== 'node') return done;
      // 노드가 토큰을 들었다. 도구를 읽지 못하면 연결을 지우고 거기서 알린다.
      await probeConnected(deps, { userId, server: { ...userServerConfig(row), auth: 'oauth' }, fetch, guard: settings.user, env: settings.env });
      const [connection] = await deps.db.select({ status: mcpConnections.status }).from(mcpConnections).where(where);
      if (!connection) return 'failed';
      await announceMcp(deps.queues.connect, { userId, serverId, read: true });
      return 'connected';
    },
    async failedText(e) {
      if (e instanceof McpPhoneOnly || e instanceof McpStopped) {
        await offerPhoneCard(deps, { userId, url: row.url, name: row.name, host: new URL(row.url).host });
        const why = e instanceof McpStopped ? [`${row.name} MCP 서버에 연결하지 못했어요.`, MCP_STOPS[e.reason]] : [`${row.name} MCP 서버는 휴대폰에서 로그인해야 해요.`];
        return [...why, '위 카드에서 「휴대폰에서 로그인」을 눌러 주세요.'].join('\n');
      }
      const code = mcpFailure(e);
      return code ? failedText(row.name, code) : `${row.name} MCP 서버에 연결하지 못했어요.\n로그인을 마치지 못했어요.`;
    },
    forget: () => dropUnconnected(deps.db, userId, serverId),
  };
}
