import { and, desc, eq, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { messages, users } from '@pickle/db';
import { getCardSnapshot, getCardSnapshots, getOpenCards, toWireMessage } from '@pickle/events';
import { bundleEtag, findBundle } from '@pickle/protocol';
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
    const list = rows.reverse();
    // 카드 말풍선에는 지금 상태와 그것이 반영한 이벤트 번호를 붙인다(앱은 그 번호 이하의 패치를 버린다).
    const snaps = await getCardSnapshots(db, userId, list.filter((m) => m.kind === 'card').map((m) => String((m.body as { cardId?: unknown }).cardId)));
    const wire = list.map((m) => {
      const w = toWireMessage(m);
      const snap = m.kind === 'card' ? snaps.get(String((m.body as { cardId?: unknown }).cardId)) : undefined;
      return snap ? { ...w, body: { ...w.body, state: snap.state, eventSeq: snap.eventSeq } } : w;
    });
    // 처음 받는 목록에만: 범위 밖의 답할 카드.
    const openCards = before === null ? await getOpenCards(db, userId) : undefined;
    return { messages: wire, ...(openCards ? { openCards } : {}), lastEventId: u?.last ?? 0, serverTime: new Date(now()).toISOString() };
  });

  // 앱이 채팅을 화면에 띄웠다. 밤사이 모은 알림은 이 때 전의 것을 보내지 않는다(명세 11 §11).
  app.post('/v1/chat/seen', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    await db.update(users).set({ chatSeenAt: new Date(now()) }).where(eq(users.id, req.auth!.userId));
    return reply.code(204).send();
  });

  app.get('/v1/cards/:cardId', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const { cardId } = req.params as { cardId: string };
    // 남의 카드·없는 카드·꼴이 틀린 id 는 모두 404.
    const snap = UUID.test(cardId) ? await getCardSnapshot(db, req.auth!.userId, cardId) : null;
    if (!snap) return sendError(reply, new ApiError(404, 'not_found', '카드를 찾을 수 없어요.'));
    return { taskId: snap.taskId, bundleRef: snap.bundleRef, state: snap.state, eventSeq: snap.eventSeq };
  });

  // 번들 원본은 누구에게나 같고 이름에 버전이 들어 있어 인증 없이 조건부 요청(ETag)으로 받는다.
  app.get('/v1/bundles/:name', async (req, reply) => {
    const { name } = req.params as { name: string };
    const bundle = findBundle(name);
    if (!bundle) return sendError(reply, new ApiError(404, 'not_found', '번들을 찾을 수 없어요.'));
    const etag = bundleEtag(bundle);
    void reply.header('ETag', etag).header('Cache-Control', 'no-cache');
    if (matchesEtag(req.headers['if-none-match'], etag)) return reply.status(304).send();
    return bundle;
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function matchesEtag(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === '*') return true;
  return header.split(',').some((t) => t.trim().replace(/^W\//, '') === etag);
}
