// 말풍선 링크의 미리보기(명세 21 §16.3). 바깥 주소는 `guardedFetch` 로만 받아 내부망 주소를 거절한다.
// 누가 어느 주소를 물었는지는 DB 에도 로그에도 남기지 않는다.
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { RateLimiter } from '../rateLimit.js';
import { readPreview, type LinkPreviewBody } from '../linkPreview.js';

const PER_MINUTE = 60;

const MAX_URL = 2048;

export function registerLinkPreviewRoutes(app: FastifyInstance, ctx: AppContext): void {
  const limiter = new RateLimiter(PER_MINUTE, 60_000, ctx.now);
  // 주소가 조회 기록에 남지 않게 본문으로 받는다.
  app.post('/v1/link-preview', { preHandler: requireAuth(ctx) }, async (req, reply): Promise<LinkPreviewBody | void> => {
    const url = (req.body as { url?: unknown } | null)?.url;
    if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL) return sendError(reply, new ApiError(400, 'bad_request', '주소를 읽지 못했어요.'));
    const wait = limiter.hit(req.auth!.userId);
    if (wait !== null) {
      return sendError(reply, new ApiError(429, 'rate_limited', '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) }));
    }
    return readPreview(url, ctx.previewFetch);
  });
}
