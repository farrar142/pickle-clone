// `GET /v1/connect-catalog`, `/{id}`, `/{id}/icon`(명세 25 §3). `linked` 와 `connectable` 은 요청마다 계산한다.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, asc, eq } from 'drizzle-orm';
import { connections, mcpConnections, vaultItems } from '@pickle/db';
import { listedServers } from '@pickle/core/mcp/listed.js';
import { loadMcpSettings } from '@pickle/core/mcp/servers.js';
import { userServerConfig, userServerRows } from '@pickle/core/mcp/userServers.js';
import type { ConnectCatalogDetail, ConnectCatalogLink, ConnectCatalogResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { entriesOfHost, entriesOfSite, type CatalogEntry } from '../connectCatalog.js';
import { ApiError, sendError } from '../http.js';

/** 쓸 줄이 하나라도 있고 연결 기능과 금고가 켜져 있다(`GET /v1/features` 의 connectCatalog). */
export const connectCatalogOn = (ctx: AppContext): boolean => ctx.connect.enabled && !!ctx.vault && ctx.connectCatalog.size > 0;

export function registerConnectCatalogRoutes(app: FastifyInstance, ctx: AppContext, env: NodeJS.ProcessEnv = process.env): void {
  const { db, connectCatalog: catalog } = ctx;
  const settings = loadMcpSettings(env);
  const preHandler = requireAuth(ctx);
  const notFound = (reply: FastifyReply) => sendError(reply, new ApiError(404, 'not_found', '찾을 수 없어요.'));
  const entryOf = (params: unknown): CatalogEntry | undefined => (connectCatalogOn(ctx) ? catalog.get((params as { id: string }).id) : undefined);

  const listOf = async (userId: string): Promise<ConnectCatalogResponse> => {
    const [accounts, connected, logins, added] = await Promise.all([
      db.select({ id: connections.id, provider: connections.provider }).from(connections).where(eq(connections.userId, userId)).orderBy(asc(connections.createdAt), asc(connections.id)),
      db.select({ serverId: mcpConnections.serverId }).from(mcpConnections).where(eq(mcpConnections.userId, userId)).orderBy(asc(mcpConnections.createdAt), asc(mcpConnections.id)),
      db.select({ id: vaultItems.id, site: vaultItems.site }).from(vaultItems).where(and(eq(vaultItems.userId, userId), eq(vaultItems.kind, 'login'))).orderBy(asc(vaultItems.createdAt), asc(vaultItems.id)),
      userServerRows(db, userId),
    ]);
    const held = connected.map((c) => c.serverId);
    const operator = await listedServers(db, settings, held);
    const hostOf = new Map([...operator, ...added.map(userServerConfig)].map((s) => [s.id, new URL(s.url).hostname]));

    const linked = new Map<string, ConnectCatalogLink[]>();
    const link = (entryIds: string[], to: ConnectCatalogLink) => {
      for (const id of entryIds) linked.set(id, [...(linked.get(id) ?? []), to]);
    };
    for (const account of accounts) link([...catalog.values()].filter((e) => e.card.builtin === account.provider).map((e) => e.card.id), { kind: 'account', id: account.id });
    for (const serverId of held) {
      // 목록에서 빠진 서버는 주소를 몰라 짝이 없다(연결 화면의 MCP 목록에도 없다).
      const host = hostOf.get(serverId);
      if (host) link(entriesOfHost(catalog, host), { kind: 'mcp', id: serverId });
    }
    for (const login of logins) if (login.site) link(entriesOfSite(catalog, login.site), { kind: 'login', id: login.id });

    const connectable = new Map<string, string>();
    for (const server of operator) {
      if (held.includes(server.id)) continue;
      for (const id of entriesOfHost(catalog, hostOf.get(server.id)!)) if (!connectable.has(id)) connectable.set(id, server.id);
    }
    return { services: [...catalog.values()].map(({ card }) => ({ ...card, linked: linked.get(card.id) ?? [], connectable: connectable.get(card.id) ?? null })) };
  };

  app.get('/v1/connect-catalog', { preHandler }, async (req): Promise<ConnectCatalogResponse> => (connectCatalogOn(ctx) ? listOf(req.auth!.userId) : { services: [] }));

  app.get('/v1/connect-catalog/:id', { preHandler }, async (req, reply): Promise<ConnectCatalogDetail | FastifyReply> => entryOf(req.params)?.detail ?? notFound(reply));

  app.get('/v1/connect-catalog/:id/icon', { preHandler }, async (req, reply) => {
    const icon = entryOf(req.params)?.icon;
    if (!icon) return notFound(reply);
    return reply.header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'private, max-age=86400').header('ETag', `"${icon.hash}"`).type(icon.mime).send(icon.bytes);
  });
}
