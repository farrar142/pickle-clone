import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PaymentWallet } from '@pickle/core/purchase/wallet.js';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

/** 외부 간편결제의 연결 상태와 연결. 구현이 없는 배포는 404 라 앱에 줄이 없다. */
export function registerWalletRoutes(app: FastifyInstance, ctx: AppContext): void {
  const withWallet = (run: (wallet: PaymentWallet, userId: string) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) =>
    ctx.wallet ? run(ctx.wallet, req.auth!.userId) : sendError(reply, new ApiError(404, 'wallet_unavailable', '간편결제를 쓸 수 없어요.'));
  app.get('/v1/wallet', { preHandler: requireAuth(ctx) }, withWallet(async (w, userId) => ({ name: w.name, connected: (await w.status(userId)).connected })));
  app.post('/v1/wallet/connect', { preHandler: requireAuth(ctx) }, withWallet((w, userId) => w.connect(userId)));
}
