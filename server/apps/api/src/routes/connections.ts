// 메일·일정 연결(명세 06 §11). 연결 마무리·끊기 API 는 #469 가, 네이버는 #471 이 더한다.
import type { FastifyInstance } from 'fastify';
import { availableProviders, type ConnectionsResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';

export function registerConnectionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const auth = requireAuth(ctx);
  app.get('/v1/connections', { preHandler: auth }, async (): Promise<ConnectionsResponse> => ({ available: availableProviders(ctx.connect), connections: [] }));
}
