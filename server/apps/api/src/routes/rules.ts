// 표시가 있는 허락 예외 `/v1/rules`(명세 08 §10). 확인과 삭제는 앱에서만 한다. 예외의 글은 바뀌지 않아 본 글이 곧 그 행의 글이다.
import { and, asc, eq, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { permissionRules } from '@pickle/db';
import { PERMISSION_RULE_TEXT_LIMIT, shownWhole, type WireMarkedRule } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = new ApiError(404, 'not_found', '찾을 수 없어요.');
const hidden = new ApiError(409, 'not_shown_whole', '글 전체를 보여 줄 수 없어요. 삭제해 주세요.');

export function registerRuleRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const auth = requireAuth(ctx);
  const marked = (userId: string) => and(eq(permissionRules.userId, userId), or(eq(permissionRules.tainted, true), eq(permissionRules.pcRead, true)));
  const one = (userId: string, id: string) => and(marked(userId), eq(permissionRules.id, id));

  app.get('/v1/rules', { preHandler: auth }, async (req): Promise<{ rules: WireMarkedRule[] }> => {
    const rows = await db.select().from(permissionRules).where(marked(req.auth!.userId)).orderBy(asc(permissionRules.no));
    return { rules: rows.map((r) => ({ id: r.id, text: r.text, confirmable: shownWhole(r.text, PERMISSION_RULE_TEXT_LIMIT) })) };
  });

  app.post<{ Params: { id: string } }>('/v1/rules/:id/confirm', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params;
    const [rule] = UUID.test(id) ? await db.select().from(permissionRules).where(one(req.auth!.userId, id)) : [];
    if (!rule) return sendError(reply, notFound);
    if (!shownWhole(rule.text, PERMISSION_RULE_TEXT_LIMIT)) return sendError(reply, hidden);
    await db.update(permissionRules).set({ tainted: false, pcRead: false }).where(eq(permissionRules.id, rule.id));
    return reply.status(204).send();
  });

  app.delete<{ Params: { id: string } }>('/v1/rules/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params;
    const rows = UUID.test(id) ? await db.delete(permissionRules).where(one(req.auth!.userId, id)).returning({ id: permissionRules.id }) : [];
    return rows.length > 0 ? reply.status(204).send() : sendError(reply, notFound);
  });
}
