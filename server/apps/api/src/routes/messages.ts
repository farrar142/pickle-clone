import { and, desc, eq, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { messages, users } from '@pickle/db';
import { toWireMessage } from '@pickle/events';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export function registerMessageRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, now } = ctx;

  app.get('/v1/messages', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const q = req.query as { before?: string; limit?: string };
    const before = q.before === undefined ? null : Number(q.before);
    const limit = q.limit === undefined ? DEFAULT_LIMIT : Number(q.limit);
    if ((before !== null && (!Number.isSafeInteger(before) || before < 1)) || !Number.isSafeInteger(limit) || limit < 1) {
      return sendError(reply, new ApiError(400, 'invalid_request', 'before 와 limit 은 양의 정수여야 해요.'));
    }
    const userId = req.auth!.userId;
    // lastEventId 를 먼저 읽는다: 그 뒤에 생긴 메시지는 목록에 들어와도 재생에서 한 번 더 오지만(앱이 id 로 거른다),
    // 순서를 바꾸면 목록에도 재생에도 없는 메시지가 생긴다.
    const [u] = await db.select({ last: users.lastEventSeq }).from(users).where(eq(users.id, userId)).limit(1);
    const rows = await db
      .select()
      .from(messages)
      .where(and(eq(messages.userId, userId), before === null ? undefined : lt(messages.seq, before)))
      .orderBy(desc(messages.seq))
      .limit(Math.min(limit, MAX_LIMIT));
    return { messages: rows.reverse().map(toWireMessage), lastEventId: u?.last ?? 0, serverTime: new Date(now()).toISOString() };
  });
}
