// 목록에 없는 서비스의 연결 부탁(명세 21 §16.10). 연결 설정과 상관없이 받는다.
import { count, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { connectionRequests } from '@pickle/db';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const NAME_MAX = 50;
/** 한 사람이 남길 수 있는 서비스의 수. */
export const CONNECTION_REQUESTS_MAX = 50;

export function registerConnectionRequestRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/v1/connection-requests', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const raw = (req.body as { name?: unknown } | null)?.name;
    const name = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
    if (!name || name.length > NAME_MAX) return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    const { userId } = req.auth!;
    const [have] = await ctx.db.select({ n: count() }).from(connectionRequests).where(eq(connectionRequests.userId, userId));
    if (have!.n >= CONNECTION_REQUESTS_MAX) return sendError(reply, new ApiError(429, 'request_limit', '더 부탁할 수 없어요.'));
    await ctx.db.insert(connectionRequests).values({ userId, name, createdAt: new Date(ctx.now()) }).onConflictDoNothing();
    return reply.status(204).send();
  });
}
