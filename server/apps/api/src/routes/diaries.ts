// 「함께한 추억」 `/v1/diaries`(명세 21 §16.20). 지운 일기는 글을 비우고 자리만 남겨 같은 대화로 다시 쓰지 않는다.
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { maskOutside } from '@pickle/core/connect/mask.js';
import { diaries } from '@pickle/db';
import { DIARY_BODY_MAX, DIARY_TITLE_MAX, isSecretFact, type DiariesResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = new ApiError(404, 'not_found', '찾을 수 없어요.');
const invalid = new ApiError(400, 'invalid_request', '요청 값이 올바르지 않아요.');
const secret = new ApiError(400, 'secret', '카드 번호·비밀번호·인증번호는 저장하지 않아요.');

export function registerDiaryRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, now } = ctx;
  const auth = requireAuth(ctx);
  const live = (userId: string) => and(eq(diaries.userId, userId), isNull(diaries.deletedAt));

  app.get('/v1/diaries', { preHandler: auth }, async (req): Promise<DiariesResponse> => {
    const rows = await db.select().from(diaries).where(live(req.auth!.userId)).orderBy(desc(diaries.toDate), desc(diaries.endSeq));
    return { diaries: rows.map(({ id, title, body, fromDate, toDate }) => ({ id, title, body, fromDate, toDate })) };
  });

  app.patch<{ Params: { id: string } }>('/v1/diaries/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params;
    const input = (req.body ?? {}) as { title?: unknown; body?: unknown };
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    const body = typeof input.body === 'string' ? input.body.trim() : '';
    if (!title || !body || title.length > DIARY_TITLE_MAX || body.length > DIARY_BODY_MAX) return sendError(reply, invalid);
    if (isSecretFact(`${title}\n${body}`)) return sendError(reply, secret);
    const rows = UUID.test(id)
      ? await db.update(diaries).set({ title: maskOutside(title), body: maskOutside(body), editedAt: new Date(now()) }).where(and(live(req.auth!.userId), eq(diaries.id, id))).returning({ id: diaries.id })
      : [];
    return rows.length > 0 ? reply.status(204).send() : sendError(reply, notFound);
  });

  app.delete<{ Params: { id: string } }>('/v1/diaries/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params;
    const rows = UUID.test(id)
      ? await db.update(diaries).set({ title: '', body: '', deletedAt: new Date(now()) }).where(and(live(req.auth!.userId), eq(diaries.id, id))).returning({ id: diaries.id })
      : [];
    return rows.length > 0 ? reply.status(204).send() : sendError(reply, notFound);
  });
}
