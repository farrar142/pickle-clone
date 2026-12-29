// 기기 요청의 결과 `/v1/device-requests`(명세 15 §7).
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { sessions } from '@pickle/db';
import { answerDeviceRequest } from '@pickle/events';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerDeviceRequestRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;

  app.post<{ Params: { id: string }; Body: { ok?: unknown; result?: unknown } | null }>(
    '/v1/device-requests/:id',
    { preHandler: requireAuth(ctx) },
    async (req, reply) => {
      const { ok, result = {} } = req.body ?? {};
      if (typeof ok !== 'boolean' || typeof result !== 'object' || result === null || Array.isArray(result)) {
        return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요'));
      }
      const { userId, sessionId } = req.auth!;
      const [session] = await db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
      const requestId = req.params.id;
      const taken = session?.deviceId && UUID.test(requestId)
        ? await answerDeviceRequest(db, redis, { userId, deviceId: session.deviceId, requestId, ok, result: result as Record<string, unknown>, now: new Date(now()) })
        : 'not_found';
      if (taken === 'not_found') return sendError(reply, new ApiError(404, 'not_found', '없는 요청이에요'));
      // 늦게 온 결과는 버린다.
      if (taken === 'expired') return sendError(reply, new ApiError(410, 'expired', '이미 지난 요청이에요'));
      return reply.status(204).send();
    },
  );
}
