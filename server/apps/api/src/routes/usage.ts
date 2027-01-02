import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { ticketPurchases, ticketRefundNotices, users } from '@pickle/db';
import { createPurchase, grantEventTickets, publishUsage, readUsage, settlePurchase, settleStorePurchase, submitReview, usageSettings, useTicket } from '@pickle/events';
import { loadUsageSettings, TICKET_PRICE_DEFAULT, type TicketPurchaseResponse, type TicketShopResponse, type TicketUseResponse } from '@pickle/protocol';
import type { AppTicketStore, StorePurchase, StoreReceipt } from '@pickle/core/purchase/ticketStore.js';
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
  const enabled = async () => (await usageSettings(ctx.db)).dailyUnits > 0;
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
    if (!(await enabled())) return sendError(reply, new ApiError(404, 'usage_disabled', '티켓을 쓸 수 없어요.'));
    if (!(await submitReview(ctx.db, userId, url))) return sendError(reply, new ApiError(409, 'review_exists', '이미 낸 후기가 있어요.'));
    return readUsage(ctx.db, userId, new Date(ctx.now()));
  });

  // 스토어 결제가 없거나 한도를 끈 서버는 404 라 앱에 구매가 없다.
  const appStore = async (platform: unknown) => ((await enabled()) ? ctx.appStores.find((s) => s.platform === platform) : undefined);
  const webStore = async () => ((await enabled()) ? ctx.ticketStore : null);
  const noStore = () => new ApiError(404, 'shop_unavailable', '티켓을 살 수 없어요.');
  const unreadable = () => new ApiError(400, 'bad_request', '요청을 읽지 못했어요.');
  const prices = () => loadUsageSettings(process.env).ticketPrices ?? TICKET_PRICE_DEFAULT;

  app.get('/v1/usage/shop', auth, async (req, reply) => {
    if (!(await appStore((req.query as { platform?: unknown }).platform)) && !(await webStore())) return sendError(reply, noStore());
    return { currency: 'KRW', items: (['half', 'full'] as const).map((kind) => ({ kind, price: prices()[kind] })) } satisfies TicketShopResponse;
  });

  /**
   * 주문을 만든다. 같은 `key` 로는 주문이 하나라 두 번 눌러도 한 번만 산다.
   * 앱 스토어가 있으면 앱이 `productId` 로 구매 창을 열고 주문 id 를 실어 보낸다.
   */
  app.post('/v1/usage/purchases', auth, async (req, reply) => {
    const { kind, key, platform } = (req.body ?? {}) as { kind?: unknown; key?: unknown; platform?: unknown };
    const inApp = await appStore(platform);
    const web = await webStore();
    if (!inApp && !web) return sendError(reply, noStore());
    if ((kind !== 'full' && kind !== 'half') || (key !== undefined && (typeof key !== 'string' || !/^[\w-]{1,100}$/.test(key)))) return sendError(reply, unreadable());
    const userId = req.auth!.userId;
    const price = prices()[kind];
    const order = await createPurchase(ctx.db, userId, kind, price, key ?? null);
    if (order.kind !== kind) return sendError(reply, unreadable());
    const { id, status } = order;
    if (status !== 'pending') return { id, status, url: null } satisfies TicketPurchaseResponse;
    if (inApp) return { id, status, url: null, productId: inApp.productOf(kind) } satisfies TicketPurchaseResponse;
    // 아직 끝나지 않은 주문은 다시 시작한다. 스토어는 같은 주문 id 를 결제 하나로 본다.
    const { paid, url } = await web!.checkout({ id, userId, kind, price });
    if (paid) await settlePurchase(ctx.db, ctx.redis, id, 'paid', new Date(ctx.now()));
    return { id, status: paid ? 'paid' : 'pending', url } satisfies TicketPurchaseResponse;
  });

  /** 실패해도 티켓은 준 채다. 앱의 확인이나 다음 알림이 다시 한다. */
  const acknowledge = async (store: AppTicketStore, receipt: StoreReceipt) => {
    await store.acknowledge?.(receipt).catch((err: unknown) => app.log.warn({ err }, 'store_acknowledge_failed'));
  };

  /** 환불 알림을 적어 둔 구매는 스토어의 결제 조회만 믿지 않는다. 환불 목록에 아직 없으면 `not_yet`. */
  const refundNoted = async (store: AppTicketStore, bought: StorePurchase | null): Promise<StorePurchase | null | 'not_yet'> => {
    if (bought?.state !== 'paid') return bought;
    const [noted] = await ctx.db.select().from(ticketRefundNotices).where(eq(ticketRefundNotices.storeRef, bought.ref)).limit(1);
    if (!noted) return bought;
    return (await store.check({ receipt: bought.ref, voided: true })) ? { ...bought, state: 'refunded' } : 'not_yet';
  };

  /** 앱이 구매 창에서 받은 영수증을 확인한다. `paid`·`refunded` 면 앱이 그 구매를 끝낸다(소모). */
  app.post('/v1/usage/purchases/receipt', auth, async (req, reply) => {
    const { platform, receipt, productId } = (req.body ?? {}) as { platform?: unknown; receipt?: unknown; productId?: unknown };
    const store = await appStore(platform);
    if (!store) return sendError(reply, noStore());
    if (typeof receipt !== 'string' || !receipt || receipt.length > 4000 || (productId !== undefined && typeof productId !== 'string')) return sendError(reply, unreadable());
    const bought = await refundNoted(store, await store.check({ receipt, ...(productId ? { productId } : {}) }));
    if (bought === 'not_yet') return sendError(reply, new ApiError(503, 'not_yet', '결제를 확인하지 못했어요.'));
    const settled = bought && (await settleStorePurchase(ctx.db, ctx.redis, bought, req.auth!.userId, prices(), new Date(ctx.now())));
    if (settled?.status === 'paid') await acknowledge(store, { receipt, ...(productId ? { productId } : {}) });
    return settled ? { status: settled.status, ...(settled.mine ? {} : { mine: false }) } : sendError(reply, new ApiError(400, 'invalid_receipt', '결제를 확인하지 못했어요.'));
  });

  /** 스토어의 결제·환불 알림. 앱 스토어의 것은 내용을 믿지 않고 스토어에 다시 묻는다. */
  app.post('/v1/usage/purchases/notify', async (req, reply) => {
    for (const store of ctx.appStores) {
      const asked = store.notified(req.body);
      if (!asked) continue;
      for (const one of asked) {
        // 환불 알림은 우리가 아는 구매만 스토어에 묻는다. 모르는 것은 적어 두고 영수증이 오면 묻는다.
        if (one.voided && !(await ctx.db.select({ id: ticketPurchases.id }).from(ticketPurchases).where(eq(ticketPurchases.storeRef, one.receipt)).limit(1)).length) {
          if (one.receipt.length <= 4000) await ctx.db.insert(ticketRefundNotices).values({ storeRef: one.receipt }).onConflictDoNothing();
          continue;
        }
        const bought = await refundNoted(store, await store.check(one));
        if (bought === 'not_yet') return sendError(reply, new ApiError(503, 'not_yet', '결제를 확인하지 못했어요.'));
        // 환불 목록에 아직 없으면 알림을 다시 받는다.
        if (!bought && one.voided) return sendError(reply, new ApiError(503, 'not_yet', '결제를 확인하지 못했어요.'));
        if (!bought) continue;
        if ((await settleStorePurchase(ctx.db, ctx.redis, bought, null, prices(), new Date(ctx.now())))?.status === 'paid') await acknowledge(store, one);
      }
      return { ok: true };
    }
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
