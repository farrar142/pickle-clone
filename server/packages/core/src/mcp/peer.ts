// 상대와 말하는 피클의 MCP 읽기(명세 21 §16.10): 주인이 「공개 범위에 따라」로 둔 연결의 읽기 도구만.
import { and, eq } from 'drizzle-orm';
import { mcpConnections } from '@pickle/db';
import type { FactCategory } from '@pickle/protocol';
import type { FeatureDeps } from '../base/feature.js';
import { callMcp, hashOf, mcpEntries, needsCard, type McpEntry } from './calls.js';
import type { McpTool } from './client.js';
import { guardedFetch } from './fetch.js';
import type { McpSettings } from './servers.js';
import { listedServers } from './listed.js';
import { userServerConfig, userServerRows } from './userServers.js';

export interface PeerApp {
  name: string;
  /** 말해도 되는 단계를 정하는 분류. 비었으면 가장 좁은 것. */
  category?: FactCategory;
  tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
}

export interface PeerApps {
  /** 지금 말해도 되게 둔 연결과 그 읽기 도구. */
  list(userId: string): Promise<PeerApp[]>;
  /** 도구 하나를 읽는다. 지금 설정으로 안 되는 호출이면 null. [sources] 는 이 대화의 글이다. */
  call(userId: string, tool: string, args: unknown, sources: readonly string[]): Promise<string | null>;
}

export function peerMcpApps(deps: FeatureDeps, settings: McpSettings): PeerApps {
  const fetch = guardedFetch(settings);
  const userFetch = guardedFetch(settings.user);

  /** 부를 때마다 DB 에서 다시 읽는다. 묻게 둔 도구와 쓰기 도구는 넣지 않는다. */
  async function entries(userId: string): Promise<McpEntry[]> {
    if (!deps.vault) return [];
    const rows = await deps.db
      .select()
      .from(mcpConnections)
      .where(and(eq(mcpConnections.userId, userId), eq(mcpConnections.status, 'connected'), eq(mcpConnections.peerShare, 'by_level')));
    if (!rows.length) return [];
    const added = await userServerRows(deps.db, userId);
    const operator = await listedServers(deps.db, settings);
    const connected = rows.flatMap((row) => {
      const mine = added.find((s) => s.id === row.serverId);
      const server = mine ? userServerConfig(mine) : operator.find((s) => s.id === row.serverId);
      return server && (!mine || settings.user.enabled) ? [{ server, tools: (row.tools ?? []) as McpTool[], ...(mine ? { allowed: mine.allowed } : {}) }] : [];
    });
    return mcpEntries(connected).filter((e) => e.read && (!e.server.user || e.allowed));
  }

  return {
    async list(userId) {
      const apps = new Map<string, PeerApp>();
      for (const e of await entries(userId)) {
        const app = apps.get(e.server.id) ?? { name: e.server.name, tools: [] };
        app.tools.push({ name: e.name, description: e.tool.description ?? '', inputSchema: e.tool.inputSchema });
        apps.set(e.server.id, app);
      }
      return [...apps.values()];
    },
    async call(userId, name, args, sources) {
      const entry = (await entries(userId)).find((e) => e.name === name);
      // 상대의 말을 읽은 차례라 바깥 글을 읽은 것으로 본다. 허락 카드를 띄울 호출은 여기서 하지 않는다.
      if (!entry || needsCard(entry, args, true, sources)) return null;
      const { server, tool } = entry;
      const out = await callMcp(
        { ...deps, fetch: server.user ? userFetch : fetch, guard: server.user ? settings.user : settings, env: settings.env },
        { userId, server, tool: tool.name, args, read: true, ...(server.user ? { hash: hashOf(server, tool) } : {}) },
      );
      return out.ok ? out.text : '(읽지 못했습니다)';
    },
  };
}
