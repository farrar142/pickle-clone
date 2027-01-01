import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { users } from '@pickle/db';
import { createPurchase, grantEventTickets, publishUsage, readUsage, settlePurchase, submitReview, usageSettings, useTicket } from '@pickle/events';
import { TICKET_PRICE_DEFAULT, type TicketKind, type TicketPurchaseResponse, type TicketShopResponse, type TicketUseResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const isWebUrl = (value: string): boolean => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

export function registerUsageRoutes(app: FastifyInstance, ctx: AppContext): void {
  const auth = { preHandler: requireAuth(ctx) };

  app.get('/v1/usage', auth, async (req) => {
    const now = new Date(ctx.now());
    await grantEventTickets(ctx.db, req.auth!.userId, now);
    return readUsage(ctx.db, req.auth!.userId, now);
  });

  app.post('/v1/usage/tickets/use', auth, async (req, reply) => {
    const { key, have, kind = 'full' } = (req.body ?? {}) as { key?: unknown; have?: unknown; kind?: unknown };
    if (typeof key !== 'string' || !/^[\w-]{1,100}$/.test(key) || (kind !== 'full' && kind !== 'half')) return sendError(reply, new ApiError(400, 'bad_request', '요청을 읽지 못했어요.'));
    const userId = req.auth!.userId;
    const result = await useTicket(ctx.db, ctx.redis, userId, { key: `req:${key}`, kind, now: new Date(ctx.now()), ...(typeof have === 'number' ? { have } : {}) });
    return { ...(await readUsage(ctx.db, userId, new Date(ctx.now()))), result } satisfies TicketUseResponse;
  });

  app.post('/v1/usage/reviews', auth, async (req, reply) => {
    const url = (req.body as { url?: unknown } | null)?.url;
    if (typeof url !== 'string' || url.length > 2000 || !isWebUrl(url)) return sendError(reply, new ApiError(400, 'bad_request', '링크를 확인해 주세요.'));
    const userId = req.auth!.userId;
    if (usageSettings().dailyUnits === 0) return sendError(reply, new ApiError(404, 'usage_disabled', '티켓을 쓸 수 없어요.'));
    if (!(await submitReview(ctx.db, userId, url))) return sendError(reply, new ApiError(409, 'review_exists', '이미 낸 후기가 있어요.'));
    return readUsage(ctx.db, userId, new Date(ctx.now()));
  });

  // 스토어 결제가 없거나 한도를 끈 서버는 404 라 앱에 구매가 없다.
  const store = () => (usageSettings().dailyUnits > 0 ? ctx.ticketStore : null);
  const noStore = () => new ApiError(404, 'shop_unavailable', '티켓을 살 수 없어요.');
  const priceOf = (kind: TicketKind) => (usageSettings().ticketPrices ?? TICKET_PRICE_DEFAULT)[kind];

  app.get('/v1/usage/shop', auth, async (_req, reply) => {
    if (!store()) return sendError(reply, noStore());
    return { currency: 'KRW', items: (['half', 'full'] as const).map((kind) => ({ kind, price: priceOf(kind) })) } satisfies TicketShopResponse;
  });

  app.post('/v1/usage/purchases', auth, async (req, reply) => {
    const shop = store();
    if (!shop) return sendError(reply, noStore());
    const kind = (req.body as { kind?: unknown } | null)?.kind;
    if (kind !== 'full' && kind !== 'half') return sendError(reply, new ApiError(400, 'bad_request', '요청을 읽지 못했어요.'));
    const userId = req.auth!.userId;
    const price = priceOf(kind);
    const id = await createPurchase(ctx.db, userId, kind, price);
    const { paid, url } = await shop.checkout({ id, userId, kind, price });
    if (paid) await settlePurchase(ctx.db, ctx.redis, id, 'paid', new Date(ctx.now()));
    return { id, status: paid ? 'paid' : 'pending', url } satisfies TicketPurchaseResponse;
  });

  /** 스토어의 결제·환불 알림. 보낸 쪽의 확인은 스토어 구현이 한다. */
  app.post('/v1/usage/purchases/notify', async (req, reply) => {
    const told = await ctx.ticketStore?.notification(req.headers, req.body);
    if (!told) return sendError(reply, noStore());
    const status = await settlePurchase(ctx.db, ctx.redis, told.orderId, told.type, new Date(ctx.now()));
    return status ? { status } : sendError(reply, new ApiError(404, 'unknown_order', '주문을 찾지 못했어요.'));
  });

  app.put('/v1/usage/auto', auth, async (req, reply) => {
    const on = (req.body as { auto?: unknown } | null)?.auto;
    if (typeof on !== 'boolean') return sendError(reply, new ApiError(400, 'bad_request', '요청을 읽지 못했어요.'));
    const userId = req.auth!.userId;
    await ctx.db.update(users).set({ ticketAuto: on }).where(eq(users.id, userId));
    // 다른 기기의 스위치도 맞춘다.
    await publishUsage(ctx.db, ctx.redis, userId, new Date(ctx.now()));
    return readUsage(ctx.db, userId, new Date(ctx.now()));
  });
}
