// 메일·일정에서 알게 된 기억 `/v1/memories`(명세 06 §11, #475). 지운 것은 글을 비우고 해시만 남긴다.
import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { appendEvent, memories } from '@pickle/db';
import { bumpShareVersion, publishEnvelope, type Envelope } from '@pickle/events';
import { UPCOMING_KEEP_MS, type WireMemory } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = new ApiError(404, 'not_found', '찾을 수 없어요.');

const dateOf = (m: { kind: string; expiresAt: Date | null }): { date?: string } =>
  m.kind === 'upcoming' && m.expiresAt ? { date: new Date(m.expiresAt.getTime() - UPCOMING_KEEP_MS).toISOString().slice(0, 10) } : {};

export function registerMemoryRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;
  const auth = requireAuth(ctx);
  const live = (userId: string) => and(eq(memories.userId, userId), isNull(memories.deletedAt));
  const one = (userId: string, id: string) => and(live(userId), eq(memories.id, id));
  const changed = async (userId: string) => {
    // 도는 피클끼리 대화 차례가 옛 기억을 내보내지 않게 한다.
    await db.transaction((tx) => bumpShareVersion(tx, userId));
    const ev = await appendEvent(db, userId, 'memory.updated', {});
    await publishEnvelope(redis, userId, { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } as Envelope);
  };
  const forget = () => ({ deletedAt: new Date(now()), text: '', confirmedAt: null });

  app.get('/v1/memories', { preHandler: auth }, async (req): Promise<{ memories: WireMemory[] }> => {
    const rows = await db
      .select()
      .from(memories)
      .where(and(live(req.auth!.userId), or(isNull(memories.expiresAt), gt(memories.expiresAt, new Date(now())))))
      .orderBy(desc(memories.observedAt), desc(memories.id));
    return { memories: rows.map((m) => ({ id: m.id, kind: m.kind, text: m.text, source: m.source, observedAt: m.observedAt.toISOString(), confirmed: m.confirmedAt !== null, ...dateOf(m) })) };
  });

  app.post<{ Params: { id: string } }>('/v1/memories/:id/confirm', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params;
    const rows = UUID.test(id) ? await db.update(memories).set({ confirmedAt: new Date(now()) }).where(one(req.auth!.userId, id)).returning({ id: memories.id }) : [];
    if (rows.length === 0) return sendError(reply, notFound);
    await changed(req.auth!.userId);
    return reply.status(204).send();
  });

  app.delete<{ Params: { id: string } }>('/v1/memories/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params;
    const rows = UUID.test(id) ? await db.update(memories).set(forget()).where(one(req.auth!.userId, id)).returning({ id: memories.id }) : [];
    if (rows.length === 0) return sendError(reply, notFound);
    await changed(req.auth!.userId);
    return reply.status(204).send();
  });

  app.delete('/v1/memories', { preHandler: auth }, async (req, reply) => {
    await db.update(memories).set(forget()).where(live(req.auth!.userId));
    await changed(req.auth!.userId);
    return reply.status(204).send();
  });
}
