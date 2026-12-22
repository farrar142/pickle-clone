import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { users } from '@pickle/db';
import { changeAutonomyTx, publishEnvelope } from '@pickle/events';
import { isAutonomyLevel } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

export function registerPickleRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis } = ctx;

  /** 화면의 「적용하기」. 채팅 알림 말풍선은 내지 않는다. */
  app.put('/v1/pickle/autonomy', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const level = (req.body as { autonomy?: unknown } | null)?.autonomy;
    if (!isAutonomyLevel(level)) return sendError(reply, new ApiError(400, 'invalid_request', '수준 값을 확인해 주세요.'));
    const userId = req.auth!.userId;
    const [u] = await db.select({ step: users.onboardingStep }).from(users).where(eq(users.id, userId)).limit(1);
    if (u?.step !== 'autonomy' && u?.step !== 'done') return sendError(reply, new ApiError(409, 'onboarding_required', '가입을 먼저 마쳐 주세요.'));
    const env = await changeAutonomyTx(db, userId, level);
    if (env) await publishEnvelope(redis, userId, env);
    return { autonomy: level };
  });
}
