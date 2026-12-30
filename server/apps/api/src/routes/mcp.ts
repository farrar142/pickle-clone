// MCP 연결 API(명세 18 §9·§11). api 는 토큰을 받아 봉하기만 하고 열지 않는다: 갱신·철회는 worker 가 한다.
import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { mcpConnections, mcpFlows, vaultKeys } from '@pickle/db';
import { listTools, withMcpClient, type McpTool } from '@pickle/core/mcp/client.js';
import { saveConnection, sealSecret } from '@pickle/core/mcp/connection.js';
import { guardedFetch } from '@pickle/core/mcp/fetch.js';
import { authorizationUrl, clientFor, discover, exchangeCode, type McpSecret } from '@pickle/core/mcp/oauth.js';
import { loadMcpSettings, type McpServerConfig } from '@pickle/core/mcp/servers.js';
import type { McpConnectResponse, McpServersResponse } from '@pickle/protocol';
import { VaultError, type VaultRecord } from '@pickle/vault';
import type { AppContext } from '../app.js';
import { appHref, browserPlatform } from '../appLinks.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { randomToken, s256 } from '../idp.js';
import { RateLimiter } from '../rateLimit.js';
import { isObject, onlyKeys } from '../vaultItems.js';

const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const TOKEN = /^[\x21-\x7e]{1,4096}$/;
const FLOW_TTL_MS = 10 * 60_000;

const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const failed = () => new ApiError(502, 'mcp_connect_failed', '연결하지 못했어요.');
const limited = (wait: number) => new ApiError(429, 'rate_limited', '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) });

type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string, sessionId: string) => Promise<unknown>;

/** `/v1/mcp/*`(명세 18 §9). 서버 목록이 틀렸으면 여기서 던져 api 가 뜨지 않는다. */
export function registerMcpRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, now, config } = ctx;
  const settings = loadMcpSettings(process.env);
  const fetch = guardedFetch(settings);
  const auth = requireAuth(ctx);
  const starts = new RateLimiter(10, 60_000, now);
  const callbacks = new RateLimiter(60, 10 * 60_000, now);
  const redirectUri = `${config.publicBaseUrl}/v1/mcp/callback`;
  const enabled = () => ctx.connect.enabled && !!ctx.vault && settings.servers.length > 0;

  const route = (method: 'GET' | 'POST' | 'DELETE', url: string, handle: Handler) =>
    app.route({
      method,
      url,
      preHandler: auth,
      handler: async (req, reply) => {
        try {
          return await handle(req, reply, req.auth!.userId, req.auth!.sessionId);
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          throw e;
        }
      },
    });

  const serverOf = (id: string): McpServerConfig => {
    const server = enabled() ? settings.servers.find((s) => s.id === id) : undefined;
    if (!server) throw notFound();
    return server;
  };
  const paramId = (req: FastifyRequest) => (req.params as { serverId: string }).serverId;

  /** 암호화 키가 있고 접근이 켜져 있어야 연결한다(명세 06 과 같다). */
  const accessibleKey = async (userId: string) => {
    const [key] = await db.select().from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
    if (!key) throw new ApiError(409, 'key_required', '암호화 키가 필요해요.');
    const found = await ctx.vault!.secrets.query({ userId, keyIds: [key.keyId] }).catch(() => null);
    if (!found) throw new ApiError(503, 'vault_unreachable', '보안 서버에 닿지 않아요. 잠시 뒤에 다시 해 주세요.');
    if (!found.delegations.some((d) => d.present)) throw new ApiError(409, 'access_off', '접근이 꺼져 있어요.');
    return key;
  };

  /** 로그에는 서버 id 와 실패의 종류만 남긴다(주소·토큰·응답 본문은 싣지 않는다). */
  const warn = (server: McpServerConfig, step: string, e: unknown) => console.warn('[api] MCP 연결 실패', { server: server.id, step, error: (e as Error).name });

  const release = (userId: string, serverId: string, record: VaultRecord, revoke: boolean) =>
    ctx.connectQueue.add('mcp_release', { kind: 'mcp_release', userId, serverId, record, revoke }, { jobId: `mcp-release-${record.id}` });

  /** 토큰으로 `initialize` 해 본 뒤에만 봉해 저장한다. */
  const save = async (userId: string, keyId: string, server: McpServerConfig, secret: McpSecret): Promise<void> => {
    const tools: McpTool[] = await withMcpClient(server, secret.access, fetch, listTools);
    let record: VaultRecord;
    try {
      record = await sealSecret(ctx.vault!.secrets, { userId, keyId, server, secret, context: `${server.name} 연결` });
    } catch (e) {
      if (e instanceof VaultError && e.code === 'delegation_absent') throw new ApiError(409, 'access_off', '접근이 꺼져 있어요.');
      throw e;
    }
    const before = await saveConnection(db, { userId, serverId: server.id, record, tools });
    // 옛 토큰은 철회하지 않는다: 같은 허락의 새 토큰까지 끊는 서버가 있다.
    if (before) await release(userId, server.id, before, false);
  };

  route('GET', '/v1/mcp/servers', async (_req, _reply, userId): Promise<McpServersResponse> => {
    if (!enabled()) return { servers: [] };
    const rows = await db.select().from(mcpConnections).where(eq(mcpConnections.userId, userId));
    const [key] = await db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
    return {
      servers: settings.servers.map((s) => {
        const row = rows.find((r) => r.serverId === s.id);
        // 새 암호화 키를 만들면 옛 토큰은 열 수 없다.
        const lost = row && (row.keyRecord as VaultRecord | null)?.key_id !== key?.keyId;
        return { id: s.id, name: s.name, auth: s.auth, status: !row ? 'none' : lost ? 'reconnect' : row.status };
      }),
    };
  });

  route('POST', '/v1/mcp/:serverId/connect', async (req, _reply, userId, sessionId): Promise<McpConnectResponse> => {
    const server = serverOf(paramId(req));
    const body = req.body;
    if (!isObject(body) || !onlyKeys(body, ['appChallenge', 'token'])) throw invalid();
    if (server.auth === 'token' ? typeof body.token !== 'string' || !TOKEN.test(body.token.trim()) : typeof body.appChallenge !== 'string' || !CHALLENGE.test(body.appChallenge)) throw invalid();
    const wait = starts.hit(userId);
    if (wait !== null) throw limited(wait);
    const key = await accessibleKey(userId);

    if (server.auth === 'token') {
      try {
        await save(userId, key.keyId, server, { access: (body.token as string).trim() });
      } catch (e) {
        if (e instanceof ApiError) throw e;
        warn(server, 'token', e);
        throw new ApiError(400, 'mcp_token_rejected', '연결하지 못했어요. 토큰을 확인해 주세요.');
      }
      return {};
    }

    try {
      const { metadata, resource } = await discover(server, fetch);
      const client = await clientFor({ db, settings, server, metadata, redirectUri, fetch });
      const state = randomToken();
      const { url, codeVerifier } = await authorizationUrl({ metadata, client, ...(resource ? { resource } : {}), redirectUri, state });
      // 앱이 그대로 여는 주소다. https 가 아닌 것은 주소 검사에서 뺀 시험 서버만 낸다.
      if (new URL(url).protocol !== 'https:' && !(new URL(url).protocol === 'http:' && settings.allowHosts.has(new URL(server.url).hostname))) throw new Error('authorization_endpoint');
      await db.insert(mcpFlows).values({ state, userId, sessionId, serverId: server.id, issuer: metadata.issuer, codeVerifier, appChallenge: body.appChallenge as string, expiresAt: new Date(now() + FLOW_TTL_MS) });
      return { url };
    } catch (e) {
      warn(server, 'start', e);
      throw failed();
    }
  });

  // 세션이 없는 입구라 연결을 만들지 않는다: 승인 코드를 흐름 행에 두고 일회용 표만 낸다. 쿼리는 로그에 남기지 않는다.
  app.get('/v1/mcp/callback', async (req, reply) => {
    if (!enabled()) return reply.status(404).send();
    const wait = callbacks.hit(`ip:${req.ip}`);
    if (wait !== null) return sendError(reply, limited(wait));
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const q = req.query as Record<string, unknown>;
    // 앱의 연결 복귀 주소를 함께 쓴다. 표와 오류의 `mcp` 앞머리로 앱이 가른다.
    const back = (params: Record<string, string>) => {
      const search = new URLSearchParams(params);
      const page = `${config.publicBaseUrl}/app/connect?${search}`;
      const platform = browserPlatform(req);
      if (platform === 'ios') return reply.redirect(appHref(config, 'ios', '/app/connect', search) ?? page, 302);
      // 브라우저는 같은 호스트의 https 이동을 앱에 넘기지 않아 Android 에는 intent 로 보낸다.
      if (/Android/i.test(req.headers['user-agent'] ?? '')) return reply.redirect(appHref(config, 'android', '/app/connect', search, `S.browser_fallback_url=${encodeURIComponent(page)};`) ?? page, 302);
      return reply.redirect(page, 302);
    };
    const fail = (error: 'access_denied' | 'state_expired' | 'server_error') => back({ error: `mcp_${error}` });
    if (typeof q.state !== 'string') return fail('state_expired');
    // state 는 한 번만 쓴다.
    const fresh = and(eq(mcpFlows.state, q.state), isNull(mcpFlows.code), isNull(mcpFlows.ticket), gt(mcpFlows.expiresAt, new Date(now())));
    const [flow] = await db.select().from(mcpFlows).where(fresh).limit(1);
    if (!flow) return fail('state_expired');
    const wrongIssuer = typeof q.iss === 'string' && q.iss !== flow.issuer;
    if (wrongIssuer || typeof q.error === 'string' || typeof q.code !== 'string' || !q.code) {
      await db.delete(mcpFlows).where(fresh);
      return fail(!wrongIssuer && q.error === 'access_denied' ? 'access_denied' : 'server_error');
    }
    const ticket = `mcp.${randomToken()}`;
    const [kept] = await db.update(mcpFlows).set({ code: q.code, ticket }).where(fresh).returning({ state: mcpFlows.state });
    return kept ? back({ t: ticket }) : fail('state_expired');
  });

  route('POST', '/v1/mcp/complete', async (req, reply, userId, sessionId) => {
    if (!enabled()) throw notFound();
    const body = req.body;
    if (!isObject(body) || !onlyKeys(body, ['ticket', 'appVerifier']) || typeof body.ticket !== 'string' || typeof body.appVerifier !== 'string') throw invalid();
    // 시작한 세션만 끝낼 수 있다. 표는 한 번만 쓴다.
    const [flow] = await db
      .update(mcpFlows)
      .set({ ticket: null })
      .where(and(eq(mcpFlows.ticket, body.ticket), eq(mcpFlows.userId, userId), eq(mcpFlows.sessionId, sessionId), eq(mcpFlows.appChallenge, s256(body.appVerifier)), isNotNull(mcpFlows.code), gt(mcpFlows.expiresAt, new Date(now()))))
      .returning();
    if (!flow) throw notFound();
    const server = serverOf(flow.serverId);
    try {
      const key = await accessibleKey(userId);
      const { metadata, resource } = await discover(server, fetch);
      if (metadata.issuer !== flow.issuer) throw new Error('issuer');
      const client = await clientFor({ db, settings, server, metadata, redirectUri, fetch });
      const secret = await exchangeCode({ metadata, client, ...(resource ? { resource } : {}), code: flow.code!, codeVerifier: flow.codeVerifier, redirectUri, fetch, now: now() });
      await save(userId, key.keyId, server, secret);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      warn(server, 'complete', e);
      throw failed();
    } finally {
      await db.delete(mcpFlows).where(eq(mcpFlows.state, flow.state));
    }
    return reply.status(204).send();
  });

  // 목록에서 빠진 서버의 연결도 끊을 수 있어야 해서 서버 설정을 보지 않는다.
  route('DELETE', '/v1/mcp/:serverId', async (req, reply, userId) => {
    if (!ctx.connect.enabled) throw notFound();
    const serverId = paramId(req);
    await db.delete(mcpFlows).where(and(eq(mcpFlows.userId, userId), eq(mcpFlows.serverId, serverId)));
    const [row] = await db.delete(mcpConnections).where(and(eq(mcpConnections.userId, userId), eq(mcpConnections.serverId, serverId))).returning();
    if (!row) throw notFound();
    if (row.keyRecord) await release(userId, serverId, row.keyRecord as VaultRecord, true);
    return reply.status(204).send();
  });
}
