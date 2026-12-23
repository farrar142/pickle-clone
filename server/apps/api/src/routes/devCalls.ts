// 시험: `POST /__dev/calls/{id}/say`(명세 07 §17). 마이크 없이 알아들은 말을 넣는다.
import { and, eq, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { calls } from '@pickle/db';
import { callSayChannel } from '@pickle/events';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerDevCallRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 시험·스테이징에서만 연다. 운영에는 `DEV_VOICE_ALLOW` 가 없어 경로가 없다.
  if (!ctx.calls.enabled || !ctx.calls.devVoice) return;
  const { db, redis } = ctx;
  app.post('/__dev/calls/:id/say', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const text = (req.body as { text?: unknown } | null)?.text;
    if (typeof text !== 'string' || !text.trim() || text.length > 500) return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    const [call] = UUID.test(id)
      ? await db
          .select({ id: calls.id })
          .from(calls)
          .where(and(eq(calls.id, id), eq(calls.userId, req.auth!.userId), ne(calls.status, 'ended')))
      : [];
    if (!call) return sendError(reply, new ApiError(404, 'not_found', '찾을 수 없어요.'));
    await redis.publish(callSayChannel(id), text.trim());
    return reply.status(202).send();
  });
}
