// 전에 받은 걸어 온 전화의 기록 지우기(명세 14 §9). 새로 받지 않는다.
import type { FastifyInstance } from 'fastify';
import { eraseInbound, hangupInbound } from '@pickle/events';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerPhoneInboundRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now, rooms } = ctx;

  app.delete('/v1/phone-inbound/:id', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const erased = UUID.test(id) ? await db.transaction((tx) => eraseInbound(tx, req.auth!.userId, { inboundId: id })) : [];
    if (!erased.length) return sendError(reply, new ApiError(404, 'not_found', '찾을 수 없어요.'));
    await hangupInbound({ db, redis, rooms }, erased, now());
    return reply.status(204).send();
  });
}
