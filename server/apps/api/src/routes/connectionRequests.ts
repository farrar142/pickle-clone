// 목록에 없는 서비스의 연결 부탁(명세 21 §16.10). 연결 설정과 상관없이 받는다.
import type { FastifyInstance } from 'fastify';
import { addConnectionRequest, requestName } from '@pickle/core/base/connectionRequests.js';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

export function registerConnectionRequestRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/v1/connection-requests', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const raw = (req.body as { name?: unknown } | null)?.name;
    const name = typeof raw === 'string' ? requestName(raw) : '';
    if (!name) return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    const { userId } = req.auth!;
    const full = !(await addConnectionRequest(ctx.db, userId, name, new Date(ctx.now())));
    if (full) return sendError(reply, new ApiError(429, 'request_limit', '더 부탁할 수 없어요.'));
    return reply.status(204).send();
  });
}
