// 예약 `/v1/schedules` 와 `X-Time-Zone`, 시험용 `/__dev/schedules/{id}/due`(명세 06 §11·§15, #477).
import { and, asc, desc, eq, exists, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { automationUsage, connections, heldNotices, pendingActions, scheduleRuns, schedules, suggestionSeen, users } from '@pickle/db';
import { briefingSentToday, pullSchedule, removeSchedule, ScheduleError, setTimeZone, toWireRun, toWireSchedule, UNFINISHED_RUNS, updateSchedule } from '@pickle/events';
import { isTimeZone, type ScheduleRunsResponse, type SchedulesResponse, nominalAt } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { authenticate, requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { verifyAccessToken } from '../session.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUNS_MAX = 30;

const STATUS: Record<ScheduleError['code'], number> = { invalid: 400, past: 400, not_found: 404, version: 409, limit: 409, revived: 409, disconnected: 409 };
const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');

export function registerScheduleRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis } = ctx;
  const auth = requireAuth(ctx);
  const now = () => new Date(ctx.now());

  // 세션 요청의 `X-Time-Zone` 을 사용자에게 적는다. 마지막에 적은 값과 같으면 DB 를 보지 않는다.
  const seen = new Map<string, string>();
  app.addHook('preHandler', async (req) => {
    const zone = req.headers['x-time-zone'];
    if (!ctx.connect.enabled || !isTimeZone(zone)) return;
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return;
    const check = await verifyAccessToken(ctx.config, token, ctx.now());
    if (!check.ok || seen.get(check.userId) === zone) return;
    // 끊은 세션의 토큰은 적지 않는다. 오류 응답은 라우트의 인증이 낸다.
    const info = await authenticate(ctx, req).catch(() => null);
    if (!info) return;
    await setTimeZone(db, redis, info.userId, zone, now());
    seen.set(info.userId, zone);
  });

  type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string) => Promise<unknown>;
  const route = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, handler: Handler) =>
    app.route({
      method,
      url,
      preHandler: auth,
      handler: async (req, reply) => {
        try {
          return await handler(req, reply, req.auth!.userId);
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          if (e instanceof ScheduleError) return sendError(reply, new ApiError(STATUS[e.code], e.code === 'invalid' ? 'invalid_request' : e.code, e.message));
          throw e;
        }
      },
    });

  /** 기능이 꺼진 배포에는 예약이 없다. */
  const scheduleId = (req: FastifyRequest): string => {
    const { id } = req.params as { id: string };
    if (!ctx.connect.enabled || !UUID.test(id)) throw notFound();
    return id;
  };

  route('GET', '/v1/schedules', async (_req, _reply, userId): Promise<SchedulesResponse> => {
    if (!ctx.connect.enabled) return { schedules: [], disabled: true };
    // 끝난 것은 마지막 실행이 아직 도는 동안만 보인다.
    const running = exists(db.select({ id: scheduleRuns.id }).from(scheduleRuns).where(and(eq(scheduleRuns.scheduleId, schedules.id), inArray(scheduleRuns.status, UNFINISHED_RUNS))));
    const rows = await db
      .select()
      .from(schedules)
      .where(and(eq(schedules.userId, userId), isNull(schedules.deletedAt), or(ne(schedules.state, 'ended'), running)))
      .orderBy(asc(schedules.nextAt), asc(schedules.createdAt), asc(schedules.id));
    // 준비 중인 브리핑은 `next_at` 이 이미 내일이다: 아직 보내지 않은 것의 정한 때(흩기 전)를 낸다.
    const [sending] = await db
      .select({ id: scheduleRuns.scheduleId, slot: scheduleRuns.slot, deliverAt: scheduleRuns.deliverAt })
      .from(scheduleRuns)
      .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
      .where(and(eq(schedules.userId, userId), inArray(scheduleRuns.status, UNFINISHED_RUNS), gt(scheduleRuns.deliverAt, now())));
    const [me] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    const sentToday = rows.some((r) => r.kind === 'briefing') && (await briefingSentToday(db, { userId, timeZone: me!.timezone, now: now() }));
    return {
      schedules: rows.map((r) => ({
        ...toWireSchedule(r),
        ...(r.state === 'on' && sending?.id === r.id ? { nextAt: nominalAt(sending, me!.timezone).toISOString() } : {}),
        ...(r.kind === 'briefing' && r.state === 'on' && sentToday ? { sentToday: true as const } : {}),
      })),
    };
  });

  route('PATCH', '/v1/schedules/:id', async (req, _reply, userId) => {
    const id = scheduleId(req);
    const body = (typeof req.body === 'object' && req.body ? req.body : {}) as Record<string, unknown>;
    const { version, state, rule, instruction } = body;
    if (typeof version !== 'number' || (state === undefined && rule === undefined && instruction === undefined)) throw invalid();
    if ((state !== undefined && state !== 'on' && state !== 'paused') || (instruction !== undefined && typeof instruction !== 'string')) throw invalid();
    const saved = await updateSchedule(db, redis, { userId, id, version, state, rule, instruction: instruction as string | undefined }, now());
    return toWireSchedule(saved);
  });

  route('DELETE', '/v1/schedules/:id', async (req, reply, userId) => {
    await removeSchedule(db, redis, { userId, id: scheduleId(req) }, now());
    return reply.status(204).send();
  });

  route('GET', '/v1/schedules/:id/runs', async (req, _reply, userId): Promise<ScheduleRunsResponse> => {
    const id = scheduleId(req);
    const [found] = await db
      .select({ timezone: users.timezone })
      .from(schedules)
      .innerJoin(users, eq(users.id, schedules.userId))
      .where(and(eq(schedules.id, id), eq(schedules.userId, userId), isNull(schedules.deletedAt)));
    if (!found) throw notFound();
    const rows = await db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, id)).orderBy(desc(scheduleRuns.slot)).limit(RUNS_MAX);
    return { runs: rows.map((r) => toWireRun(r, found.timezone)) };
  });

  // 시험·스테이징에서만 연다. 운영에는 이 env 가 없어 경로가 없다.
  if (process.env.DEV_CLOCK_ALLOW === '1') {
    route('POST', '/__dev/schedules/:id/due', async (req, reply, userId) => {
      await pullSchedule(db, userId, scheduleId(req), now());
      return reply.status(204).send();
    });
    // 먼저 말하기(명세 22): 내 연결을 worker 의 다음 정리에서 바로 확인한다.
    // `ready` 는 메일을 읽는 연결 모두가 첫 확인과 연결 직후의 메일 훑기를 마쳤는가. 훑기가 남았으면 그 제안이 뒤늦게 하루 상한을 쓴다. `held` 는 조용한 시간에 모은 알림의 수다.
    route('POST', '/__dev/proactive/check', async (_req, _reply, userId) => {
      // 때가 남은 것만 지금으로 당긴다. 밀려 있는 것은 순서를 지킨다.
      const pulled = (at: typeof connections.nextWatchAt) => sql`CASE WHEN ${at} > ${now().toISOString()}::timestamptz THEN ${now().toISOString()}::timestamptz ELSE ${at} END`;
      const mine = await db.update(connections).set({ nextWatchAt: pulled(connections.nextWatchAt), nextCalendarWatchAt: pulled(connections.nextCalendarWatchAt) }).where(eq(connections.userId, userId)).returning({ mailOn: connections.mailOn, cursors: connections.cursors });
      const seen = (cursors: unknown) => {
        const c = cursors as { watch?: { mail?: { position?: unknown } }; greet?: { mail?: boolean } } | null;
        return !!c?.watch?.mail?.position && !c.greet?.mail;
      };
      const held = (await db.select({ refId: heldNotices.refId }).from(heldNotices).where(eq(heldNotices.userId, userId))).length;
      return { ready: mine.filter((c) => c.mailOn).every((c) => seen(c.cursors)), held };
    });
    // 내 제안이 닫히는 때를 지금으로.
    route('POST', '/__dev/suggestions/:id/due', async (req, reply, userId) => {
      await db.update(pendingActions).set({ expiresAt: now() }).where(and(eq(pendingActions.id, scheduleId(req)), eq(pendingActions.userId, userId), eq(pendingActions.kind, 'suggestion'), eq(pendingActions.state, 'open')));
      return reply.status(204).send();
    });
    // 첫 확인은 끝났고 연결 직후의 메일 훑기(명세 22 §4)는 남은 때로 되돌린다. 첫 읽기가 첫 확인보다 늦으면 생기는 순서다.
    route('POST', '/__dev/proactive/greet', async (_req, reply, userId) => {
      await db.update(connections).set({ cursors: sql`coalesce(${connections.cursors}, '{}'::jsonb) || '{"greet": {"mail": true}}'::jsonb` }).where(and(eq(connections.userId, userId), eq(connections.mailOn, true)));
      return reply.status(204).send();
    });
    // 하루 셈, 말한 대상, 모아 둔 알림, 지운 대상의 90일 금지를 비운다.
    route('POST', '/__dev/proactive/forget', async (_req, reply, userId) => {
      await db.delete(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'suggestion')));
      await db.delete(automationUsage).where(and(eq(automationUsage.userId, userId), inArray(automationUsage.kind, ['suggest_mail', 'suggest_judge'])));
      await db.delete(suggestionSeen).where(eq(suggestionSeen.userId, userId));
      await db.delete(heldNotices).where(eq(heldNotices.userId, userId));
      // 피클이 만든 예약은 어제 만든 것으로 둔다: 끝난 것도 하루에 만드는 수에서 빠진다.
      await db.update(schedules).set({ createdAt: sql`${schedules.createdAt} - interval '1 day'` }).where(and(eq(schedules.userId, userId), eq(schedules.madeBy, 'pickle')));
      await db.update(schedules).set({ target: sql`${schedules.target} - 'key'` }).where(and(eq(schedules.userId, userId), eq(schedules.madeBy, 'pickle'), isNotNull(schedules.deletedAt)));
      return reply.status(204).send();
    });
    // 아침 브리핑이 생기기 전의 사용자로 되돌린다. 확인 스크립트가 worker 의 이관을 다시 받아 본다.
    route('POST', '/__dev/briefing/forget', async (_req, reply, userId) => {
      const mine = await db.select({ id: schedules.id }).from(schedules).where(and(eq(schedules.userId, userId), eq(schedules.kind, 'briefing'), isNull(schedules.deletedAt)));
      for (const s of mine) await removeSchedule(db, redis, { userId, id: s.id }, now());
      await db.update(users).set({ briefingState: null }).where(eq(users.id, userId));
      return reply.status(204).send();
    });
  }
}
