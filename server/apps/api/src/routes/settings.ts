import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { users } from '@pickle/db';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

export function registerSettingsRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const auth = requireAuth(ctx);

  app.put('/v1/settings/notifications', { preHandler: auth }, async (req, reply) => {
    const taskDone = (req.body as { taskDone?: unknown } | null)?.taskDone;
    if (typeof taskDone !== 'boolean') return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    await db.update(users).set({ notifyTaskDone: taskDone }).where(eq(users.id, req.auth!.userId));
    return { taskDone };
  });
}
