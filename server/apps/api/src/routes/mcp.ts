// MCP 연결 API(명세 18 §9·§11, 19 §4). api 는 토큰을 받아 봉하기만 하고 열지 않는다: 갱신·철회는 worker 가 한다.
import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { mcpConnections, mcpFlows, mcpUserServers, pendingActions, vaultItems, vaultKeys } from '@pickle/db';
import { bumpShareVersion, publishEnvelope } from '@pickle/events';
import { patchMcpCardTx, type McpAddPayload } from '@pickle/core/mcp/addCard.js';
import { hashOf, isRead, toolTitle, usableTools } from '@pickle/core/mcp/calls.js';
import { emit } from '@pickle/core/connect/events.js';
import { CHECKING_KEY_TEXT, secretFits } from '@pickle/core/mcp/secretSource.js';
import { attemptMcp, connectMcpKey, detachMcp, keepMcp, mcpFailure, releaseMcp, startMcp, type McpAttachDeps } from '@pickle/core/mcp/attach.js';
import { browserUrl, discoverUser, McpUserError, otherHost, probe, type McpUserErrorCode } from '@pickle/core/mcp/userConnect.js';
import { dropUnconnected, findUserServer, isUserServerId, newUserServerId, userServerConfig, userServerRows, type McpUserServerRow } from '@pickle/core/mcp/userServers.js';
import { listTools, withMcpClient, type McpTool } from '@pickle/core/mcp/client.js';
import { saveConnection, sealSecret } from '@pickle/core/mcp/connection.js';
import { MCP_NODE_PROVIDER, mcpDefinitions, nodeBeginParams, type NodeMcpRecord } from '@pickle/core/mcp/node.js';
import { NODE_FLOW } from '@pickle/core/connect/node.js';
import { guardedFetch } from '@pickle/core/mcp/fetch.js';
import { authorizationUrl, clientFor, discover, exchangeCode, type McpOAuth, type McpSecret } from '@pickle/core/mcp/oauth.js';
import { listedServers } from '@pickle/core/mcp/listed.js';
import { loadMcpSettings, warnMissingMcpEnv, type McpServerConfig } from '@pickle/core/mcp/servers.js';
import { PEER_SHARES } from '@pickle/protocol';
import type { McpConnectResponse, McpServersResponse, McpServerView, McpUserConnectResponse } from '@pickle/protocol';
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
const USER_ERROR: Record<McpUserErrorCode, [number, string]> = {
  mcp_address_blocked: [400, '연결할 수 없는 주소예요.'],
  mcp_unreachable: [502, '서버에 닿지 않아요.'],
  mcp_not_mcp: [502, 'MCP 서버가 아니에요.'],
  mcp_auth_unsupported: [502, '지원하지 않는 로그인 방식이에요.'],
  mcp_connect_failed: [502, '연결하지 못했어요.'],
  mcp_token_rejected: [400, '연결하지 못했어요. 토큰을 확인해 주세요.'],
};
const userError = (code: McpUserErrorCode) => new ApiError(USER_ERROR[code][0], code, USER_ERROR[code][1]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const limited = (wait: number) => new ApiError(429, 'rate_limited', '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) });

type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string, sessionId: string) => Promise<unknown>;

/** `/v1/mcp/*`(명세 18 §9). 서버 목록이 틀렸으면 여기서 던져 api 가 뜨지 않는다. */
export function registerMcpRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, now, config } = ctx;
  const settings = loadMcpSettings(process.env);
  warnMissingMcpEnv(settings);
  const fetch = guardedFetch(settings);
  const userFetch = guardedFetch(settings.user);
  const fetchFor = (server: McpServerConfig) => (server.user ? userFetch : fetch);
  const auth = requireAuth(ctx);
  const starts = new RateLimiter(10, 60_000, now);
  const callbacks = new RateLimiter(60, 10 * 60_000, now);
  const redirectUri = `${config.publicBaseUrl}/v1/mcp/callback`;
  const userOn = () => ctx.connect.enabled && !!ctx.vault && settings.user.enabled;
  const listed = () => listedServers(db, settings);
  const enabled = async () => userOn() || (ctx.connect.enabled && !!ctx.vault && (await listed()).length > 0);

  const route = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, handle: Handler) =>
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

  const serverOf = async (userId: string, id: string): Promise<McpServerConfig> => {
    if (isUserServerId(id)) {
      const row = userOn() ? await findUserServer(db, userId, id) : null;
      if (!row) throw notFound();
      return userServerConfig(row);
    }
    const server = ctx.connect.enabled && ctx.vault ? (await listed()).find((s) => s.id === id) : undefined;
    if (!server) throw notFound();
    return server;
  };
  const changed = (userId: string) => emit({ db, redis: ctx.redis }, userId, 'mcp.changed', {});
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

  const release = (userId: string, serverId: string, record: VaultRecord, revoke: boolean) => releaseMcp(ctx.connectQueue, { userId, serverId, record, revoke });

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
    if (!ctx.connect.enabled || !ctx.vault) return { servers: [] };
    const rows = await db.select().from(mcpConnections).where(eq(mcpConnections.userId, userId));
    const [key] = await db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
    const operator: McpServerView[] = (await listedServers(db, settings, rows.map((r) => r.serverId))).map((s) => {
      const row = rows.find((r) => r.serverId === s.id);
      // 새 암호화 키를 만들면 옛 토큰은 열 수 없다.
      const lost = row && (row.keyRecord as VaultRecord | null)?.key_id !== key?.keyId;
      return { id: s.id, name: s.name, auth: s.auth, status: !row ? 'none' : lost ? 'reconnect' : row.status, ...(row ? { peerShare: row.peerShare } : {}) };
    });
    // 꺼도 이미 더한 서버는 보이고 끊을 수 있다.
    return { servers: [...operator, ...(await userViews(userId, rows, key?.keyId))] };
  });

  route('POST', '/v1/mcp/:serverId/connect', async (req, _reply, userId, sessionId): Promise<McpConnectResponse | McpUserConnectResponse> => {
    const server = await serverOf(userId, paramId(req));
    const body = req.body;
    if (server.user) {
      if (!isObject(body) || !onlyKeys(body, ['appChallenge', 'token'])) throw invalid();
      const token = tokenOf(body.token);
      const appChallenge = challengeOf(body.appChallenge);
      const wait = starts.hit(userId);
      if (wait !== null) throw limited(wait);
      const key = await accessibleKey(userId);
      const row = (await findUserServer(db, userId, server.id))!;
      return attempt(userId, row, () => begin(userId, sessionId, key.keyId, row, { token, appChallenge }));
    }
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
      const begun = await beginNode(userId, key.keyId, server, { metadata, client, ...(resource ? { resource } : {}) });
      const state = begun?.state ?? randomToken();
      const { url, codeVerifier } = begun ? { url: begun.url, codeVerifier: NODE_FLOW } : await authorizationUrl({ metadata, client, ...(resource ? { resource } : {}), ...(server.scope ? { scope: server.scope } : {}), redirectUri, state });
      // 앱이 그대로 여는 주소다. https 가 아닌 것은 주소 검사에서 뺀 시험 서버만 낸다.
      if (new URL(url).protocol !== 'https:' && !(new URL(url).protocol === 'http:' && settings.allowHosts.has(new URL(server.url).hostname))) throw new Error('authorization_endpoint');
      await db.insert(mcpFlows).values({ state, userId, sessionId, serverId: server.id, issuer: metadata.issuer, codeVerifier, appChallenge: body.appChallenge as string, expiresAt: new Date(now() + FLOW_TTL_MS) });
      return { url };
    } catch (e) {
      warn(server, 'start', e);
      throw failed();
    }
  });

  // ── 사용자가 더한 서버(명세 19 §4) ──

  /** 노드가 토큰을 들 수 있는 앱이면 노드에서 동의를 시작한다. 아니면 null. */
  const beginNode = async (userId: string, keyId: string, server: McpServerConfig, oauth: McpOAuth): Promise<{ url: string; state: string } | null> => {
    const node = ctx.vault!.secrets.connected;
    const definitions = node && mcpDefinitions(server, oauth, node);
    if (!node || !definitions) return null;
    try {
      const begun = await node.oauthBegin({ userId, keyId, definitions, provider: MCP_NODE_PROVIDER, client: { clientId: oauth.client.client_id, redirectUri }, params: nodeBeginParams(server), operatorState: randomToken() });
      return { url: begun.authorizationUrl, state: begun.state };
    } catch (e) {
      // 우리가 만든 정의를 받지 않는 노드(봉인 환경)는 토큰을 봉해 두는 방식으로 간다.
      if (e instanceof VaultError && e.code === 'not_allowed') return null;
      throw e;
    }
  };

  /** 노드가 승인 코드를 바꿔 토큰을 든다. 도구 목록은 worker 가 읽는다. */
  const completeNode = async (userId: string, server: McpServerConfig, oauth: McpOAuth, flow: { state: string; code: string }) => {
    const node = ctx.vault!.secrets.connected!;
    const definitions = mcpDefinitions(server, oauth, node)!;
    const done = await node.oauthComplete({ userId, definitions, state: flow.state, code: flow.code, context: `${server.name} 연결`, client: { clientId: oauth.client.client_id, clientSecret: oauth.client.client_secret ?? '', redirectUri } });
    const record: NodeMcpRecord = {
      ...done.record,
      mcp: {
        definitions: definitions.bytes.toString('base64'),
        clientId: oauth.client.client_id,
        // 운영자가 환경 변수로 준 비밀은 행에 두지 않는다.
        ...(oauth.client.client_secret && !server.clientSecretEnv ? { clientSecret: oauth.client.client_secret } : {}),
        refresh: (done.public as { has_refresh_token?: unknown }).has_refresh_token === true,
      },
    };
    const before = await db.transaction(async (tx) => {
      if (server.user) await tx.update(mcpUserServers).set({ auth: 'oauth' }).where(and(eq(mcpUserServers.userId, userId), eq(mcpUserServers.id, server.id)));
      // 도구 목록은 아직 읽지 않았다(`null`). worker 의 정리가 남은 것을 다시 읽는다.
      return saveConnection(tx, { userId, serverId: server.id, record, tools: null });
    });
    if (before) await release(userId, server.id, before, false);
    await ctx.connectQueue.add('mcp_probe', { kind: 'mcp_probe', userId, serverId: server.id }, { jobId: `mcp-probe-${record.id}` });
  };

  const patchCard = async (userId: string, patch: { actionId: string; key?: boolean; statusText?: string | null }) => {
    const env = await db.transaction((tx) => patchMcpCardTx(tx, { userId, ...patch }));
    if (env) await publishEnvelope(ctx.redis, userId, env);
  };

  /** api 와 worker 가 함께 쓰는 연결 절차(`core/mcp/attach.ts`)에 넘기는 값. */
  const attachDeps = (): McpAttachDeps => ({ db, redis: ctx.redis, now: () => new Date(now()), vault: ctx.vault!.secrets, queue: ctx.connectQueue, settings, fetch: userFetch, redirectUri, warn });

  /** 연결 방식을 고른다. 키와 OAuth 갈래는 여기서 앱의 응답으로 끝낸다. */
  const begin = async (userId: string, sessionId: string, keyId: string, row: McpUserServerRow, o: { token?: string; appChallenge?: string; actionId?: string }): Promise<McpUserConnectResponse> => {
    const server = userServerConfig(row);
    const serverId = server.id;
    const target = { userId, keyId, row, ...(o.actionId ? { actionId: o.actionId } : {}) };
    if (o.token !== undefined) {
      await connectMcpKey(attachDeps(), target, o.token);
      return { kind: 'connected', serverId };
    }
    // 키를 받아야 하면 카드의 키 칸과 비밀 정보 고르기를 연다(명세 23 §5).
    const askKey = async () => {
      if (o.actionId) await patchCard(userId, { actionId: o.actionId, key: true });
      return { kind: 'token' as const, serverId };
    };
    const started = await startMcp<Extract<McpUserConnectResponse, { kind: 'token' | 'oauth' }>>(attachDeps(), target, {
      key: askKey,
      oauth: async (found, register) => {
        if (!o.appChallenge) throw invalid();
        const client = await register();
        if (!client) return askKey();
        const begun = await beginNode(userId, keyId, server, { metadata: found.metadata, client, resource: server.url });
        const state = begun?.state ?? randomToken();
        const { url, codeVerifier } = begun ? { url: begun.url, codeVerifier: NODE_FLOW } : await authorizationUrl({ metadata: found.metadata, client, resource: server.url, redirectUri, state });
        const open = browserUrl(server, url, settings.user.allowHosts);
        await db.insert(mcpFlows).values({ state, userId, sessionId, serverId, issuer: found.metadata.issuer, codeVerifier, appChallenge: o.appChallenge, expiresAt: new Date(now() + FLOW_TTL_MS) });
        return { kind: 'oauth', serverId, url: open, ...otherHost(server, open) };
      },
    });
    if (started.kind === 'connected') return { kind: 'connected', serverId };
    if (started.kind === 'device') return { ...started, serverId, expiresAt: started.expiresAt.toISOString() };
    return started;
  };

  /** 연결 절차의 실패를 앱의 오류로. 모르는 실패면 null. */
  const userFailure = (e: unknown): ApiError | null => {
    if (e instanceof ApiError) return e;
    const code = mcpFailure(e);
    if (code === 'access_off') return new ApiError(409, 'access_off', '접근이 꺼져 있어요.');
    if (code === 'gone' || code === 'secret_gone') return notFound();
    return code ? userError(code) : null;
  };

  /** [begin] 의 실패를 오류 코드로 바꾸고, 한 번도 연결하지 못한 행은 지운다. */
  const attempt = async (userId: string, row: McpUserServerRow, run: () => Promise<McpUserConnectResponse>): Promise<McpUserConnectResponse> => {
    try {
      return await attemptMcp(db, userId, row.id, run);
    } catch (e) {
      const known = userFailure(e);
      if (known) throw known;
      warn(userServerConfig(row), 'start', e);
      throw userError('mcp_connect_failed');
    }
  };

  const tokenOf = (value: unknown): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !TOKEN.test(value.trim())) throw invalid();
    return value.trim();
  };
  const challengeOf = (value: unknown): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !CHALLENGE.test(value)) throw invalid();
    return value;
  };

  route('POST', '/v1/mcp/user-servers', async (req, _reply, userId, sessionId): Promise<McpUserConnectResponse> => {
    if (!userOn()) throw notFound();
    const body = req.body;
    if (!isObject(body) || !onlyKeys(body, ['actionId', 'appChallenge', 'token', 'secretId']) || typeof body.actionId !== 'string' || !UUID.test(body.actionId)) throw invalid();
    const token = tokenOf(body.token);
    const secretId = body.secretId;
    if (secretId !== undefined && (typeof secretId !== 'string' || !UUID.test(secretId) || token !== undefined)) throw invalid();
    const appChallenge = challengeOf(body.appChallenge);
    const wait = starts.hit(userId);
    if (wait !== null) throw limited(wait);
    const key = await accessibleKey(userId);
    const actionId = body.actionId;
    // 주소는 카드의 것만 쓴다.
    const { server: row, env } = await db.transaction(async (tx) => {
      const [action] = await tx.select().from(pendingActions).where(and(eq(pendingActions.id, actionId), eq(pendingActions.userId, userId), eq(pendingActions.kind, 'mcp_add'), eq(pendingActions.state, 'open'))).for('update');
      if (!action) throw notFound();
      const card = action.payload as McpAddPayload;
      if (secretId !== undefined) {
        const [item] = await tx.select({ sites: vaultItems.sites }).from(vaultItems).where(and(eq(vaultItems.id, secretId), eq(vaultItems.userId, userId), eq(vaultItems.kind, 'secret'), eq(vaultItems.keyId, key.keyId))).limit(1);
        if (!item) throw notFound();
        if (!secretFits(item.sites, card.url)) throw new ApiError(400, 'mcp_secret_site', '이 서버에는 쓸 수 없는 비밀 정보예요. 「추가 비밀 정보」에서 사이트를 더해 주세요.');
      }
      const rows = await userServerRows(tx, userId);
      let server = rows.find((r) => r.url === card.url);
      if (!server) {
        [server] = await tx.insert(mcpUserServers).values({ id: newUserServerId(), userId, name: card.name, url: card.url }).returning();
      }
      const env = await patchMcpCardTx(tx, { userId, actionId, serverId: server!.id, statusText: secretId === undefined ? null : CHECKING_KEY_TEXT });
      return { server: server!, env };
    });
    if (secretId !== undefined) {
      if (env) await publishEnvelope(ctx.redis, userId, env);
      // 저장한 값은 worker 만 연다. 결과는 카드에 온다.
      try {
        await ctx.connectQueue.add('mcp_key_check', { kind: 'mcp_key_check', userId, actionId, serverId: row.id, itemId: secretId }, { jobId: `mcp-key-${actionId}-${secretId}` });
      } catch (e) {
        await dropUnconnected(db, userId, row.id);
        await patchCard(userId, { actionId, statusText: '연결하지 못했어요. 다시 눌러 주세요.' });
        throw e;
      }
      return { kind: 'pending', serverId: row.id };
    }
    return attempt(userId, row, () => begin(userId, sessionId, key.keyId, row, { token, appChallenge, actionId }));
  });

  route('PUT', '/v1/mcp/user-servers/:serverId/allowed', async (req, reply, userId) => {
    if (!userOn()) throw notFound();
    const body = req.body;
    const tools = isObject(body) && onlyKeys(body, ['tools']) && Array.isArray(body.tools) && body.tools.length <= 200 ? (body.tools as unknown[]) : null;
    if (!tools || !tools.every((t): t is { name: string; hash: string } => isObject(t) && typeof t.name === 'string' && typeof t.hash === 'string')) throw invalid();
    const server = await serverOf(userId, paramId(req));
    if (!server.user) throw notFound();
    await db.transaction(async (tx) => {
      const [row] = await tx.select({ tools: mcpConnections.tools }).from(mcpConnections).where(and(eq(mcpConnections.userId, userId), eq(mcpConnections.serverId, server.id))).for('update');
      if (!row) throw notFound();
      const candidates = new Map(usableTools(server, (row.tools ?? []) as McpTool[]).filter(isRead).map((t) => [t.name, hashOf(server, t)]));
      // 보여 준 뒤에 정의가 달라졌으면 허락하지 않는다.
      if (!tools.every((t) => candidates.get(t.name) === t.hash)) throw new ApiError(409, 'mcp_tools_changed', '도구가 바뀌었어요. 다시 확인해 주세요.');
      await tx.update(mcpUserServers).set({ askReads: tools.length === 0 }).where(and(eq(mcpUserServers.userId, userId), eq(mcpUserServers.id, server.id)));
    });
    await changed(userId);
    return reply.status(204).send();
  });

  /** 「연결된 앱」의 내 서버 줄. 허락 후보의 설명은 서버가 보낸 그대로다. */
  const userViews = async (userId: string, rows: Array<typeof mcpConnections.$inferSelect>, keyId: string | undefined): Promise<McpServerView[]> => {
    const mine = await userServerRows(db, userId);
    return mine.flatMap((s) => {
      const row = rows.find((r) => r.serverId === s.id);
      if (!row) return [];
      const server = userServerConfig(s);
      const tools = (row.tools ?? []) as McpTool[];
      const usable = usableTools(server, tools);
      const lost = (row.keyRecord as VaultRecord | null)?.key_id !== keyId;
      return [{
        id: s.id,
        name: s.name,
        auth: server.auth,
        status: lost ? ('reconnect' as const) : row.status,
        peerShare: row.peerShare,
        user: true,
        host: new URL(s.url).host,
        readTools: usable.filter(isRead).map((t) => ({ name: t.name, title: toolTitle(t), description: t.description ?? '', hash: hashOf(server, t), allowed: !s.askReads })),
        askTools: usable.filter((t) => !isRead(t)).map((t) => ({ name: t.name, title: toolTitle(t), description: t.description ?? '' })),
        skippedTools: tools.length - usable.length,
      }];
    });
  };

  // 세션이 없는 입구라 연결을 만들지 않는다: 승인 코드를 흐름 행에 두고 일회용 표만 낸다. 쿼리는 로그에 남기지 않는다.
  app.get('/v1/mcp/callback', async (req, reply) => {
    if (!(await enabled())) return reply.status(404).send();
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

  const userMetadata = async (server: McpServerConfig) => {
    const found = await discoverUser(server, userFetch);
    if (typeof found === 'string') throw new McpUserError('mcp_auth_unsupported');
    return { metadata: found.metadata, resource: server.url };
  };

  route('POST', '/v1/mcp/complete', async (req, reply, userId, sessionId) => {
    if (!(await enabled())) throw notFound();
    const body = req.body;
    if (!isObject(body) || !onlyKeys(body, ['ticket', 'appVerifier']) || typeof body.ticket !== 'string' || typeof body.appVerifier !== 'string') throw invalid();
    // 시작한 세션만 끝낼 수 있다. 표는 한 번만 쓴다.
    const [flow] = await db
      .update(mcpFlows)
      .set({ ticket: null })
      .where(and(eq(mcpFlows.ticket, body.ticket), eq(mcpFlows.userId, userId), eq(mcpFlows.sessionId, sessionId), eq(mcpFlows.appChallenge, s256(body.appVerifier)), isNotNull(mcpFlows.code), gt(mcpFlows.expiresAt, new Date(now()))))
      .returning();
    if (!flow) throw notFound();
    const server = await serverOf(userId, flow.serverId);
    try {
      const key = await accessibleKey(userId);
      const { metadata, resource } = server.user ? await userMetadata(server) : await discover(server, fetch);
      if (metadata.issuer !== flow.issuer) throw new Error('issuer');
      const client = await clientFor({ db, settings, server, metadata, redirectUri, fetch: fetchFor(server) });
      if (flow.codeVerifier === NODE_FLOW) {
        await completeNode(userId, server, { metadata, client, ...(resource ? { resource } : {}) }, { state: flow.state, code: flow.code! });
        return reply.status(204).send();
      }
      const exchanged = await exchangeCode({ metadata, client, ...(resource ? { resource } : {}), code: flow.code!, codeVerifier: flow.codeVerifier, redirectUri, fetch: fetchFor(server), now: now() });
      // 노드가 있는데 여기까지 온 것은 노드가 들 수 없는 앱이다.
      const secret: McpSecret = ctx.vault!.secrets.connected ? { ...exchanged, sealed: true } : exchanged;
      if (server.user) {
        const asOAuth: McpServerConfig = { ...server, auth: 'oauth' };
        const tools = await probe(asOAuth, secret.access, userFetch);
        if (tools === 'unauthorized') throw new Error('unauthorized');
        await keepMcp(attachDeps(), { userId, keyId: key.keyId }, asOAuth, secret, tools);
      } else await save(userId, key.keyId, server, secret);
    } catch (e) {
      if (server.user) await dropUnconnected(db, userId, server.id);
      const known = userFailure(e);
      if (known) throw known;
      warn(server, 'complete', e);
      throw failed();
    } finally {
      await db.delete(mcpFlows).where(eq(mcpFlows.state, flow.state));
    }
    return reply.status(204).send();
  });

  route('PATCH', '/v1/mcp/:serverId', async (req, reply, userId) => {
    if (!ctx.connect.enabled) throw notFound();
    const serverId = paramId(req);
    const body = req.body;
    const peerShare = isObject(body) && onlyKeys(body, ['peerShare']) ? PEER_SHARES.find((p) => p === body.peerShare) : undefined;
    if (!peerShare) throw invalid();
    await db.transaction(async (tx) => {
      const where = and(eq(mcpConnections.userId, userId), eq(mcpConnections.serverId, serverId));
      const [row] = await tx.select({ peerShare: mcpConnections.peerShare }).from(mcpConnections).where(where).for('update');
      if (!row) throw notFound();
      if (peerShare === 'never' && row.peerShare !== 'never') await bumpShareVersion(tx, userId);
      await tx.update(mcpConnections).set({ peerShare }).where(where);
    });
    return reply.status(204).send();
  });

  // 목록에서 빠진 서버의 연결도 끊을 수 있어야 해서 서버 설정을 보지 않는다.
  route('DELETE', '/v1/mcp/:serverId', async (req, reply, userId) => {
    if (!ctx.connect.enabled) throw notFound();
    if (!(await detachMcp({ db, redis: ctx.redis, queue: ctx.connectQueue }, userId, paramId(req)))) throw notFound();
    return reply.status(204).send();
  });
}
