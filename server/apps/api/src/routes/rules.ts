// 표시가 있는 허락 예외 `/v1/rules`(명세 08 §10). 확인과 삭제는 앱에서만 한다. 예외의 글은 바뀌지 않아 본 글이 곧 그 행의 글이다.
import { and, asc, eq, isNotNull, isNull, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { permissionRules } from '@pickle/db';
import { PERMISSION_RULE_TEXT_LIMIT, shownWhole, type RulesResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = new ApiError(404, 'not_found', '찾을 수 없어요.');
const hidden = new ApiError(409, 'not_shown_whole', '글 전체를 보여 줄 수 없어요. 삭제해 주세요.');

export function registerRuleRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const auth = requireAuth(ctx);
  const mine = (userId: string) => eq(permissionRules.userId, userId);
  // 멈춘 것은 「다시 켜기」를 거친 뒤에 확인한다.
  const marked = (userId: string) => and(mine(userId), eq(permissionRules.tainted, true), isNull(permissionRules.pausedAt));
  const paused = (userId: string) => and(mine(userId), isNotNull(permissionRules.pausedAt));
  const wire = (r: { id: string; text: string }) => ({ id: r.id, text: r.text, confirmable: shownWhole(r.text, PERMISSION_RULE_TEXT_LIMIT) });

  app.get('/v1/rules', { preHandler: auth }, async (req): Promise<RulesResponse> => {
    const list = (where: ReturnType<typeof marked>) => db.select().from(permissionRules).where(where).orderBy(asc(permissionRules.no));
    const { userId } = req.auth!;
    return { rules: (await list(marked(userId))).map(wire), paused: (await list(paused(userId))).map(wire) };
  });

  /** 글 전체를 본 뒤에만 되는 일(확인·다시 켜기). */
  const onShown = (action: 'confirm' | 'resume', where: typeof marked, set: { tainted: false } | { pausedAt: null }) =>
    app.post<{ Params: { id: string } }>(`/v1/rules/:id/${action}`, { preHandler: auth }, async (req, reply) => {
      const { id } = req.params;
      const [rule] = UUID.test(id) ? await db.select().from(permissionRules).where(and(where(req.auth!.userId), eq(permissionRules.id, id))) : [];
      if (!rule) return sendError(reply, notFound);
      if (!shownWhole(rule.text, PERMISSION_RULE_TEXT_LIMIT)) return sendError(reply, hidden);
      await db.update(permissionRules).set(set).where(eq(permissionRules.id, rule.id));
      return reply.status(204).send();
    });
  onShown('confirm', marked, { tainted: false });
  onShown('resume', paused, { pausedAt: null });

  app.delete<{ Params: { id: string } }>('/v1/rules/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params;
    const { userId } = req.auth!;
    const rows = UUID.test(id) ? await db.delete(permissionRules).where(and(or(marked(userId), paused(userId)), eq(permissionRules.id, id))).returning({ id: permissionRules.id }) : [];
    return rows.length > 0 ? reply.status(204).send() : sendError(reply, notFound);
  });
}
