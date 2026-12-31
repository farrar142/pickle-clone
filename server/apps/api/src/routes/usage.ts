import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { users } from '@pickle/db';
import { publishUsage, readUsage, useTicket } from '@pickle/events';
import type { TicketUseResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

export function registerUsageRoutes(app: FastifyInstance, ctx: AppContext): void {
  const auth = { preHandler: requireAuth(ctx) };

  app.get('/v1/usage', auth, async (req) => readUsage(ctx.db, req.auth!.userId, new Date(ctx.now())));

  app.post('/v1/usage/tickets/use', auth, async (req, reply) => {
    const { key, have } = (req.body ?? {}) as { key?: unknown; have?: unknown };
    if (typeof key !== 'string' || !/^[\w-]{1,100}$/.test(key)) return sendError(reply, new ApiError(400, 'bad_request', '요청을 읽지 못했어요.'));
    const userId = req.auth!.userId;
    const result = await useTicket(ctx.db, ctx.redis, userId, { key: `req:${key}`, now: new Date(ctx.now()), ...(typeof have === 'number' ? { have } : {}) });
    return { ...(await readUsage(ctx.db, userId, new Date(ctx.now()))), result } satisfies TicketUseResponse;
  });

  app.put('/v1/usage/auto', auth, async (req, reply) => {
    const on = (req.body as { auto?: unknown } | null)?.auto;
    if (typeof on !== 'boolean') return sendError(reply, new ApiError(400, 'bad_request', '요청을 읽지 못했어요.'));
    const userId = req.auth!.userId;
    await ctx.db.update(users).set({ ticketAuto: on }).where(eq(users.id, userId));
    // 다른 기기의 스위치도 맞춘다.
    await publishUsage(ctx.db, ctx.redis, userId, new Date(ctx.now()));
    return readUsage(ctx.db, userId, new Date(ctx.now()));
  });
}
