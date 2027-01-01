import { nodeNaver } from '@pickle/core/connect/imap.js';
import { dropSealedSetup, readSealedSetup } from '@pickle/core/connect/setupSealed.js';
import { activeNaverSetup, createNaverSetup } from '@pickle/core/connect/setupTask.js';
import { APP_PLATFORMS, type AppPlatform } from '@pickle/protocol';
import { postMessage } from '@pickle/events';
// 메일·일정 연결(명세 06 §4·§11). api 는 토큰·비밀번호를 만지지 않는다: 교환·로그인·저장·회수는 worker 의 `connect` 작업이 한다.
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { appendEvent, connectFlows, connections, pendingActions, syncJobs, users } from '@pickle/db';
import { bumpShareVersion, publishEnvelope, type Envelope } from '@pickle/events';
import { actionModes, availableProviders, parseActionModes, googleScopes, NAVER_FLOW, NAVER_SITE, naverEmail, PEER_SHARES, unreadScopes, type ConnectionsResponse, type ConnectProvider, MICROSOFT_SCOPES, OAUTH_PROVIDERS, type GoogleStartResponse, type OAuthProvider, type NaverFlowPayload, type NaverSetupResponse, type NaverSetupSealed, type WireConnection } from '@pickle/protocol';
import { itemBindBytes, verifyVaultSignature } from '@pickle/vault';
import { GOOGLE_PROVIDER, MICROSOFT_PROVIDER, NODE_FLOW, nodeOAuth } from '@pickle/core/connect/node.js';
import type { AppContext } from '../app.js';
import { appHref, browserPlatform } from '../appLinks.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { randomToken, s256 } from '../idp.js';
import { RateLimiter } from '../rateLimit.js';
import { isObject, onlyKeys, parseRecord } from '../vaultItems.js';
import { noAppLink, openAppPage } from './appTicket.js';
import { accessibleVaultKey } from './vaultAccess.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const FLOW_TTL_MS = 10 * 60_000;

const ERROR_TEXT: Record<string, string> = {
  access_denied: '연결을 취소했어요.',
  state_expired: '연결 시간이 지났어요. 앱에서 다시 시도해 주세요.',
  server_error: '연결 중 문제가 생겼어요.',
};

const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const limited = (wait: number) => new ApiError(429, 'rate_limited', '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) });

type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string, sessionId: string) => Promise<unknown>;

export function registerConnectionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now, config } = ctx;
  const auth = requireAuth(ctx);
  const starts = new RateLimiter(10, 60_000, now);
  const callbacks = new RateLimiter(60, 10 * 60_000, now);
  // 네이버는 요청마다 로그인해 본다. 계정이 잠기지 않게 좁게 둔다.
  const passwords = new RateLimiter(5, 10 * 60_000, now);

  const route = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, handle: Handler) =>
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

  /** 연결 기능과 그 서비스의 설정이 켜져 있을 때만. */
  const consent = (provider: OAuthProvider) => {
    const app = provider === 'google' ? ctx.connect.google : ctx.connect.microsoft;
    if (!ctx.connect.enabled || !app || !ctx.vault) throw new ApiError(404, 'connect_unavailable', '지금은 연결할 수 없어요.');
    return app;
  };

  const emit = async (userId: string, connectionId: string) => {
    const ev = await appendEvent(db, userId, 'connection.updated', { connectionId });
    await publishEnvelope(redis, userId, { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } as Envelope);
  };

  const wire = async (row: typeof connections.$inferSelect): Promise<WireConnection> => {
    const [sync] = await db.select().from(syncJobs).where(eq(syncJobs.connectionId, row.id)).orderBy(desc(syncJobs.createdAt)).limit(1);
    return {
      id: row.id,
      provider: row.provider,
      accountEmail: row.accountEmail,
      mailOn: row.mailOn,
      calendarOn: row.calendarOn,
      driveOn: row.driveOn,
      status: row.status,
      granted: { mail: (row.granted as { mail?: boolean } | null)?.mail === true, mailWrite: (row.granted as { mailWrite?: boolean } | null)?.mailWrite === true, calendar: (row.granted as { calendar?: boolean } | null)?.calendar === true, ...(row.provider === 'google' && ctx.connect.google?.driveUrl ? { drive: (row.granted as { drive?: boolean } | null)?.drive === true } : {}) },
      sync: sync ? { status: sync.status, done: sync.done, total: sync.total } : null,
      peerShare: row.peerShare,
      actions: actionModes(row.actions),
    };
  };

  const phoneModes = async (userId: string) => {
    const [user] = await db.select({ saved: users.phoneActions }).from(users).where(eq(users.id, userId)).limit(1);
    return actionModes(user?.saved);
  };

  const mine = async (userId: string, id: string) => {
    if (!UUID.test(id)) throw notFound();
    const [row] = await db.select().from(connections).where(and(eq(connections.id, id), eq(connections.userId, userId))).limit(1);
    if (!row) throw notFound();
    return row;
  };
  const idOf = (req: FastifyRequest) => (req.params as { id: string }).id;

  /** 「다시 연결」의 대상. 연결 id 나 그 연결 카드의 actionId 로 온다. */
  const reconnectTarget = async (userId: string, body: Record<string, unknown>, provider: ConnectProvider): Promise<string | null> => {
    let id: unknown = body.connectionId;
    if (id === undefined && body.actionId !== undefined) {
      if (typeof body.actionId !== 'string' || !UUID.test(body.actionId)) throw invalid();
      const [action] = await db.select().from(pendingActions).where(and(eq(pendingActions.id, body.actionId), eq(pendingActions.userId, userId), eq(pendingActions.kind, 'connect'))).limit(1);
      if (!action) throw notFound();
      // 다른 공급자의 카드로는 시작하지 않는다(네이버 카드를 모르는 옛 앱이 구글 동의 화면을 열지 않게).
      if ((action.payload as { provider?: string }).provider !== provider) throw invalid();
      id = (action.payload as { connectionId?: string }).connectionId;
    }
    if (id === undefined) return null;
    if (typeof id !== 'string') throw invalid();
    const row = await mine(userId, id);
    if (row.provider !== provider) throw invalid();
    return row.id;
  };

  const naverDeps = { vault: ctx.vault?.secrets ?? undefined, connect: ctx.connect };

  route('GET', '/v1/connections', async (_req, _reply, userId): Promise<ConnectionsResponse> => {
    const phoneActions = await phoneModes(userId);
    if (!ctx.connect.enabled) return { available: [], connections: [], phoneActions };
    const rows = await db.select().from(connections).where(eq(connections.userId, userId)).orderBy(asc(connections.createdAt), asc(connections.id));
    const setup = ctx.connect.naverSetup && ctx.config.live && ctx.canRead(userId) ? { naverSetup: { taskId: await activeNaverSetup(db, userId) } } : {};
    return { ...setup, ...(nodeNaver(naverDeps) ? { naverNode: true } : {}), available: ctx.canRead(userId) ? availableProviders(ctx.connect) : [], connections: await Promise.all(rows.map(wire)), reader: ctx.readerModel(userId), phoneActions };
  });

  const appUrl = (q: Record<string, string>) => `${config.publicBaseUrl}/app/connect?${new URLSearchParams(q)}`;
  for (const provider of OAUTH_PROVIDERS) {
    route('POST', `/v1/connections/${provider}/start`, async (req, _reply, userId, sessionId): Promise<GoogleStartResponse> => {
      const settings = consent(provider);
      const scope = (provider === 'google' ? googleScopes(ctx.connect.google!) : MICROSOFT_SCOPES).join(' ');
      // Microsoft 는 scope 의 `offline_access` 로 refresh token 을 받는다.
      const params = { scope, ...(provider === 'google' ? { access_type: 'offline', prompt: 'consent' } : { prompt: 'select_account' }) };
      if (!ctx.canRead(userId)) throw new ApiError(404, 'connect_unavailable', '지금은 연결할 수 없어요.');
      const body = req.body;
      if (!isObject(body) || !onlyKeys(body, ['appChallenge', 'connectionId', 'actionId', 'platform']) || typeof body.appChallenge !== 'string' || !CHALLENGE.test(body.appChallenge)) throw invalid();
      const platform = APP_PLATFORMS.find((p) => p === body.platform) ?? null;
      if (body.platform !== undefined && !platform) throw invalid();
      const wait = starts.hit(userId);
      if (wait !== null) throw limited(wait);

      const connectionId = await reconnectTarget(userId, body, provider);
      const key = await accessibleVaultKey(ctx, userId);

      const flow = { userId, provider, sessionId, connectionId, appChallenge: body.appChallenge, platform, expiresAt: new Date(now() + FLOW_TTL_MS) };
      const node = nodeOAuth(ctx.connect, provider, ctx.vault!.secrets);
      if (node) {
        // 노드가 state 와 PKCE 를 만들고 동의 주소를 준다. 승인 코드는 worker 가 노드에 넘긴다.
        const begun = await node.connected
          .oauthBegin({
            userId,
            keyId: key.keyId,
            definitions: node.definitions,
            provider: provider === 'google' ? GOOGLE_PROVIDER : MICROSOFT_PROVIDER,
            client: node.client,
            params,
            operatorState: randomToken(),
          })
          .catch(() => {
            throw new ApiError(503, 'vault_unreachable', '보안 서버에 닿지 않아요. 잠시 뒤에 다시 해 주세요.');
          });
        await db.insert(connectFlows).values({ ...flow, state: begun.state, codeVerifier: NODE_FLOW });
        return { url: begun.authorizationUrl };
      }

      const state = randomToken();
      const codeVerifier = randomToken();
      await db.insert(connectFlows).values({ ...flow, state, codeVerifier });
      const url = new URL(settings.authUrl);
      for (const [k, v] of Object.entries({
        client_id: settings.clientId,
        redirect_uri: settings.redirectUri,
        response_type: 'code',
        ...params,
        state,
        code_challenge: s256(codeVerifier),
        code_challenge_method: 'S256',
      }))
        url.searchParams.set(k, v);
      return { url: url.toString() };
    });

    // 세션이 없는 입구라 연결을 만들지 않는다: 승인 코드를 흐름 행에 두고 일회용 표만 낸다. 쿼리는 로그에 남기지 않는다.
    app.get(`/connect/${provider}/callback`, async (req, reply) => {
      if (!ctx.connect.enabled) return reply.status(404).send();
      const wait = callbacks.hit(`ip:${req.ip}`);
      if (wait !== null) return sendError(reply, limited(wait));
      reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
      const q = req.query as Record<string, unknown>;
      // 브라우저는 같은 호스트의 https 이동을 앱에 넘기지 않아 Android 에는 intent 로 보낸다. 열지 못하면 `/app/connect` 페이지가 남는다.
      // 앱이 아이폰이라고 알린 흐름은 개발용 앱 스킴을 켰을 때 그 주소로 보낸다.
      const android = /Android/i.test(req.headers['user-agent'] ?? '');
      const back = (q: Record<string, string>, platform?: AppPlatform | null) => {
        const params = new URLSearchParams(q);
        if (platform === 'ios') return reply.redirect(appHref(config, 'ios', '/app/connect', params) ?? appUrl(q), 302);
        return reply.redirect(android ? appHref(config, 'android', '/app/connect', params, `S.browser_fallback_url=${encodeURIComponent(appUrl(q))};`)! : appUrl(q), 302);
      };
      const fail = (error: string, platform?: AppPlatform | null) => back({ error }, platform);
      if (typeof q.state !== 'string') return fail('state_expired');
      // state 는 한 번만 쓴다: 코드나 표가 이미 있거나 worker 가 잡은 흐름은 건드리지 않는다.
      const fresh = and(eq(connectFlows.state, q.state), isNull(connectFlows.code), isNull(connectFlows.ticket), ne(connectFlows.codeVerifier, ''), gt(connectFlows.expiresAt, new Date(now())));
      if (typeof q.error === 'string' || typeof q.code !== 'string' || !q.code) {
        const dropped = await db.delete(connectFlows).where(fresh).returning({ platform: connectFlows.platform });
        return fail(dropped.length === 0 ? 'state_expired' : q.error === 'access_denied' ? 'access_denied' : 'server_error', dropped[0]?.platform);
      }
      // 앱은 표의 앞머리로 어느 서비스의 끝내기를 부를지 안다.
      const ticket = provider === 'microsoft' ? `ms.${randomToken()}` : randomToken();
      const [flow] = await db.update(connectFlows).set({ code: q.code, ticket }).where(fresh).returning({ platform: connectFlows.platform });
      return flow ? back({ t: ticket }, flow.platform) : fail('state_expired');
    });

    route('POST', `/v1/connections/${provider}/complete`, async (req, reply, userId, sessionId) => {
      consent(provider);
      const body = req.body;
      if (!isObject(body) || !onlyKeys(body, ['ticket', 'appVerifier']) || typeof body.ticket !== 'string' || typeof body.appVerifier !== 'string') throw invalid();
      // 시작한 세션만 끝낼 수 있다. 표는 한 번만 쓴다. worker 가 끝낼 시간을 주려고 만료를 늦춘다.
      const [flow] = await db
        .update(connectFlows)
        .set({ ticket: null, expiresAt: new Date(now() + FLOW_TTL_MS) })
        .where(
          and(
            eq(connectFlows.ticket, body.ticket),
            eq(connectFlows.userId, userId),
            eq(connectFlows.sessionId, sessionId),
            eq(connectFlows.appChallenge, s256(body.appVerifier)),
            isNotNull(connectFlows.code),
            gt(connectFlows.expiresAt, new Date(now())),
          ),
        )
        .returning({ state: connectFlows.state });
      if (!flow) throw notFound();
      await ctx.connectQueue.add('complete', { kind: 'complete', userId, flowState: flow.state }, { jobId: `complete-${flow.state}` });
      return reply.status(202).send({});
    });
  }

  // App Link 가 앱을 못 잡았을 때의 페이지. 표는 쓰지 않고 앱으로 넘기기만 한다.
  app.get('/app/connect', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const params = new URLSearchParams();
    if (q.t) params.set('t', String(q.t).slice(0, 200));
    if (q.error) params.set('error', String(q.error).slice(0, 50));
    const platform = browserPlatform(req);
    const href = appHref(config, platform, '/app/connect', params);
    return reply
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
      .type('text/html; charset=utf-8')
      .send(openAppPage(href, q.error ? (ERROR_TEXT[q.error] ?? ERROR_TEXT.server_error!) : href ? '' : noAppLink(platform)));
  });

  // 로그인 확인은 worker 가 한다. 봉한 기록은 흐름 행에 잠깐 두고 `connect` 작업에는 흐름 id 만 싣는다.
  route('POST', '/v1/connections/naver', async (req, reply, userId, sessionId) => {
    if (!ctx.connect.enabled || !ctx.vault) throw new ApiError(404, 'connect_unavailable', '지금은 연결할 수 없어요.');
    if (!ctx.canRead(userId)) throw new ApiError(404, 'connect_unavailable', '지금은 연결할 수 없어요.');
    const body = req.body;
    if (!isObject(body) || !onlyKeys(body, ['email', 'record', 'bind', 'connectionId', 'actionId', 'setupTaskId']) || typeof body.email !== 'string' || typeof body.bind !== 'string' || body.bind.length > 200) throw invalid();
    const { setupTaskId } = body;
    if (setupTaskId !== undefined && (typeof setupTaskId !== 'string' || !UUID.test(setupTaskId))) throw invalid();
    const email = naverEmail(body.email);
    if (!email) throw new ApiError(400, 'invalid_email', '네이버 메일 주소를 확인해 주세요.');
    const wait = passwords.hit(userId);
    if (wait !== null) throw limited(wait);

    const connectionId = await reconnectTarget(userId, body, 'naver');
    const key = await accessibleVaultKey(ctx, userId);
    // 노드가 드는 기록(`app_password`)은 노드를 거치는 서버만 받는다. 옛 앱의 `vault_secret` 은 그대로 받는다.
    const held = isObject(body.record) && body.record.kind === 'app_password' && nodeNaver(naverDeps);
    const owner = { userId, keyId: key.keyId, signPk: key.signPk };
    const record = held ? parseRecord(body.record, owner, 'app_password', 'naver_mail') : parseRecord(body.record, owner, 'vault_secret');
    if (!verifyVaultSignature(key.signPk, itemBindBytes({ userId, recordIds: [record.id], sites: [NAVER_SITE], allowPlain: false }), body.bind)) {
      throw new ApiError(400, 'bad_bind', '서명이 맞지 않아요.');
    }
    const state = randomToken();
    const payload: NaverFlowPayload = { email, record, bind: body.bind, ...(setupTaskId ? { setup: true } : {}) };
    await db.insert(connectFlows).values({ state, userId, sessionId, connectionId, codeVerifier: '', appChallenge: NAVER_FLOW, code: JSON.stringify(payload), expiresAt: new Date(now() + FLOW_TTL_MS) });
    await ctx.connectQueue.add('complete', { kind: 'complete', userId, flowState: state }, { jobId: `complete-${state}` });
    // 휴대폰이 받아 간 잠긴 비밀번호는 더 두지 않는다.
    if (setupTaskId) await dropSealedSetup(ctx.redis, userId, setupTaskId);
    return reply.status(202).send({});
  });

  // 네이버 메일 설정 맡기기(명세 21 §10). 작업은 worker 가 만든다.
  route('POST', '/v1/connections/naver/setup', async (req, reply, userId): Promise<unknown> => {
    if (!ctx.connect.enabled || !ctx.vault || !ctx.connect.naverSetup || !ctx.config.live || !ctx.canRead(userId)) throw new ApiError(404, 'connect_unavailable', '지금은 연결할 수 없어요.');
    const body = req.body;
    if (!isObject(body) || !onlyKeys(body, ['publicKey', 'connectionId', 'actionId']) || typeof body.publicKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.publicKey)) throw invalid();
    const wait = starts.hit(userId);
    if (wait !== null) throw limited(wait);
    const connectionId = await reconnectTarget(userId, body, 'naver');
    await accessibleVaultKey(ctx, userId);
    const { taskId, publicKey, created } = await createNaverSetup({ db, redis: ctx.redis }, { userId, connectionId, publicKey: body.publicKey });
    if (created) await ctx.connectQueue.add('naver_setup', { kind: 'naver_setup', userId, taskId });
    return reply.status(202).send({ taskId, publicKey } satisfies NaverSetupResponse);
  });

  route('GET', '/v1/connections/naver/setup/:id', async (req, _reply, userId): Promise<NaverSetupSealed> => {
    const sealed = await readSealedSetup(ctx.redis, userId, idOf(req));
    if (!sealed) throw notFound();
    return sealed;
  });

  // 휴대폰에서 그만뒀다. 만든 비밀번호는 네이버에 남는다.
  route('DELETE', '/v1/connections/naver/setup/:id', async (req, reply, userId) => {
    const id = idOf(req);
    if (await dropSealedSetup(ctx.redis, userId, id)) {
      await postMessage(db, ctx.redis, { userId, role: 'pickle', kind: 'text', body: { text: '네이버 메일 설정을 그만뒀어요. 네이버에 만들어진 「Pickle」 애플리케이션 비밀번호는 지워 주세요.' }, clientId: `naver-setup-dropped:${id}` });
    }
    return reply.status(204).send();
  });

  route('DELETE', '/v1/connections/:id', async (req, reply, userId) => {
    if (!ctx.connect.enabled) throw notFound();
    const row = await mine(userId, idOf(req));
    const deleteMemories = (req.query as { memories?: string }).memories === 'delete';
    // 같은 서비스의 계정은 함께 끊는다. 여기서 바로 「끊는중」이 되어 이 연결을 쓰는 일이 멈추고, 정리가 다시 넣을 수 있게 부탁을 행에 남긴다.
    const ids = await db.transaction(async (tx) => {
      const same = (await tx.select({ id: connections.id }).from(connections).where(and(eq(connections.userId, userId), eq(connections.provider, row.provider))).orderBy(connections.id).for('update')).map((c) => c.id);
      await tx.update(connections).set({ status: 'disconnecting', cursors: { disconnect: { at: new Date(now()).toISOString(), deleteMemories } } }).where(inArray(connections.id, same));
      await tx.update(syncJobs).set({ status: 'cancelled', pendingIds: null }).where(and(inArray(syncJobs.connectionId, same), inArray(syncJobs.status, ['queued', 'reading', 'stopped'])));
      await bumpShareVersion(tx, userId);
      return same;
    });
    for (const connectionId of ids) {
      await emit(userId, connectionId);
      await ctx.connectQueue.add('disconnect', { kind: 'disconnect', userId, connectionId, deleteMemories }, { jobId: `disconnect-${connectionId}` });
    }
    return reply.status(202).send({});
  });

  // 휴대폰 캘린더는 연결이 아니라 서버의 연결 기능이 꺼져 있어도 고친다.
  route('PATCH', '/v1/connections/phone', async (req, _reply, userId) => {
    const body = req.body;
    const actions = isObject(body) && onlyKeys(body, ['actions']) ? parseActionModes(body.actions) : null;
    if (!actions) throw invalid();
    await db.update(users).set({ phoneActions: sql`${users.phoneActions} || ${JSON.stringify(actions)}::jsonb` }).where(eq(users.id, userId));
    return { phoneActions: await phoneModes(userId) };
  });

  route('PATCH', '/v1/connections/:id', async (req, _reply, userId): Promise<WireConnection> => {
    if (!ctx.connect.enabled) throw notFound();
    const body = req.body;
    if (!isObject(body) || !onlyKeys(body, ['mailOn', 'calendarOn', 'driveOn', 'peerShare', 'actions'])) throw invalid();
    const { peerShare: asked, actions: changedActions, ...switches } = body;
    const actions = changedActions === undefined ? null : parseActionModes(changedActions);
    if (changedActions !== undefined && !actions) throw invalid();
    const peerShare = PEER_SHARES.find((p) => p === asked);
    if ((asked !== undefined && !peerShare) || Object.values(switches).some((v) => typeof v !== 'boolean')) throw invalid();
    const row = await mine(userId, idOf(req));
    if (row.status === 'disconnecting') throw new ApiError(409, 'disconnecting', '끊는 중이에요.');
    const granted = row.granted as { mail?: boolean; calendar?: boolean; drive?: boolean } | null;
    if ((body.mailOn === true && !granted?.mail) || (body.calendarOn === true && !granted?.calendar) || (body.driveOn === true && !granted?.drive)) throw new ApiError(409, 'not_granted', '허용하지 않은 항목이에요. 다시 연결해 주세요.');
    const mailOn = (body.mailOn as boolean | undefined) ?? row.mailOn;
    const calendarOn = (body.calendarOn as boolean | undefined) ?? row.calendarOn;
    const driveOn = (body.driveOn as boolean | undefined) ?? row.driveOn;
    // 읽기를 끄면 자동화의 확인 위치를 버린다. 다시 켜면 그때부터 본다(명세 11 §7).
    let cursors = sql`${connections.cursors}`;
    if (row.mailOn && !mailOn) cursors = sql`${cursors} #- '{watch,mail}'`;
    if (row.calendarOn && !calendarOn) cursors = sql`${cursors} #- '{watch,calendar}'`;
    const [next] = await db.transaction(async (tx) => {
      // 좁히면 이미 만들던 상대에게 갈 말을 버린다(명세 18 §8).
      const reading = row.peerShare === 'by_level' && ((row.mailOn && !mailOn) || (row.calendarOn && !calendarOn));
      if (reading || (peerShare === 'never' && row.peerShare !== 'never')) await bumpShareVersion(tx, userId);
      return tx.update(connections).set({ mailOn, calendarOn, driveOn, cursors, ...(peerShare ? { peerShare } : {}), ...(actions ? { actions: sql`${connections.actions} || ${JSON.stringify(actions)}::jsonb` } : {}) }).where(eq(connections.id, row.id)).returning();
    });
    const stopped = row.mailOn && !mailOn
      ? await db.update(syncJobs).set({ status: 'cancelled', pendingIds: null }).where(and(eq(syncJobs.connectionId, row.id), inArray(syncJobs.status, ['queued', 'reading', 'stopped']))).returning({ id: syncJobs.id })
      : [];
    // 켠 몫(또는 메일을 끄며 함께 멈춘 몫)의 첫 읽기를 한 적이 없으면 줄 세운다(worker 의 정리가 넣는다).
    // 끝냈으면 따라잡기가 읽고, 도는 첫 읽기가 있으면 그것이 끝날 때 잇는다.
    const unread = unreadScopes(next!);
    if (((mailOn && !row.mailOn) || (calendarOn && !row.calendarOn) || stopped.length > 0) && (unread.mail || unread.calendar)) {
      const [busy] = await db.select({ id: syncJobs.id }).from(syncJobs).where(and(eq(syncJobs.connectionId, row.id), eq(syncJobs.kind, 'first'), inArray(syncJobs.status, ['queued', 'reading', 'stopped']))).limit(1);
      if (!busy) await db.insert(syncJobs).values({ connectionId: row.id, kind: 'first' });
    }
    await emit(userId, row.id);
    return wire(next!);
  });

  route('POST', '/v1/connections/:id/sync/cancel', async (req, reply, userId) => {
    if (!ctx.connect.enabled) throw notFound();
    const row = await mine(userId, idOf(req));
    await db.update(syncJobs).set({ status: 'cancelled', pendingIds: null }).where(and(eq(syncJobs.connectionId, row.id), inArray(syncJobs.status, ['queued', 'reading', 'stopped'])));
    await emit(userId, row.id);
    return reply.status(204).send();
  });
}
