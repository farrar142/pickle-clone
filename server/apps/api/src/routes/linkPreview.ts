// 말풍선 링크의 미리보기(명세 21 §16.3). 바깥 주소는 `guardedFetch` 로만 받아 내부망 주소를 거절한다.
// 누가 어느 주소를 물었는지는 DB 에도 로그에도 남기지 않는다.
import { extractUrls } from '@pickle/core/base/links.js';
import { wasSeenUrl } from '@pickle/core/base/seenUrls.js';
import { messages, notRewound, type Db } from '@pickle/db';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { RateLimiter } from '../rateLimit.js';
import { NO_PREVIEW, readPreview, type LinkPreviewBody } from '../linkPreview.js';

const PER_MINUTE = 60;

const MAX_URL = 2048;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const textOf = (body: unknown) => {
  const text = (body as { text?: unknown } | null)?.text;
  return typeof text === 'string' ? text : '';
};

/** 그 말에 있는 주소이고, 사용자가 쓴 말이거나 이 대화에 이미 나온 주소인가. */
async function allowed(db: Db, userId: string, messageId: string, url: string): Promise<boolean> {
  const [said] = await db.select({ role: messages.role, body: messages.body }).from(messages).where(and(eq(messages.id, messageId), eq(messages.userId, userId), notRewound)).limit(1);
  if (!said || !extractUrls(textOf(said.body)).includes(url)) return false;
  if (said.role === 'user') return true;
  if (await wasSeenUrl(db, userId, url)) return true;
  const typed = await db
    .select({ body: messages.body })
    .from(messages)
    .where(and(eq(messages.userId, userId), eq(messages.role, 'user'), notRewound, sql`strpos(${messages.body}->>'text', ${url.replace(/^https:\/\/(?=www\.)/i, '')}) > 0`));
  return typed.some((m) => extractUrls(textOf(m.body)).includes(url));
}

export function registerLinkPreviewRoutes(app: FastifyInstance, ctx: AppContext): void {
  const limiter = new RateLimiter(PER_MINUTE, 60_000, ctx.now);
  // 주소가 조회 기록에 남지 않게 본문으로 받는다.
  app.post('/v1/link-preview', { preHandler: requireAuth(ctx) }, async (req, reply): Promise<LinkPreviewBody | void> => {
    const { url, messageId } = (req.body ?? {}) as { url?: unknown; messageId?: unknown };
    if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL || typeof messageId !== 'string' || !UUID.test(messageId)) return sendError(reply, new ApiError(400, 'bad_request', '주소를 읽지 못했어요.'));
    const wait = limiter.hit(req.auth!.userId);
    if (wait !== null) {
      return sendError(reply, new ApiError(429, 'rate_limited', '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) }));
    }
    if (!(await allowed(ctx.db, req.auth!.userId, messageId, url))) return NO_PREVIEW;
    return readPreview(url, ctx.previewFetch);
  });
}
