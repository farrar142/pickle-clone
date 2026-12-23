// 확인 카드의 승인·닫기 `/v1/actions/{id}/approve|dismiss`(명세 06 §11, #474).
// 일정 넣기는 worker 의 `connect` 작업이 한다(api 는 비밀 보관에서 값을 열 수 없다).
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { cards, pendingActions } from '@pickle/db';
import { patchCardTx, publishEnvelope } from '@pickle/events';
import type { PatchOp, PendingActionState } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUS_TEXT = { approved: '넣는 중이에요', dismissed: '닫았어요', expired: '시간이 지나 닫았어요' } as const;

const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const closed = () => new ApiError(409, 'version', '카드가 바뀌었어요. 다시 확인해 주세요.');

export function registerActionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis } = ctx;
  const auth = requireAuth(ctx);

  async function answer(req: FastifyRequest, reply: FastifyReply, approve: boolean) {
    const userId = req.auth!.userId;
    const { id } = req.params as { id: string };
    const version = (req.body as { version?: unknown } | null)?.version;
    if (!ctx.connect.enabled || !UUID.test(id)) throw notFound();
    if (!Number.isInteger(version)) throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');

    const done = await db.transaction(async (tx) => {
      const [a] = await tx.select().from(pendingActions).where(and(eq(pendingActions.id, id), eq(pendingActions.userId, userId))).for('update');
      if (!a) throw notFound();
      // 연결 카드는 승인이 없다(단추가 연결 흐름을 연다). 「나중에」만 받는다.
      if (approve && a.kind !== 'calendar_add') throw notFound();
      const from: PendingActionState[] = approve ? ['open', 'failed'] : ['open'];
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
        { op: 'replace', path: '/statusText', value: STATUS_TEXT[state] },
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
