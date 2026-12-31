import type { FastifyInstance } from 'fastify';
import { readUsage } from '@pickle/events';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';

export function registerUsageRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/usage', { preHandler: requireAuth(ctx) }, async (req) => readUsage(ctx.db, req.auth!.userId, new Date(ctx.now())));
}
