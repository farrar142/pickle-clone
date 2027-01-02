import { addBuiltinNever } from '@pickle/events';
import { APP_PLATFORMS, localeOf, type AppPlatform, type Locale } from '@pickle/protocol';
import { and, eq, lt } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authFlows, authIdentities, authTickets, consumeInvite, enterableInvite, invites, users } from '@pickle/db';
import { finishAdminOidc } from '../admin/login.js';
import type { AppContext } from '../app.js';
import { appHref } from '../appLinks.js';
import { ApiError, sendError } from '../http.js';
import { randomToken, s256, type Identity } from '../idp.js';
import type { OidcButton, OidcProvider } from '../oidcConfig.js';
import { verifyInviteToken } from '../tokens.js';
import { startLimiterOf } from './startLimit.js';

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/; // SHA-256 을 base64url 로(패딩 없이)

class SignupRejected extends Error {}

function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return (err.cause?.code ?? err.code) === '23505';
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, config, now, idps } = ctx;
  const buttons = new Map<string, { provider: OidcProvider; button: OidcButton }>(config.oidc.flatMap((provider) => provider.buttons.map((button) => [button.id, { provider, button }] as const)));
  const buttonIds = [...buttons.keys()].join(', ');
  // 아이폰에서 개발용 앱 스킴을 켰으면 그 주소로, 아니면 https 주소(App Link·Universal Link)로 보낸다.
  const ticketUrl = (platform: AppPlatform | null, q: Record<string, string>) => {
    const params = new URLSearchParams(q);
    const scheme = platform === 'ios' ? appHref(config, 'ios', '/app/ticket', params) : null;
    return scheme ?? `${config.publicBaseUrl}/app/ticket?${params}`;
  };

  // 인증 없이 부를 수 있는 입구라 IP 당 횟수를 막고, 만료된 진행 값은 새로 만들 때 함께 지운다.
  const startLimiter = startLimiterOf(ctx);

  app.get('/auth/start', async (req, reply) => {
    const wait = startLimiter.hit(`ip:${req.ip}`);
    if (wait !== null) return sendError(reply, new ApiError(429, 'rate_limited', '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) }));
    const q = req.query as Record<string, string | undefined>;
    const chosen = buttons.get(q.provider ?? '');
    if (!chosen) return sendError(reply, new ApiError(400, 'invalid_request', `provider 는 ${buttonIds} 가운데 하나여야 한다.`));
    const platform = APP_PLATFORMS.find((p) => p === q.platform) ?? null;
    if (q.platform !== undefined && !platform) return sendError(reply, new ApiError(400, 'invalid_request', `platform 은 ${APP_PLATFORMS.join(', ')} 가운데 하나여야 한다.`));
    if (!q.app_challenge || !CHALLENGE_RE.test(q.app_challenge)) return sendError(reply, new ApiError(400, 'invalid_request', 'app_challenge 가 올바르지 않다.'));

    let inviteId: string | null = null;
    if (q.invite_token) {
      inviteId = await verifyInviteToken(config.sessionJwtSecret, q.invite_token, now());
      if (inviteId) {
        const [inv] = await db.select({ id: invites.id }).from(invites).where(and(eq(invites.id, inviteId), enterableInvite(new Date(now())))).limit(1);
        if (!inv) inviteId = null;
      }
      if (!inviteId) return reply.redirect(ticketUrl(platform, { error: 'invite_required' }), 302);
    }

    const state = randomToken();
    const nonce = randomToken();
    const codeVerifier = randomToken();
    const { provider, button } = chosen;
    let loginUrl: string;
    try {
      loginUrl = await idps.get(provider.name)!.loginUrl(button, { state, nonce, codeChallenge: s256(codeVerifier) });
    } catch (e) {
      req.log.warn({ err: e }, 'idp discovery 실패');
      return reply.redirect(ticketUrl(platform, { error: 'server_error' }), 302);
    }
    await db.delete(authFlows).where(lt(authFlows.expiresAt, new Date(now())));
    await db.insert(authFlows).values({
      state,
      nonce,
      codeVerifier,
      provider: provider.name,
      appChallenge: q.app_challenge,
      inviteId,
      platform,
      expiresAt: new Date(now() + config.authFlowTtlSeconds * 1000),
    });
    return reply.redirect(loginUrl, 302);
  });

  const callback = async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as Record<string, string | undefined>;
    reply.header('cache-control', 'no-store');
    reply.header('referrer-policy', 'no-referrer');

    // 진행 값을 찾기 전에는 플랫폼을 모른다. https 페이지가 아이폰에도 「앱에서 열기」를 보인다.
    if (!q.state) return reply.redirect(ticketUrl(null, { error: 'state_expired' }), 302);
    // 진행 값은 한 번만 쓴다. 지우면서 가져와 같은 state 의 재사용·동시 사용을 막는다.
    const [flow] = await db.delete(authFlows).where(eq(authFlows.state, q.state)).returning();
    if (!flow) return reply.redirect(ticketUrl(null, { error: 'state_expired' }), 302);
    const back = (query: Record<string, string>) => reply.redirect(ticketUrl(flow.platform, query), 302);
    // 관리자 로그인은 앱으로 가지 않고 관리자 로그인 화면에 말한다.
    const fail = (error: string) => (flow.adminBrowser ? reply.redirect('/admin?error=failed', 303) : back({ error }));

    if (flow.expiresAt.getTime() <= now()) return fail('state_expired');
    if (q.error) return fail(q.error === 'access_denied' ? 'access_denied' : 'server_error');
    if (!q.code) return fail('server_error');

    // 코드는 흐름을 시작한 발급자에서만 바꾼다. 다른 발급자의 돌아올 주소로 온 것은 거절한다.
    // 발급자를 적기 전에 시작한 흐름은 경로로 고른다.
    const path = req.url.split('?')[0]!;
    const matching = config.oidc.filter((p) => new URL(p.redirectUri).pathname.endsWith(path));
    const provider = flow.provider ? matching.find((p) => p.name === flow.provider) : matching.length === 1 ? matching[0] : undefined;
    if (!provider) return fail('server_error');

    let identity;
    try {
      identity = await idps.get(provider.name)!.exchange(q.code, flow.codeVerifier, flow.nonce);
    } catch (e) {
      req.log.warn({ err: e }, 'idp 교환 실패');
      return fail('server_error');
    }

    // 계정·초대·티켓을 만드는 아래 길로 가지 않는다.
    if (flow.adminBrowser) return finishAdminOidc(ctx, req, reply, flow.adminBrowser, provider, identity);

    try {
      const userId = await resolveUser(provider, identity, flow.inviteId, localeOf(req.headers['accept-language']));
      if (userId === 'issuer_mismatch') {
        req.log.warn({ provider: provider.name }, '저장된 issuer 와 다른 발급자');
        return fail('server_error');
      }
      if (!userId) return fail('invite_required');
      const [ticket] = await db
        .insert(authTickets)
        .values({ userId, appChallenge: flow.appChallenge!, expiresAt: new Date(now() + config.authTicketTtlSeconds * 1000) })
        .returning({ id: authTickets.id });
      return back({ t: ticket!.id });
    } catch (e) {
      req.log.error({ err: e }, '로그인 처리 실패');
      return fail('server_error');
    }
  };
  app.get('/auth/callback', callback);
  app.get('/auth/callback/:name', callback);

  /**
   * 신원은 (`SUBJECT_KEY`, sub) 다. 이메일로는 잇지 않는다. 아는 신원이면 그 사용자, 아니면 초대로 가입.
   * 초대가 없거나 이미 쓰였으면 null, 저장된 issuer 와 다르면 `issuer_mismatch`.
   */
  async function resolveUser(provider: OidcProvider, { subject, email }: Identity, inviteId: string | null, locale: Locale): Promise<string | null> {
    const find = async () => {
      const mine = and(eq(authIdentities.provider, provider.subjectKey), eq(authIdentities.subject, subject));
      const [row] = await db.select({ userId: authIdentities.userId, issuer: authIdentities.issuer }).from(authIdentities).where(mine).limit(1);
      if (!row) return null;
      if (row.issuer === null) await db.update(authIdentities).set({ issuer: provider.issuer }).where(mine);
      else if (row.issuer !== provider.issuer) return 'issuer_mismatch';
      return row.userId;
    };
    const known = await find();
    if (known) return known;
    if (!inviteId) return null;
    try {
      return await db.transaction(async (tx) => {
        const [user] = await tx.insert(users).values({ onboardingStep: 'terms', locale }).returning({ id: users.id });
        await addBuiltinNever(tx, user!.id);
        await tx.insert(authIdentities).values({ userId: user!.id, provider: provider.subjectKey, subject, email, issuer: provider.issuer });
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
