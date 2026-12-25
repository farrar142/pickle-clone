import type { StagingModels } from '@pickle/events';
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth.js';
import type { AppContext } from '../app.js';
import { ApiError, sendError } from '../http.js';

/** 스테이징에서만: 로그인한 계정 스스로를 진짜 모델로 바꾼다. 운영에는 `stagingModels` 가 없어 경로가 없다. */
export function registerDevRealModelRoutes(app: FastifyInstance, ctx: AppContext, staging: StagingModels): void {
  const auth = requireAuth(ctx);
  const state = (userId: string) => {
    const found = staging.current(userId);
    return found ? { model: found.model, until: new Date(found.until).toISOString() } : { model: 'off' };
  };
  app.get('/__dev/real-model', { preHandler: auth }, async (req) => state(req.auth!.userId));
  app.put('/__dev/real-model', { preHandler: auth }, async (req, reply) => {
    const model = (req.body as { model?: unknown } | null)?.model;
    if (model !== 'haiku' && model !== 'sonnet' && model !== 'off') return sendError(reply, new ApiError(400, 'invalid_request', 'model 은 haiku·sonnet·off 중 하나예요.'));
    if (model !== 'off' && !staging.bridge) return sendError(reply, new ApiError(409, 'conflict', '이 서버는 모델 다리를 켜지 않았어요.'));
    await staging.set(req.auth!.userId, model === 'off' ? null : model);
    return state(req.auth!.userId);
  });
}
