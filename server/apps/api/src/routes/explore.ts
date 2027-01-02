// 둘러보기 `/v1/explore`(명세 06 §4·§11, #481). 「제안」은 worker 가 만든다(`apps/worker/src/chat/explore.ts`).
import { and, asc, eq, gte, inArray, isNull, lte, max, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { exploreCards, tasks, taskSteps, users, type DbExecutor } from '@pickle/db';
import { EXPLORE_CATEGORIES, EXPLORE_WANT_KEY, exploreDailyKey, explorePendingKey, localDay, type ExploreCategory, type ExploreGroup, type ExploreResponse, type ExploreStartResponse, type WireExploreCard } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { CATEGORY_CARDS, POPULAR_CARDS, POPULAR_MIN_CATEGORIES, popularCategories, startersFor, type FixedCard } from '../exploreCatalog.js';
import { ApiError, sendError } from '../http.js';
import { sendUserMessage } from '../userMessage.js';
import { limitNow } from '@pickle/events';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 새로 고침을 막지 않을 때 알리는 남은 수. 앱은 0 인지만 본다. */
const REFRESHES_UNLIMITED = 2_147_483_647;
/** 앱의 되돌리기는 5초다. 오가는 시간을 더해 받는다. */
const RESTORE_WINDOW_MS = 60_000;
/** 「제안」을 새로 만들지 못한 날에 앞선 것을 보이는 기한. */
const SUGGESTION_DAYS = 7;
const DAY_MS = 86_400_000;

const notFound = new ApiError(404, 'not_found', '찾을 수 없어요.');

export function registerExploreRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;
  const auth = requireAuth(ctx);
  const mine = (id: string, userId: string) => and(eq(exploreCards.id, id), eq(exploreCards.userId, userId));

  const dayOf = async (userId: string) => {
    const [u] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1);
    return localDay(now(), u?.timezone ?? 'Asia/Seoul');
  };
  const refreshKey = (userId: string, day: string) => `pickle:explore:refresh:${userId}:${day}`;

  const requestSuggestions = async (userId: string) => {
    await redis.set(explorePendingKey(userId), '1', 'EX', 300);
    await redis.sadd(EXPLORE_WANT_KEY, userId);
  };

  /** 작업이 처음 연 주소(최근 24시간, 부탁 작업 제외). */
  const firstOpens = async () => {
    const rows = await db
      .selectDistinctOn([taskSteps.taskId], { userId: tasks.userId, url: sql<string | null>`${taskSteps.input}->>'url'` })
      .from(taskSteps)
      .innerJoin(tasks, eq(tasks.id, taskSteps.taskId))
      .where(and(eq(taskSteps.tool, 'browser_open'), isNull(tasks.peerErrandId), gte(tasks.queuedAt, new Date(now() - DAY_MS))))
      .orderBy(taskSteps.taskId, asc(taskSteps.seq));
    return rows.flatMap((r) => (r.url ? [{ userId: r.userId, url: r.url }] : []));
  };

  /** 그날의 정해 둔 카드를 행으로 만든다(지우기·시작하기가 id 로 가리킨다). */
  const ensureFixed = async (tx: DbExecutor, userId: string, day: string, group: ExploreGroup | 'category', cards: FixedCard[], category?: ExploreCategory) => {
    const keys = cards.map((c) => c.key);
    const where = and(eq(exploreCards.userId, userId), eq(exploreCards.createdOn, day), inArray(exploreCards.textKey, keys));
    const have = new Set((await tx.select({ key: exploreCards.textKey }).from(exploreCards).where(where)).map((r) => r.key));
    const missing = cards.filter((c) => !have.has(c.key));
    if (missing.length > 0) await tx.insert(exploreCards).values(missing.map(({ key, ...c }) => ({ ...c, userId, group, category, createdOn: day, textKey: key })));
    const rows = await tx.select().from(exploreCards).where(where);
    return keys.flatMap((k) => rows.find((r) => r.textKey === k && !r.dismissedAt) ?? []);
  };

  const wire = (r: typeof exploreCards.$inferSelect): WireExploreCard => ({
    id: r.id,
    group: r.group as ExploreGroup,
    title: r.title,
    body: r.body,
    message: r.message,
    ...(r.category ? { category: r.category as ExploreCategory } : {}),
    ...(r.likedAt ? { liked: true } : {}),
  });

  const refreshesPerDay = () => limitNow(ctx.db, 'exploreRefreshesPerDay', ctx.config.exploreRefreshesPerDay);

  const list = async (userId: string, day: string): Promise<ExploreResponse> => {
    const popular = popularCategories(await firstOpens());
    const [group, fixed]: [ExploreGroup, FixedCard[]] =
      popular.length >= POPULAR_MIN_CATEGORIES ? ['popular', popular.map((c) => POPULAR_CARDS[c])] : ['starter', startersFor(userId, day)];
    const { rows, sorted } = await db.transaction(async (tx) => {
      // 함께 온 요청이 같은 카드를 두 번 만들지 않게.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`explore:${userId}`}))`);
      const first = await ensureFixed(tx, userId, day, group, fixed);
      const suggestions = and(eq(exploreCards.userId, userId), eq(exploreCards.group, 'suggestion'));
      const since = new Date(Date.parse(day) - (SUGGESTION_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
      const [latest] = await tx.select({ day: max(exploreCards.createdOn) }).from(exploreCards).where(and(suggestions, gte(exploreCards.createdOn, since), lte(exploreCards.createdOn, day)));
      const suggested = latest?.day
        ? await tx.select().from(exploreCards).where(and(suggestions, eq(exploreCards.createdOn, latest.day), isNull(exploreCards.dismissedAt))).orderBy(asc(exploreCards.title), asc(exploreCards.id))
        : [];
      const sorted: (typeof exploreCards.$inferSelect)[] = [];
      for (const category of EXPLORE_CATEGORIES) sorted.push(...(await ensureFixed(tx, userId, day, 'category', [...CATEGORY_CARDS[category]], category)));
      return { rows: [...first, ...suggested], sorted };
    });
    const used = Number((await redis.get(refreshKey(userId, day))) ?? 0);
    const perDay = await refreshesPerDay();
    return {
      cards: rows.map(wire),
      categoryCards: sorted.map(wire),
      pending: (await redis.exists(explorePendingKey(userId))) === 1,
      refreshesLeft: perDay === null ? REFRESHES_UNLIMITED : Math.max(perDay - used, 0),
    };
  };

  /** 연결 기능이 꺼진 배포에는 아무것도 만들지 않는다. */
  const enabled = async (_req: FastifyRequest, reply: FastifyReply) => {
    if (!ctx.connect.enabled) return sendError(reply, notFound);
  };

  app.get('/v1/explore', { preHandler: auth }, async (req): Promise<ExploreResponse> => {
    if (!ctx.connect.enabled) return { cards: [], categoryCards: [], pending: false, refreshesLeft: 0 };
    const userId = req.auth!.userId;
    const day = await dayOf(userId);
    // 「제안」은 하루 한 번: 그날 처음 볼 때 만든다.
    if ((await redis.set(exploreDailyKey(userId, day), '1', 'EX', 2 * 86_400, 'NX')) === 'OK') await requestSuggestions(userId);
    return list(userId, day);
  });

  app.post('/v1/explore/refresh', { preHandler: [auth, enabled] }, async (req): Promise<ExploreResponse> => {
    const userId = req.auth!.userId;
    const day = await dayOf(userId);
    const key = refreshKey(userId, day);
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 2 * 86_400);
    // 넘으면 새로 만들지 않고 지금 것을 준다.
    const perDay = await refreshesPerDay();
    if (perDay === null || count <= perDay) {
      await redis.set(exploreDailyKey(userId, day), '1', 'EX', 2 * 86_400);
      await requestSuggestions(userId);
    }
    return list(userId, day);
  });

  app.post<{ Params: { id: string } }>('/v1/explore/:id/start', { preHandler: [auth, enabled] }, async (req, reply) => {
    const { id } = req.params;
    const clientId = (req.body as { clientId?: unknown } | null)?.clientId;
    if (typeof clientId !== 'string' || !UUID.test(clientId)) return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    const userId = req.auth!.userId;
    const [c] = UUID.test(id) ? await db.select().from(exploreCards).where(and(mine(id, userId), isNull(exploreCards.dismissedAt))) : [];
    if (!c || !c.message) return sendError(reply, notFound);
    // 「제안」의 글은 모델이 지었다: 표시가 있는 말은 `quote` 검사에서 사용자의 말로 치지 않는다.
    const sent = await sendUserMessage(ctx, userId, { text: c.message, ...(c.group === 'suggestion' ? { fromExplore: true as const } : {}) }, clientId, [], undefined, false);
    if (!sent.ok) {
      return sendError(reply, sent.code === 'rate_limited' ? new ApiError(429, sent.code, '잠시 뒤에 다시 해 주세요.') : new ApiError(409, sent.code, '피클 설정을 먼저 마쳐 주세요.'));
    }
    await sent.enqueue();
    return { messageId: sent.messageId } satisfies ExploreStartResponse;
  });

  // 좋아요는 「제안」에만 한다. 다음 제안을 만들 때 참고한다.
  const like = async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, likedAt: Date | null) => {
    const { id } = req.params;
    const found = UUID.test(id)
      ? await db.update(exploreCards).set({ likedAt }).where(and(mine(id, req.auth!.userId), eq(exploreCards.group, 'suggestion'), isNull(exploreCards.dismissedAt))).returning({ id: exploreCards.id })
      : [];
    return found.length > 0 ? reply.status(204).send() : sendError(reply, notFound);
  };
  app.post<{ Params: { id: string } }>('/v1/explore/:id/like', { preHandler: [auth, enabled] }, (req, reply) => like(req, reply, new Date(now())));
  app.delete<{ Params: { id: string } }>('/v1/explore/:id/like', { preHandler: [auth, enabled] }, (req, reply) => like(req, reply, null));

  app.delete<{ Params: { id: string } }>('/v1/explore/:id', { preHandler: [auth, enabled] }, async (req, reply) => {
    const { id } = req.params;
    const found = UUID.test(id)
      ? await db.update(exploreCards).set({ dismissedAt: sql`coalesce(${exploreCards.dismissedAt}, ${new Date(now()).toISOString()}::timestamptz)` }).where(mine(id, req.auth!.userId)).returning({ id: exploreCards.id })
      : [];
    return found.length > 0 ? reply.status(204).send() : sendError(reply, notFound);
  });

  app.post<{ Params: { id: string } }>('/v1/explore/:id/restore', { preHandler: [auth, enabled] }, async (req, reply) => {
    const { id } = req.params;
    const [c] = UUID.test(id) ? await db.select().from(exploreCards).where(mine(id, req.auth!.userId)) : [];
    if (!c) return sendError(reply, notFound);
    if (c.dismissedAt && now() - c.dismissedAt.getTime() > RESTORE_WINDOW_MS) return sendError(reply, new ApiError(409, 'too_late', '이제 되돌릴 수 없어요.'));
    await db.update(exploreCards).set({ dismissedAt: null }).where(eq(exploreCards.id, c.id));
    return reply.status(204).send();
  });
}
