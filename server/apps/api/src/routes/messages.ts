import { and, asc, desc, eq, gt, inArray, isNotNull, lt, lte, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { appendEvent, artifacts, messages, users, notRewound } from '@pickle/db';
import { getCardSnapshot, getCardSnapshots, getOpenCards, publishEnvelope, replyQuotes, touchCalendarDevice, toWireMessage, type Envelope } from '@pickle/events';
import { AROUND_EACH, bundleEtag, findBundle, isEmoji, localeOf, localizeBundle, REACTIONS_MAX, type MessageWindowResponse, type ReactionRequest } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { MAX_TEXT, sendUserMessage } from '../userMessage.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export function registerMessageRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;

  const attached = (m: typeof messages.$inferSelect) => (m.body as { attachments?: Array<{ artifactId: string }> }).attachments ?? [];
  /** 피클이 만든 파일 카드(`kind: file`)가 가리키는 파일. */
  const made = (m: typeof messages.$inferSelect) => (m.kind === 'file' ? String((m.body as { artifactId?: unknown }).artifactId) : null);

  // 지운 첨부는 말풍선에 「지운 파일」로 보인다. 말의 본문은 그대로 두고 내줄 때 표시한다.
  async function deletedAttachments(userId: string, rows: Array<typeof messages.$inferSelect>): Promise<Set<string>> {
    const ids = rows.flatMap((m) => [...attached(m).map((f) => f.artifactId), ...(made(m) ? [made(m)!] : [])]).filter((id) => UUID.test(id));
    if (ids.length === 0) return new Set();
    const found = await db.select({ id: artifacts.id }).from(artifacts).where(and(eq(artifacts.userId, userId), inArray(artifacts.id, ids), isNotNull(artifacts.deletedAt)));
    return new Set(found.map((r) => r.id));
  }

  // 카드 말풍선에는 지금 상태와 그것이 반영한 이벤트 번호를 붙인다(앱은 그 번호 이하의 패치를 버린다).
  async function toWire(userId: string, rows: Array<typeof messages.$inferSelect>) {
    const cardId = (m: (typeof rows)[number]) => String((m.body as { cardId?: unknown }).cardId);
    const snaps = await getCardSnapshots(db, userId, rows.filter((m) => m.kind === 'card').map(cardId));
    const gone = await deletedAttachments(userId, rows);
    const quotes = await replyQuotes(db, userId, rows);
    const wire = rows.map((m) => {
      const w = toWireMessage(m, quotes.get(m.id));
      const snap = m.kind === 'card' ? snaps.get(cardId(m)) : undefined;
      if (snap) return { ...w, body: { ...w.body, state: snap.state, eventSeq: snap.eventSeq } };
      const file = made(m);
      if (file && gone.has(file)) return { ...w, body: { ...w.body, deleted: true } };
      const files = attached(m);
      if (!files.some((f) => gone.has(f.artifactId))) return w;
      return { ...w, body: { ...w.body, attachments: files.map((f) => (gone.has(f.artifactId) ? { ...f, deleted: true } : f)) } };
    });
    return { wire, snaps: [...snaps.values()] };
  }

  app.get('/v1/messages', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const q = req.query as { before?: string; after?: string; around?: string; limit?: string };
    const num = (v: string | undefined) => (v === undefined ? null : Number(v));
    const [before, after, around] = [num(q.before), num(q.after), num(q.around)];
    const limit = q.limit === undefined ? DEFAULT_LIMIT : Number(q.limit);
    const positive = (n: number | null) => n === null || (Number.isSafeInteger(n) && n >= 1);
    if (![before, after, around, limit].every(positive) || [before, after, around].filter((v) => v !== null).length > 1) {
      return sendError(reply, new ApiError(400, 'invalid_request', 'before·after·around 는 하나만, 값은 양의 정수여야 해요.'));
    }
    const userId = req.auth!.userId;
    // lastEventId 를 먼저 읽는다: 그 뒤에 생긴 메시지는 목록에 들어와도 재생에서 한 번 더 오지만(앱이 id 로 거른다),
    // 순서를 바꾸면 목록에도 재생에도 없는 메시지가 생긴다.
    const [u] = await db.select({ last: users.lastEventSeq }).from(users).where(eq(users.id, userId)).limit(1);
    const read = (range: SQL | undefined, order: SQL, n: number) =>
      db.select().from(messages).where(and(notRewound, eq(messages.userId, userId), range)).orderBy(order).limit(n);
    const tail = () => ({ lastEventId: u?.last ?? 0, serverTime: new Date(now()).toISOString() });
    const size = Math.min(limit, MAX_LIMIT);

    if (after === null && around === null) {
      const rows = await read(before === null ? undefined : lt(messages.seq, before), desc(messages.seq), size);
      const { wire } = await toWire(userId, rows.reverse());
      // 처음 받는 목록에만: 범위 밖의 답할 카드.
      const openCards = before === null ? await getOpenCards(db, userId) : undefined;
      return { messages: wire, ...(openCards ? { openCards } : {}), ...tail() };
    }

    // 옛 구간: 하나씩 더 읽어 그 너머가 있는지 안다.
    let rows: Array<typeof messages.$inferSelect>;
    let hasOlder: boolean;
    let hasNewer: boolean;
    if (around !== null) {
      const [at] = await read(eq(messages.seq, around), asc(messages.seq), 1);
      if (!at) return sendError(reply, new ApiError(404, 'not_found', '지워진 대화예요.'));
      const older = await read(lt(messages.seq, around), desc(messages.seq), AROUND_EACH + 1);
      const newer = await read(gt(messages.seq, around), asc(messages.seq), AROUND_EACH + 1);
      [hasOlder, hasNewer] = [older.length > AROUND_EACH, newer.length > AROUND_EACH];
      rows = [...older.slice(0, AROUND_EACH).reverse(), at, ...newer.slice(0, AROUND_EACH)];
    } else {
      const newer = await read(gt(messages.seq, after!), asc(messages.seq), size + 1);
      hasOlder = (await read(lte(messages.seq, after!), desc(messages.seq), 1)).length > 0;
      hasNewer = newer.length > size;
      rows = newer.slice(0, size);
    }
    const { wire, snaps } = await toWire(userId, rows);
    const openCards = snaps.filter((c) => (c.state as { status?: unknown } | null)?.status === 'open').map(({ cardId, bundleRef, state, eventSeq }) => ({ cardId, bundleRef, state, eventSeq }));
    return { messages: wire, hasOlder, hasNewer, openCards, ...tail() } satisfies MessageWindowResponse;
  });

  /** 알림에서 보낸 답장(명세 21 §16.21). 앱이 떠 있지 않아도 되게 `message.send` 를 HTTP 로 받는다. */
  app.post('/v1/messages', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const b = (req.body ?? {}) as { text?: unknown; clientId?: unknown };
    const text = typeof b.text === 'string' ? b.text.trim() : '';
    if (!text || text.length > MAX_TEXT || typeof b.clientId !== 'string' || !UUID.test(b.clientId)) return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    const sent = await sendUserMessage(ctx, req.auth!.userId, { text }, b.clientId);
    if (!sent.ok) return sendError(reply, new ApiError(sent.code === 'rate_limited' ? 429 : 409, sent.code, '보내지 못했어요.'));
    await touchCalendarDevice(ctx.db, req.auth!.sessionId, new Date(ctx.now()));
    await sent.enqueue();
    return { messageId: sent.messageId };
  });

  app.put('/v1/messages/:id/reactions', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { emoji, on } = (req.body ?? {}) as Partial<ReactionRequest>;
    if (typeof emoji !== 'string' || !isEmoji(emoji) || typeof on !== 'boolean') return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    const userId = req.auth!.userId;
    const mine = and(eq(messages.id, id), eq(messages.userId, userId), eq(messages.kind, 'text'));
    const gone = () => sendError(reply, new ApiError(404, 'not_found', '지워진 대화예요.'));
    const [row] = UUID.test(id) ? await db.select().from(messages).where(and(notRewound, mine)) : [];
    if (!row) return gone();
    const base = (await toWire(userId, [row])).wire[0]!;
    const done = await db.transaction(async (tx) => {
      const [at] = await tx.select({ body: messages.body }).from(messages).where(and(notRewound, mine)).for('update');
      if (!at) return null;
      const body = at.body as Record<string, unknown>;
      const had = (body.reactions ?? []) as string[];
      if (had.includes(emoji) === on) return { message: { ...base, body: { ...base.body, reactions: had } }, env: null };
      if (on && had.length >= REACTIONS_MAX) return 'full' as const;
      const reactions = on ? [...had, emoji] : had.filter((e) => e !== emoji);
      await tx.update(messages).set({ body: { ...body, reactions } }).where(eq(messages.id, id));
      const message = { ...base, body: { ...base.body, reactions } };
      const ev = await appendEvent(tx, userId, 'message.updated', { message });
      return { message, env: { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } as Envelope };
    });
    if (done === null) return gone();
    if (done === 'full') return sendError(reply, new ApiError(409, 'too_many', '반응을 더 달 수 없어요.'));
    if (done.env) await publishEnvelope(redis, userId, done.env);
    return done.message;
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
    const found = findBundle(name);
    if (!found) return sendError(reply, new ApiError(404, 'not_found', '번들을 찾을 수 없어요.'));
    const bundle = localizeBundle(localeOf(req.headers['accept-language']), found);
    void reply.header('Vary', 'Accept-Language');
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
