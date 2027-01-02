import { randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { permissionRequests, sessions, tasks, type TakeoverData } from '@pickle/db';
import { claimTakeover, closeTakeover, extendTakeover, isSuspended, limitNow } from '@pickle/events';
import {
  LIVE_ACTIVITY_PATH,
  LIVE_ASK_TTL_SECONDS,
  LIVE_GONE_STATUS,
  LIVE_LEFT_PATH,
  LIVE_SESSIONS_PATH,
  LIVE_TOKEN_BYTES,
  LIVE_TOKEN_TTL_SECONDS,
  TAKEOVER_IDLE,
  TAKEOVER_PREPARE,
  TAKEOVER_VIEWING,
  LIVE_ASK_FULL,
  liveAskKey,
  liveConnKey,
  liveLeaseKey,
  liveTokenKey,
  liveViewSeqKey,
  liveViewUrl,
  reportEveryMs,
  takeoverChannel,
  type LiveActivityRequest,
  type LiveConnValue,
  type LiveDeadline,
  type LiveSessionResponse,
  type LiveTokenValue,
  type LiveViewResponse,
  type LiveViewStatus,
  type TakeoverAnswerResponse,
  type TaskTakeoverResponse,
  TAKEOVER_UNLIMITED_SECONDS,
} from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { RateLimiter } from '../rateLimit.js';
import { sha256Hex } from '../session.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const LIVE_PREPARE_PER_MINUTE = 10;
export const LIVE_VIEW_PER_MINUTE = 30;
export const TASK_TAKEOVER_PER_MINUTE = 60;
/** 조작이 있은 지 이보다 오래됐다는 말은 받지 않는다. */
const MAX_IDLE_MS = 24 * 3600 * 1000;
/** 프록시를 지난 요청에 붙는 헤더. live 는 compose 네트워크에서 api 를 바로 부른다. */
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded', 'cf-connecting-ip'];

/** 일회용 토큰의 값. 발급한 로그인 세션이 살아 있어야 교환된다. */
type IssuedToken = LiveTokenValue & { sessionId: string; viewOnly?: boolean };

/** 일하는 동안 보기의 중계 자격 수명. 컨테이너 최대 나이다. */
const VIEW_RELAY_SECONDS = 3600;

export function registerLiveRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, config, now } = ctx;
  const auth = requireAuth(ctx);
  const prepares = new RateLimiter(LIVE_PREPARE_PER_MINUTE, 60_000, now);
  const views = new RateLimiter(LIVE_VIEW_PER_MINUTE, 60_000, now);
  const takes = new RateLimiter(TASK_TAKEOVER_PER_MINUTE, 60_000, now);

  const notFound = () => new ApiError(404, 'request_not_found', '요청을 찾을 수 없어요.');

  /** 내 넘기기 요청. 없는 것과 남의 것은 같은 404. */
  const mine = async (userId: string, id: string) => {
    const [r] = UUID.test(id)
      ? await db
          .select({
            id: permissionRequests.id,
            status: permissionRequests.status,
            takeover: permissionRequests.takeover,
            live: sql<boolean>`${permissionRequests.holdUntil} > now()`,
          })
          .from(permissionRequests)
          .where(and(eq(permissionRequests.id, id), eq(permissionRequests.userId, userId), eq(permissionRequests.kind, 'takeover')))
          .limit(1)
      : [];
    if (!r) throw notFound();
    return r;
  };

  const handle = async (reply: FastifyReply, run: () => Promise<unknown>) => {
    try {
      return await run();
    } catch (e) {
      if (e instanceof ApiError) return sendError(reply, e);
      throw e;
    }
  };

  const limit = (limiter: RateLimiter, userId: string) => {
    const wait = limiter.hit(userId);
    if (wait !== null) throw new ApiError(429, 'rate_limited', '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) });
  };

  const connOf = async (requestId: string): Promise<LiveConnValue | null> => {
    const raw = await redis.get(liveConnKey(requestId));
    return raw ? (JSON.parse(raw) as LiveConnValue) : null;
  };

  const issueToken = async (issued: IssuedToken): Promise<string> => {
    const token = randomBytes(LIVE_TOKEN_BYTES).toString('base64url');
    await redis.set(liveTokenKey(sha256Hex(token)), JSON.stringify(issued), 'EX', LIVE_TOKEN_TTL_SECONDS);
    return liveViewUrl(config.live!.publicUrl, token);
  };

  const userLive = (run: (req: FastifyRequest<{ Params: { id: string } }>, userId: string, reply: FastifyReply) => Promise<unknown>) =>
    (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) =>
      handle(reply, async () => {
        if (!config.live) throw notFound();
        return run(req, req.auth!.userId, reply);
      });

  app.post<{ Params: { id: string } }>(
    '/v1/requests/:id/live-view/prepare',
    { preHandler: auth },
    userLive(async (req, userId, reply) => {
      limit(prepares, userId);
      const r = await mine(userId, req.params.id);
      if (r.status === 'open' && r.live) {
        // 지난 실패는 지운다. worker 가 다시 쓰기 전에 조회가 옛 오류를 읽지 않게.
        if ((await connOf(r.id))?.state === 'error') await redis.del(liveConnKey(r.id));
        await redis.publish(takeoverChannel(r.id), TAKEOVER_PREPARE);
      }
      return reply.status(202).send({});
    }),
  );

  app.get<{ Params: { id: string } }>(
    '/v1/requests/:id/live-view',
    { preHandler: auth },
    userLive(async (req, userId, reply) => {
      limit(views, userId);
      const r = await mine(userId, req.params.id);
      void reply.header('cache-control', 'no-store');
      const view = (status: LiveViewStatus, error: string | null = null, url: string | null = null): LiveViewResponse => ({ status, error, url });
      if (r.status !== 'open') return view(r.takeover?.result === 'lost' ? 'browser_gone' : 'not_pending');
      if (!r.live) return view('not_pending');
      const conn = await connOf(r.id);
      if (!conn || conn.state === 'preparing') return view('preparing');
      if (conn.state === 'error') return view('error', conn.error);
      return view('ready', null, await issueToken({ requestId: r.id, userId, sessionId: req.auth!.sessionId }));
    }),
  );

  // 일하는 동안 보기. worker 가 lease 를 잇는 동안(컴퓨터가 열려 있고 넘기는 중이 아님)만 열린다.
  const myTask = async (userId: string, id: string): Promise<string> => {
    const [t] = UUID.test(id) ? await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.id, id), eq(tasks.userId, userId))).limit(1) : [];
    if (!t) throw new ApiError(404, 'not_found', '찾을 수 없어요.');
    return t.id;
  };
  const viewable = async (taskId: string): Promise<boolean> => (await redis.exists(liveLeaseKey(taskId))) === 1;

  /** MCP 연결 작업인가. 보기는 되고 넘겨받기는 안 된다. */
  const connectTask = async (taskId: string): Promise<boolean> => {
    const [task] = await db.select({ server: tasks.mcpServerId }).from(tasks).where(eq(tasks.id, taskId));
    return !!task?.server;
  };

  app.post<{ Params: { id: string } }>(
    '/v1/tasks/:id/live-view/prepare',
    { preHandler: auth },
    userLive(async (req, userId, reply) => {
      limit(prepares, userId);
      const taskId = await myTask(userId, req.params.id);
      if (await viewable(taskId)) {
        if ((await connOf(taskId))?.state === 'error') await redis.del(liveConnKey(taskId));
        await redis.publish(takeoverChannel(taskId), TAKEOVER_PREPARE);
      }
      return reply.status(202).send({});
    }),
  );

  app.get<{ Params: { id: string } }>(
    '/v1/tasks/:id/live-view',
    { preHandler: auth },
    userLive(async (req, userId, reply) => {
      limit(views, userId);
      const taskId = await myTask(userId, req.params.id);
      void reply.header('cache-control', 'no-store');
      const kept = (await connectTask(taskId)) ? { takeover: false as const } : {};
      const view = (status: LiveViewStatus, error: string | null = null, url: string | null = null): LiveViewResponse => ({ status, error, url, ...kept });
      if (!(await viewable(taskId))) return view('not_pending');
      const conn = await connOf(taskId);
      if (!conn || conn.state === 'preparing') return view('preparing');
      if (conn.state === 'error') return view('error', conn.error);
      return view('ready', null, await issueToken({ requestId: taskId, userId, sessionId: req.auth!.sessionId, viewOnly: true }));
    }),
  );

  // 일하는 동안 직접 조작. 뜻만 남기고 worker 가 안전한 자리에서 넘긴다(명세 04 §8).
  const ACTIVE = ['queued', 'running', 'awaiting_permission'];
  const takeoverOf = async (taskId: string): Promise<TaskTakeoverResponse> => {
    const [task] = await db.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, taskId));
    if (!task || !ACTIVE.includes(task.status)) return { asked: false, requestId: null };
    const [open] = await db
      .select({ id: permissionRequests.id })
      .from(permissionRequests)
      .where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.kind, 'takeover'), eq(permissionRequests.status, 'open')))
      .limit(1);
    const asked = await redis.get(liveAskKey(taskId));
    return { asked: asked !== null, requestId: open?.id ?? null, ...(asked === LIVE_ASK_FULL && !open ? { full: true as const } : {}) };
  };
  const taskTakeover = (ask: boolean) =>
    userLive(async (req, userId, reply) => {
      limit(takes, userId);
      const taskId = await myTask(userId, req.params.id);
      void reply.header('cache-control', 'no-store');
      // 연결 작업의 화면은 넘기지 않는다(명세 23 §7).
      if (await connectTask(taskId)) return { asked: false, requestId: null };
      const before = await takeoverOf(taskId);
      // 컴퓨터가 열려 있을 때만 뜻을 받는다.
      if (ask && !before.requestId && (await viewable(taskId))) {
        await redis.set(liveAskKey(taskId), '1', 'EX', LIVE_ASK_TTL_SECONDS);
        return takeoverOf(taskId);
      }
      return before;
    });
  app.post<{ Params: { id: string } }>('/v1/tasks/:id/takeover', { preHandler: auth }, taskTakeover(true));
  app.get<{ Params: { id: string } }>('/v1/tasks/:id/takeover', { preHandler: auth }, taskTakeover(false));

  // 「다 했어요」·「그만두기」. live 설정이 없어도 열려 있는 카드는 닫을 수 있다.
  for (const [path, result] of [['done', 'done'], ['dismiss', 'dismissed']] as const) {
    app.post<{ Params: { id: string } }>(`/v1/requests/:id/takeover/${path}`, { preHandler: auth }, (req, reply) =>
      handle(reply, async (): Promise<TakeoverAnswerResponse> => {
        const { userId } = req.auth!;
        const r = await mine(userId, req.params.id);
        const closed = await closeTakeover(db, redis, { requestId: r.id, userId, result, answeredBy: 'app' });
        return { request: closed ? 'answered' : 'closed' };
      }),
    );
  }

  // ── live → api 내부 API ──
  const internal = (path: string, run: (body: Record<string, unknown>) => Promise<LiveSessionResponse | LiveDeadline | Record<string, never> | null>) =>
    app.post(path, (req, reply) =>
      handle(reply, async () => {
        // 공개 도메인(프록시)으로 온 요청에는 있는지도 알리지 않는다.
        const publicHost = new URL(config.publicBaseUrl).host;
        if (!config.live || req.headers.host === publicHost || PROXY_HEADERS.some((h) => req.headers[h] !== undefined)) return reply.status(404).send();
        const given = Buffer.from(req.headers.authorization ?? '');
        const expected = Buffer.from(`Bearer ${config.live.internalToken}`);
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reply.status(401).send();
        const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
        const out = await run(body);
        return out ?? reply.status(LIVE_GONE_STATUS).send();
      }),
    );
  const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');

  internal(LIVE_SESSIONS_PATH, async (body) => {
    const { token } = body;
    if (typeof token !== 'string' || token.length === 0 || token.length > 200) throw invalid();
    const raw = await redis.getdel(liveTokenKey(sha256Hex(token)));
    if (!raw) return null;
    const { requestId, userId, sessionId, viewOnly } = JSON.parse(raw) as IssuedToken;
    const [alive] = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date(now()))))
      .limit(1);
    if (!alive || (await isSuspended(db, userId))) return null;
    const conn = await connOf(requestId);
    if (conn?.state !== 'ready') return null;
    const envDrive = config.live!.driveSeconds;
    if (viewOnly) {
      const driveSeconds = (await limitNow(db, 'takeoverDriveSeconds', envDrive === TAKEOVER_UNLIMITED_SECONDS ? null : envDrive)) ?? TAKEOVER_UNLIMITED_SECONDS;
      await redis.publish(takeoverChannel(requestId), TAKEOVER_VIEWING);
      const seq = await redis.multi().incr(liveViewSeqKey(requestId)).expire(liveViewSeqKey(requestId), VIEW_RELAY_SECONDS).exec();
      return {
        requestId,
        session: Number(seq![0]![1]),
        connection: conn.connection,
        ice: await ctx.relay!.issue({ userId, requestId, expiresAt: new Date(now() + VIEW_RELAY_SECONDS * 1000) }),
        remainingMs: VIEW_RELAY_SECONDS * 1000,
        capped: true,
        reportEveryMs: reportEveryMs(driveSeconds),
        viewOnly: true,
      };
    }
    const [row] = await db.select({ takeover: permissionRequests.takeover }).from(permissionRequests).where(eq(permissionRequests.id, requestId));
    if (!row) return null;
    const ice = await ctx.relay!.issue({ userId, requestId, expiresAt: new Date((row.takeover as TakeoverData).capAt) });
    const claim = await claimTakeover(db, redis, { userId, requestId, driveSeconds: envDrive });
    if (!claim) return null;
    return {
      requestId,
      session: claim.session,
      connection: conn.connection,
      ice,
      remainingMs: claim.remainingMs,
      capped: claim.capped,
      reportEveryMs: reportEveryMs(claim.driveSeconds),
      extension: { driveMs: claim.driveSeconds * 1000, capInMs: claim.capInMs },
    };
  });

  internal(LIVE_LEFT_PATH, async (body) => {
    const { requestId } = body;
    if (typeof requestId !== 'string' || !UUID.test(requestId)) throw invalid();
    await redis.publish(takeoverChannel(requestId), TAKEOVER_IDLE);
    return {};
  });

  internal(LIVE_ACTIVITY_PATH, async (body) => {
    const { requestId, session, idleMs } = body as Partial<Record<keyof LiveActivityRequest, unknown>>;
    if (typeof requestId !== 'string' || !UUID.test(requestId) || !Number.isSafeInteger(session) || (session as number) < 1) throw invalid();
    if (typeof idleMs !== 'number' || !(idleMs >= 0 && idleMs <= MAX_IDLE_MS)) throw invalid();
    const row = await extendTakeover(db, redis, { requestId, session: session as number, idleMs, driveSeconds: config.live!.driveSeconds });
    return row ? { remainingMs: row.remainingMs, capped: row.capped } : null;
  });
}
