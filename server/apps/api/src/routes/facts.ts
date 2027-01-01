// 피클이 아는 것(명세 05 §6·§11). #423
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { facts } from '@pickle/db';
import { bumpShareVersion } from '@pickle/events';
import { categoryMinLevel, levelAtLeast, CONTACT_LEVELS, FACT_CATEGORIES, FACT_TEXT_MAX, isSecretFact, isSensitiveCategory, type ContactLevel, type FactCategory, type FactDto, type FactsResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toDto = (f: typeof facts.$inferSelect): FactDto => ({ id: f.id, text: f.text, category: f.category as FactCategory, minLevel: f.minLevel as ContactLevel });

const invalid = new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const notFound = new ApiError(404, 'not_found', '찾을 수 없어요.');

export function registerFactRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const auth = requireAuth(ctx);
  const mine = (id: string, userId: string) => and(eq(facts.id, id), eq(facts.userId, userId));

  app.get('/v1/facts', { preHandler: auth }, async (req): Promise<FactsResponse> => {
    const rows = await db.select().from(facts).where(eq(facts.userId, req.auth!.userId)).orderBy(asc(facts.createdAt), asc(facts.id));
    return { facts: rows.map(toDto) };
  });

  app.patch<{ Params: { id: string } }>('/v1/facts/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params;
    const body = (req.body ?? {}) as { text?: unknown; category?: unknown; minLevel?: unknown; chosen?: unknown };
    if (!UUID.test(id)) return sendError(reply, notFound);
    const text = typeof body.text === 'string' ? body.text.trim() : undefined;
    if (body.text !== undefined && (!text || text.length > FACT_TEXT_MAX)) return sendError(reply, invalid);
    if (text && isSecretFact(text)) return sendError(reply, new ApiError(400, 'secret', '카드 번호·비밀번호·인증번호는 저장하지 않아요.'));
    if (body.category !== undefined && !FACT_CATEGORIES.includes(body.category as FactCategory)) return sendError(reply, invalid);
    if (body.minLevel !== undefined && !CONTACT_LEVELS.includes(body.minLevel as ContactLevel)) return sendError(reply, invalid);

    const out = await db.transaction(async (tx) => {
      const [f] = await tx.select().from(facts).where(mine(id, req.auth!.userId)).for('update');
      if (!f) return notFound;
      const category = (body.category ?? f.category) as FactCategory;
      // 분류를 바꾸면 그 분류의 처음 값이다.
      let minLevel = (body.minLevel ?? (category === f.category ? f.minLevel : categoryMinLevel(category))) as ContactLevel;
      // 옛 앱은 분류를 바꾸며 옛 처음 값을 함께 보낸다. 고른 값이라고 하지 않으면 처음 값보다 넓히지 않는다(명세 21 §16.15).
      if (category !== f.category && body.chosen !== true && levelAtLeast(categoryMinLevel(category), minLevel)) minLevel = categoryMinLevel(category);
      if (isSensitiveCategory(category) && minLevel !== 'all') return new ApiError(400, 'sensitive', '이 분류는 「전부 공유」에게만 알려 줘요.');
      const [saved] = await tx.update(facts).set({ text: text ?? f.text, category, minLevel }).where(eq(facts.id, id)).returning();
      await bumpShareVersion(tx, req.auth!.userId);
      return toDto(saved!);
    });
    return out instanceof ApiError ? sendError(reply, out) : out;
  });

  app.delete<{ Params: { id: string } }>('/v1/facts/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params;
    const gone =
      UUID.test(id) &&
      (await db.transaction(async (tx) => {
        const rows = await tx.delete(facts).where(mine(id, req.auth!.userId)).returning({ id: facts.id });
        if (rows.length > 0) await bumpShareVersion(tx, req.auth!.userId);
        return rows.length > 0;
      }));
    return gone ? reply.status(204).send() : sendError(reply, notFound);
  });
}
