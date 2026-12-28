// 확인 카드의 승인·닫기 `/v1/actions/{id}/approve|dismiss`(명세 06 §11, #474).
// 일정 넣기는 worker 의 `connect` 작업이 한다(api 는 비밀 보관에서 값을 열 수 없다).
// 연습 전화 카드의 승인은 전화를 줄 세운다(명세 07 §8, #518).
import { isPracticePhone } from '@pickle/protocol';
import { and, eq, ne } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { calls, cards, pendingActions, phoneCalls } from '@pickle/db';
import { answerOffer, closePhoneAction, patchCardTx, phoneLimitReached, PHONE_LIMIT_TEXT, publishEnvelope, publishEvent, type PhoneCallPayload } from '@pickle/events';
import type { PatchOp, PendingActionState } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUS_TEXT = { approved: '넣는 중이에요', dismissed: '닫았어요', expired: '시간이 지나 닫았어요' } as const;
const PHONE_NOT_CALLED_TEXT = '걸지 않았어요';

/** 일정 카드를 닫은 것은 넣지 않기를 고른 것이다. */
const NOT_ADDED_TEXT = '일정에 넣지 않았어요';

const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const closed = () => new ApiError(409, 'version', '카드가 바뀌었어요. 다시 확인해 주세요.');

export function registerActionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis } = ctx;
  const auth = requireAuth(ctx);

  /** `phone_call` 카드. 승인하면 줄 서고, 언제 거는지는 worker 가 정한다. */
  async function answerPhone(req: FastifyRequest, reply: FastifyReply, approve: boolean, id: string, version: number) {
    const userId = req.auth!.userId;
    const done = await db.transaction(async (tx) => {
      const [a] = await tx.select().from(pendingActions).where(and(eq(pendingActions.id, id), eq(pendingActions.userId, userId))).for('update');
      if (!a) throw notFound();
      if (a.version !== version || a.state !== 'open') throw closed();
      const now = new Date(ctx.now());
      const { phoneCallId } = a.payload as PhoneCallPayload;
      const close = async (state: 'done' | 'failed' | 'dismissed' | 'expired', statusText: string) => ({ ...(await closePhoneAction(tx, { userId, action: a, state, statusText, now })), phoneCallId, state, queued: false });
      if (a.expiresAt && a.expiresAt <= now) return close('expired', STATUS_TEXT.expired);
      if (!approve) return close('dismissed', PHONE_NOT_CALLED_TEXT);
      const [phone] = await tx.select({ status: phoneCalls.status }).from(phoneCalls).where(and(eq(phoneCalls.id, phoneCallId), eq(phoneCalls.userId, userId))).for('update');
      // 통화를 끝내며 취소한 전화의 카드가 아직 열려 있을 수 있다.
      if (phone?.status !== 'awaiting_approval') return close('dismissed', STATUS_TEXT.dismissed);
      if (await phoneLimitReached(tx, userId, now)) return close('failed', PHONE_LIMIT_TEXT);
      await tx.update(phoneCalls).set({ status: 'queued', queuedAt: now }).where(eq(phoneCalls.id, phoneCallId));
      const [talking] = await tx.select({ id: calls.id }).from(calls).where(and(eq(calls.userId, userId), eq(calls.kind, 'user'), ne(calls.status, 'ended'))).limit(1);
      return { ...(await close('done', talking ? '통화를 마친 뒤에 걸게요' : '걸게요')), queued: true };
    });
    for (const env of done.envs) await publishEnvelope(redis, userId, env);
    const status = done.queued ? 'queued' : done.cancelled ? 'cancelled' : null;
    if (status) await publishEvent(db, redis, userId, 'phone.changed', { phoneCallId: done.phoneCallId, status });
    if (done.state === 'expired') throw closed();
    // 넣지 못해도 통화 청소 일이 줄 선 전화를 다시 넣는다.
    if (done.queued) await ctx.phoneQueue.add('call', { phoneCallId: done.phoneCallId, userId }, { jobId: `phone-${done.phoneCallId}` }).catch((e) => req.log.error({ error: (e as Error).name }, '전화를 줄 세우지 못함'));
    return reply.status(204).send();
  }

  async function answer(req: FastifyRequest, reply: FastifyReply, approve: boolean) {
    const userId = req.auth!.userId;
    const { id } = req.params as { id: string };
    const version = (req.body as { version?: unknown } | null)?.version;
    const phoneOn = isPracticePhone(ctx.calls.phoneLine);
    if ((!ctx.connect.enabled && !phoneOn) || !UUID.test(id)) throw notFound();
    if (!Number.isInteger(version)) throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
    const [kind] = await db.select({ kind: pendingActions.kind }).from(pendingActions).where(and(eq(pendingActions.id, id), eq(pendingActions.userId, userId)));
    if (kind?.kind === 'phone_call') {
      if (!phoneOn) throw notFound();
      return answerPhone(req, reply, approve, id, version as number);
    }
    if (!ctx.connect.enabled) throw notFound();
    if (kind?.kind === 'automation_offer') {
      const time = (req.body as { time?: unknown }).time;
      if (time !== undefined && typeof time !== 'string') throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
      const choice = approve ? ({ kind: 'accept', time } as const) : ({ kind: 'decline' } as const);
      const result = await answerOffer(db, redis, { userId, actionId: id, choice, version: version as number, now: new Date(ctx.now()) });
      if (result === 'not_found') throw notFound();
      if (result === 'closed') throw closed();
      if (result === 'invalid') throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
      return reply.status(204).send();
    }

    const done = await db.transaction(async (tx) => {
      const [a] = await tx.select().from(pendingActions).where(and(eq(pendingActions.id, id), eq(pendingActions.userId, userId))).for('update');
      if (!a) throw notFound();
      // 연결 카드는 승인이 없다(단추가 연결 흐름을 연다). 「나중에」만 받는다.
      if (approve && a.kind !== 'calendar_add') throw notFound();
      // 넣지 못한 일정은 다시 넣거나 넣지 않기를 고른다.
      const from: PendingActionState[] = approve || a.kind === 'calendar_add' ? ['open', 'failed'] : ['open'];
      if (a.version !== version || !from.includes(a.state)) throw closed();
      const now = ctx.now();
      // 정리가 아직 닫지 않은 만료 카드는 여기서 닫는다.
      const state = a.expiresAt && a.expiresAt.getTime() <= now ? 'expired' : approve ? 'approved' : 'dismissed';
      const next = a.version + 1;
      await tx
        .update(pendingActions)
        .set({ state, version: next, ...(state === 'approved' ? { payload: { ...(a.payload as object), approvedAt: new Date(now).toISOString() } } : {}) })
        .where(eq(pendingActions.id, a.id));
      const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
      const ops: PatchOp[] = [
        { op: 'replace', path: '/status', value: state },
        { op: 'replace', path: '/statusText', value: state === 'dismissed' && a.kind === 'calendar_add' ? NOT_ADDED_TEXT : STATUS_TEXT[state] },
        { op: 'replace', path: '/version', value: next },
      ];
      const env = card ? (await patchCardTx(tx, { userId, cardId: card.id, ops })).env : null;
      return { state, version: next, env };
    });
    if (done.env) await publishEnvelope(redis, userId, done.env);
    if (done.state === 'expired') throw closed();
    // 넣지 못해도 카드는 「승인」으로 남고 worker 의 정리가 다시 넣는다.
    if (done.state === 'approved') {
      await ctx.connectQueue.add('calendar_add', { kind: 'calendar_add', userId, actionId: id }, { jobId: `calendar-add-${id}-${done.version}` }).catch((e) => req.log.error({ error: (e as Error).name }, '일정 넣기를 줄 세우지 못함'));
    }
    return reply.status(204).send();
  }

  for (const verb of ['approve', 'dismiss'] as const) {
    app.route({
      method: 'POST',
      url: `/v1/actions/:id/${verb}`,
      preHandler: auth,
      handler: async (req, reply) => {
        try {
          return await answer(req, reply, verb === 'approve');
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          throw e;
        }
      },
    });
  }
}
