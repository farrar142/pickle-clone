import { timingSafeEqual, createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { authIdentities, users } from '@pickle/db';
import type { AppContext } from '../app.js';
import { normalizeAccessCode } from '../config.js';
import { ApiError, sendError } from '../http.js';
import { RateLimiter } from '../rateLimit.js';
import { deviceOf, issueSession } from './session.js';

export const SELF_PROVIDER = 'self';
/** 셀프 서버의 계정은 하나다. */
const SUBJECT = 'owner';
const ATTEMPTS_PER_MINUTE = 5;

const digest = (s: string) => createHash('sha256').update(s).digest();

/** 접속 코드 → 세션(명세 08 §16). `code` 방식을 켠 서버에만 등록된다. */
export function registerSelfAuthRoutes(app: FastifyInstance, ctx: AppContext, accessCode: string): void {
  const { db, now } = ctx;
  const limiter = new RateLimiter(ATTEMPTS_PER_MINUTE, 60_000, now);
  const expected = digest(accessCode);

  app.post('/v1/auth/self', async (req, reply) => {
    const wait = limiter.hit(`ip:${req.ip}`);
    if (wait !== null) return sendError(reply, new ApiError(429, 'rate_limited', '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) }));
    const b = (req.body ?? {}) as { code?: unknown; device?: unknown };
    const device = deviceOf(b.device);
    if (typeof b.code !== 'string' || b.code.length > 100 || !device) return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    if (!timingSafeEqual(digest(normalizeAccessCode(b.code)), expected)) return sendError(reply, new ApiError(401, 'code_invalid', '접속 코드를 확인해 주세요.'));
    return issueSession(ctx, await owner(), device, 'code');
  });

  async function owner(): Promise<string> {
    const find = async () => {
      const [row] = await db
        .select({ userId: authIdentities.userId })
        .from(authIdentities)
        .where(and(eq(authIdentities.provider, SELF_PROVIDER), eq(authIdentities.subject, SUBJECT)))
        .limit(1);
      return row?.userId ?? null;
    };
    const known = await find();
    if (known) return known;
    try {
      return await db.transaction(async (tx) => {
        const [user] = await tx.insert(users).values({ onboardingStep: 'terms' }).returning({ id: users.id });
        await tx.insert(authIdentities).values({ userId: user!.id, provider: SELF_PROVIDER, subject: SUBJECT, email: null });
        return user!.id;
      });
    } catch (e) {
      // 두 기기가 처음에 동시에 들어왔다면 진 쪽은 이긴 쪽의 계정을 쓴다.
      const winner = await find();
      if (winner) return winner;
      throw e;
    }
  }
}
