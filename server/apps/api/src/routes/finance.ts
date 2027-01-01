// 금융 계좌 연결(읽기, 명세 21 §16.36). 은행 로그인은 업체의 연결 화면에서 하고, 코드 교환·저장·해제는 worker 가 한다.
// 업체를 고르지 않은 서버에서는 전부 404 다.
import { and, asc, eq, gt, isNotNull, isNull, ne } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { appendEvent, financeConnections, financeFlows } from '@pickle/db';
import { bumpShareVersion, publishEnvelope, type Envelope } from '@pickle/events';
import { APP_PLATFORMS, PEER_SHARES, type FinanceResponse, type WireFinanceConnection } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { appHref } from '../appLinks.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { randomToken, s256 } from '../idp.js';
import { RateLimiter } from '../rateLimit.js';
import { isObject, onlyKeys } from '../vaultItems.js';
import { accessibleVaultKey } from './vaultAccess.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const FLOW_TTL_MS = 10 * 60_000;
/** 앱이 `/app/connect` 의 표를 어느 쪽에 낼지 가리는 앞말. */
const TICKET_PREFIX = 'fin.';

const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const limited = (wait: number) => new ApiError(429, 'rate_limited', '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) });

type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string, sessionId: string) => Promise<unknown>;

export function registerFinanceRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now, config } = ctx;
  const auth = requireAuth(ctx);
  const starts = new RateLimiter(10, 60_000, now);
  const callbacks = new RateLimiter(60, 10 * 60_000, now);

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

  const provider = () => {
    if (!ctx.finance || !ctx.vault) throw new ApiError(404, 'finance_unavailable', '지금은 연결할 수 없어요.');
    return ctx.finance;
  };
  const redirectUri = `${config.publicBaseUrl}/finance/callback`;

  const wire = (row: typeof financeConnections.$inferSelect): WireFinanceConnection => ({
    id: row.id,
    institution: row.institution,
    status: row.status,
    accounts: row.accounts.map(({ name, kind, last4 }) => ({ name, kind, last4 })),
    peerShare: row.peerShare,
  });

  const emit = async (userId: string, connectionId: string) => {
    const ev = await appendEvent(db, userId, 'connection.updated', { connectionId });
    await publishEnvelope(redis, userId, { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } as Envelope);
  };

  const mine = (userId: string, id: string) => {
    if (!UUID.test(id)) throw notFound();
    return and(eq(financeConnections.id, id), eq(financeConnections.userId, userId));
  };
  const idOf = (req: FastifyRequest) => (req.params as { id: string }).id;

  route('GET', '/v1/finance', async (_req, _reply, userId): Promise<FinanceResponse> => {
    const rows = await db.select().from(financeConnections).where(eq(financeConnections.userId, userId)).orderBy(asc(financeConnections.createdAt), asc(financeConnections.id));
    return { available: !!ctx.finance && !!ctx.vault && ctx.canRead(userId), connections: rows.map(wire) };
  });

  route('POST', '/v1/finance/start', async (req, _reply, userId, sessionId) => {
    const p = provider();
    if (!ctx.canRead(userId)) throw new ApiError(404, 'finance_unavailable', '지금은 연결할 수 없어요.');
    const body = req.body;
    if (!isObject(body) || !onlyKeys(body, ['appChallenge', 'platform']) || typeof body.appChallenge !== 'string' || !CHALLENGE.test(body.appChallenge)) throw invalid();
    const platform = APP_PLATFORMS.find((x) => x === body.platform) ?? null;
    if (body.platform !== undefined && !platform) throw invalid();
    const wait = starts.hit(userId);
    if (wait !== null) throw limited(wait);
    await accessibleVaultKey(ctx, userId);
    const state = randomToken();
    await db.insert(financeFlows).values({ state, userId, sessionId, appChallenge: body.appChallenge, platform, expiresAt: new Date(now() + FLOW_TTL_MS) });
    return { url: p.linkUrl({ state, redirectUri }) };
  });

  // 세션이 없는 입구라 연결을 만들지 않는다: 코드를 흐름 행에 두고 일회용 표만 낸다. 쿼리는 로그에 남기지 않는다.
  app.get('/finance/callback', async (req, reply) => {
    if (!ctx.finance) return reply.status(404).send();
    const wait = callbacks.hit(`ip:${req.ip}`);
    if (wait !== null) return sendError(reply, limited(wait));
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const q = req.query as Record<string, unknown>;
    const back = (params: URLSearchParams, platform: 'android' | 'ios' | null = null) => {
      const page = `${config.publicBaseUrl}/app/connect?${params}`;
      if (platform === 'ios') return reply.redirect(appHref(config, 'ios', '/app/connect', params) ?? page, 302);
      const android = /Android/i.test(req.headers['user-agent'] ?? '');
      return reply.redirect(android ? (appHref(config, 'android', '/app/connect', params, `S.browser_fallback_url=${encodeURIComponent(page)};`) ?? page) : page, 302);
    };
    if (typeof q.state !== 'string') return back(new URLSearchParams({ error: 'state_expired' }));
    const fresh = and(eq(financeFlows.state, q.state), isNull(financeFlows.code), isNull(financeFlows.ticket), gt(financeFlows.expiresAt, new Date(now())));
    if (typeof q.code !== 'string' || !q.code || q.code.length > 2000) {
      const [dropped] = await db.delete(financeFlows).where(fresh).returning({ platform: financeFlows.platform });
      return back(new URLSearchParams({ error: dropped ? 'access_denied' : 'state_expired' }), dropped?.platform);
    }
    const ticket = `${TICKET_PREFIX}${randomToken()}`;
    const [flow] = await db.update(financeFlows).set({ code: q.code, ticket }).where(fresh).returning({ platform: financeFlows.platform });
    return flow ? back(new URLSearchParams({ t: ticket }), flow.platform) : back(new URLSearchParams({ error: 'state_expired' }));
  });

  route('POST', '/v1/finance/complete', async (req, reply, userId, sessionId) => {
    provider();
    const body = req.body;
    if (!isObject(body) || !onlyKeys(body, ['ticket', 'appVerifier']) || typeof body.ticket !== 'string' || typeof body.appVerifier !== 'string') throw invalid();
    // 시작한 세션만 끝낼 수 있다. 표는 한 번만 쓴다.
    const [flow] = await db
      .update(financeFlows)
      .set({ ticket: null, expiresAt: new Date(now() + FLOW_TTL_MS) })
      .where(and(eq(financeFlows.ticket, body.ticket), eq(financeFlows.userId, userId), eq(financeFlows.sessionId, sessionId), eq(financeFlows.appChallenge, s256(body.appVerifier)), isNotNull(financeFlows.code), gt(financeFlows.expiresAt, new Date(now()))))
      .returning({ state: financeFlows.state });
    if (!flow) throw notFound();
    await ctx.connectQueue.add('finance_link', { kind: 'finance_link', userId, state: flow.state }, { jobId: `finance-link-${flow.state}` });
    return reply.status(202).send({});
  });

  route('PATCH', '/v1/finance/:id', async (req, _reply, userId): Promise<WireFinanceConnection> => {
    const body = req.body;
    const peerShare = isObject(body) && onlyKeys(body, ['peerShare']) ? PEER_SHARES.find((x) => x === body.peerShare) : undefined;
    if (!peerShare) throw invalid();
    const where = mine(userId, idOf(req));
    return db.transaction(async (tx) => {
      const [row] = await tx.select().from(financeConnections).where(where).for('update');
      if (!row) throw notFound();
      if (peerShare === 'never' && row.peerShare !== 'never') await bumpShareVersion(tx, userId);
      await tx.update(financeConnections).set({ peerShare }).where(where);
      return wire({ ...row, peerShare });
    });
  });

  // 업체 설정을 뺀 뒤에도 끊을 수 있다.
  route('DELETE', '/v1/finance/:id', async (req, reply, userId) => {
    const where = mine(userId, idOf(req));
    const id = await db.transaction(async (tx) => {
      // 여기서 바로 읽기와 말하기가 멈추고 계좌 목록이 지워진다. 업체 쪽 해제는 worker 가 한다.
      const [row] = await tx.update(financeConnections).set({ status: 'disconnecting', accounts: [], peerShare: 'never', unlinkAt: new Date(now()) }).where(and(where, ne(financeConnections.status, 'disconnecting'))).returning({ id: financeConnections.id });
      if (row) await bumpShareVersion(tx, userId);
      return row?.id;
    });
    if (id) {
      await emit(userId, id);
      await ctx.connectQueue.add('finance_unlink', { kind: 'finance_unlink', userId, connectionId: id }, { jobId: `finance-unlink-${id}` });
    }
    return reply.status(202).send({});
  });
}
