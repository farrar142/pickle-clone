import { and, eq, lt, notInArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { authFlows, authIdentities, authTickets, consumeInvite, enterableInvite, invites, users } from '@pickle/db';
import { PASSWORD_PROVIDER } from '../password/routes.js';
import type { AppContext } from '../app.js';
import { ApiError, sendError } from '../http.js';
import { buildLoginUrl, PROVIDERS, randomToken, s256, type Provider } from '../idp.js';
import { RateLimiter } from '../rateLimit.js';
import { verifyInviteToken } from '../tokens.js';

/** 외부 OIDC 신원의 `auth_identities.provider`. */
const IDENTITY_PROVIDER = 'oidc';
/** 없앤 접속 코드 로그인의 신원. 옛 DB 에 행이 남아 있다. */
const SELF_PROVIDER = 'self';
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/; // SHA-256 을 base64url 로(패딩 없이)

const START_MAX_PER_WINDOW = 60;
const START_WINDOW_MS = 10 * 60 * 1000;

class SignupRejected extends Error {}

function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return (err.cause?.code ?? err.code) === '23505';
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, config, now, idp } = ctx;
  const ticketUrl = (q: Record<string, string>) => `${config.publicBaseUrl}/app/ticket?${new URLSearchParams(q)}`;
  const fail = (code: string) => ticketUrl({ error: code });

  // 인증 없이 부를 수 있는 입구라 IP 당 횟수를 막고, 만료된 진행 값은 새로 만들 때 함께 지운다.
  const startLimiter = new RateLimiter(START_MAX_PER_WINDOW, START_WINDOW_MS, now);

  app.get('/auth/start', async (req, reply) => {
    const wait = startLimiter.hit(`ip:${req.ip}`);
    if (wait !== null) return sendError(reply, new ApiError(429, 'rate_limited', '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) }));
    const q = req.query as Record<string, string | undefined>;
    const provider = q.provider as Provider | undefined;
    if (!provider || !PROVIDERS.includes(provider)) return sendError(reply, new ApiError(400, 'invalid_request', 'provider 는 google 또는 kakao 여야 한다.'));
    if (!q.app_challenge || !CHALLENGE_RE.test(q.app_challenge)) return sendError(reply, new ApiError(400, 'invalid_request', 'app_challenge 가 올바르지 않다.'));

    let inviteId: string | null = null;
    if (q.invite_token) {
      inviteId = await verifyInviteToken(config.sessionJwtSecret, q.invite_token, now());
      if (inviteId) {
        const [inv] = await db.select({ id: invites.id }).from(invites).where(and(eq(invites.id, inviteId), enterableInvite(new Date(now())))).limit(1);
        if (!inv) inviteId = null;
      }
      if (!inviteId) return reply.redirect(fail('invite_required'), 302);
    }

    const state = randomToken();
    const nonce = randomToken();
    const codeVerifier = randomToken();
    await db.delete(authFlows).where(lt(authFlows.expiresAt, new Date(now())));
    await db.insert(authFlows).values({
      state,
      nonce,
      codeVerifier,
      appChallenge: q.app_challenge,
      inviteId,
      expiresAt: new Date(now() + config.authFlowTtlSeconds * 1000),
    });
    return reply.redirect(buildLoginUrl(config, provider, { state, nonce, codeChallenge: s256(codeVerifier) }), 302);
  });

  app.get('/auth/callback', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    reply.header('cache-control', 'no-store');
    reply.header('referrer-policy', 'no-referrer');

    if (!q.state) return reply.redirect(fail('state_expired'), 302);
    // 진행 값은 한 번만 쓴다. 지우면서 가져와 같은 state 의 재사용·동시 사용을 막는다.
    const [flow] = await db.delete(authFlows).where(eq(authFlows.state, q.state)).returning();
    if (!flow || flow.expiresAt.getTime() <= now()) return reply.redirect(fail('state_expired'), 302);

    if (q.error) return reply.redirect(fail(q.error === 'access_denied' ? 'access_denied' : 'server_error'), 302);
    if (!q.code) return reply.redirect(fail('server_error'), 302);

    let identity;
    try {
      identity = await idp.exchange(q.code, flow.codeVerifier, flow.nonce);
    } catch (e) {
      req.log.warn({ err: e }, 'idp 교환 실패');
      return reply.redirect(fail('server_error'), 302);
    }

    try {
      const userId = await resolveUser(identity.subject, identity.email, flow.inviteId);
      if (!userId) return reply.redirect(fail('invite_required'), 302);
      const [ticket] = await db
        .insert(authTickets)
        .values({ userId, appChallenge: flow.appChallenge, expiresAt: new Date(now() + config.authTicketTtlSeconds * 1000) })
        .returning({ id: authTickets.id });
      return reply.redirect(ticketUrl({ t: ticket!.id }), 302);
    } catch (e) {
      req.log.error({ err: e }, '로그인 처리 실패');
      return reply.redirect(fail('server_error'), 302);
    }
  });

  /** 아는 신원이면 그 사용자, 아니면 초대로 가입. 초대가 없거나 이미 쓰였으면 null. */
  async function resolveUser(subject: string, email: string | null, inviteId: string | null): Promise<string | null> {
    const find = async () => {
      // 앞 판 API 가 옛 공급자 값으로만 만든 사용자도 같은 사람이다.
      const [row] = await db
        .select({ userId: authIdentities.userId })
        .from(authIdentities)
        // 자체 로그인의 신원은 외부 신원이 아니다: subject 가 주소라 섞이면 남의 계정으로 들어간다.
        .where(and(notInArray(authIdentities.provider, [SELF_PROVIDER, PASSWORD_PROVIDER]), eq(authIdentities.subject, subject)))
        .limit(1);
      return row?.userId ?? null;
    };
    const known = await find();
    if (known) return known;
    if (!inviteId) return null;
    try {
      return await db.transaction(async (tx) => {
        const [user] = await tx.insert(users).values({ onboardingStep: 'terms' }).returning({ id: users.id });
        // 옛 공급자 행이 있는 DB 에서는 그 값으로도 남긴다: 배포 중이거나 되돌린 앞 판 API 가 이 사람을 찾는다.
        const [legacy] = await tx
          .select({ provider: authIdentities.provider })
          .from(authIdentities)
          .where(notInArray(authIdentities.provider, [SELF_PROVIDER, PASSWORD_PROVIDER, IDENTITY_PROVIDER]))
          .limit(1);
        const providers = legacy ? [IDENTITY_PROVIDER, legacy.provider] : [IDENTITY_PROVIDER];
        await tx.insert(authIdentities).values(providers.map((provider) => ({ userId: user!.id, provider, subject, email })));
        if (!(await consumeInvite(tx, inviteId, user!.id, new Date(now())))) throw new SignupRejected();
        return user!.id;
      });
    } catch (e) {
      if (e instanceof SignupRejected) return null;
      // 같은 신원이 동시에 가입을 끝냈다면 그 사용자로 로그인한다.
      if (isUniqueViolation(e)) return find();
      throw e;
    }
  }

}
