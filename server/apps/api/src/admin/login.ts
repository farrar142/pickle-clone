// 관리자 로그인(명세 24): 외부 로그인, 이메일·비밀번호 + 메일 코드, 로그아웃.
// 계정·초대·기기를 만들지 않는다. 앱의 로그인과 횟수 제한을 함께 세고, 앱 세션은 만들지 않는다.
import { randomUUID } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authFlows, authIdentities } from '@pickle/db';
import { localeOf } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { html } from '../html.js';
import { ApiError } from '../http.js';
import { randomToken, s256, type Identity } from '../idp.js';
import type { OidcProvider } from '../oidcConfig.js';
import { adminCodeMail, AuthCodes, mailIn, useRecoveryCode } from '../password/codes.js';
import { AuthLimits, clientKey } from '../password/limits.js';
import { verifyPassword } from '../password/passwords.js';
import { codeInvalid, emailOf, flowIdOf, mailUnavailable, text, UUID_RE } from '../password/request.js';
import { badLogin, limitPasswordAddress, limitPasswordIp, passwordParts, unchangedPassword } from '../password/routes.js';
import { startLimiterOf } from '../routes/startLimit.js';
import { CSP_OPEN_FORMS, failure, sendDocument } from './page.js';
import { adminOf, browserOf, closeAdminSession, digest, keepBrowser, keepSession, mayAdminister, openAdminSession } from './session.js';

const FAILED = '로그인하지 못했어요. 다시 해 주세요';
const DENIED = '들어갈 수 없는 계정이에요';
const ERRORS = { failed: FAILED, denied: DENIED };

const toLogin = (reply: FastifyReply, error: keyof typeof ERRORS) => reply.redirect(`/admin?error=${error}`, 303);

function loginPage(ctx: AppContext, reply: FastifyReply, status: number, error: string | null, email = ''): FastifyReply {
  const buttons = ctx.config.oidc.flatMap((p) => p.buttons);
  void reply.header('content-security-policy', CSP_OPEN_FORMS);
  return sendDocument(
    reply,
    status,
    '로그인 · 피클 관리자',
    html`<main class="narrow"><h1>피클 관리자</h1>${error ? failure(error) : ''}${
      buttons.length > 0
        ? html`<form class="card" method="post" action="/admin/login/oidc">${buttons.map((b) => html`<button class="b wide" name="provider" value="${b.id}">${b.label}</button>`)}</form>`
        : ''
    }${
      ctx.config.password
        ? html`<form class="card" method="post" action="/admin/login/password"><label class="field">이메일 <input class="in" name="email" type="email" autocomplete="username" required value="${email}"></label><label class="field">비밀번호 <input class="in" name="password" type="password" autocomplete="current-password" required></label><button class="b p wide">로그인</button></form>`
        : ''
    }</main>`,
  );
}

/** `/auth/callback` 이 관리자 흐름을 받았을 때. 신원은 읽기만 하고 아무것도 잇거나 만들지 않는다. */
export async function finishAdminOidc(
  ctx: AppContext,
  req: FastifyRequest,
  reply: FastifyReply,
  adminBrowser: string,
  provider: OidcProvider,
  { subject }: Identity,
): Promise<FastifyReply> {
  const browser = browserOf(req);
  // 시작한 브라우저만 끝낸다.
  if (!browser || digest(browser) !== adminBrowser) return toLogin(reply, 'failed');
  try {
    const [row] = await ctx.db
      .select({ userId: authIdentities.userId, issuer: authIdentities.issuer })
      .from(authIdentities)
      .where(and(eq(authIdentities.provider, provider.subjectKey), eq(authIdentities.subject, subject)))
      .limit(1);
    if (row && row.issuer !== null && row.issuer !== provider.issuer) return toLogin(reply, 'failed');
    const token = row ? await ctx.db.transaction((tx) => openAdminSession(tx, ctx, row.userId)) : null;
    if (!token) return toLogin(reply, 'denied');
    keepSession(reply, token);
    return reply.redirect('/admin/reports', 303);
  } catch (e) {
    req.log.error({ err: e }, '관리자 로그인 처리 실패');
    return toLogin(reply, 'failed');
  }
}

/** 로그인 길. `scope` 는 `/admin` 아래이고 폼 본문과 같은 출처 검사가 걸려 있다. */
export function registerAdminLogin(scope: FastifyInstance, ctx: AppContext): void {
  const { db, config, now, idps } = ctx;
  const formOf = (req: FastifyRequest) => (req.body ?? {}) as Record<string, string>;
  const queryOf = (req: FastifyRequest) => req.query as Record<string, string | undefined>;

  scope.get('/', async (req, reply) => {
    if (await adminOf(ctx, req)) return reply.redirect('/admin/reports', 303);
    const error = queryOf(req).error;
    return loginPage(ctx, reply, 200, error === 'failed' || error === 'denied' ? ERRORS[error] : null);
  });

  scope.post('/logout', async (req, reply) => {
    await closeAdminSession(ctx, req, reply);
    return reply.redirect('/admin', 303);
  });

  if (config.oidc.length > 0) {
    const startLimiter = startLimiterOf(ctx);
    const buttons = new Map(config.oidc.flatMap((provider) => provider.buttons.map((button) => [button.id, { provider, button }] as const)));

    scope.post('/login/oidc', async (req, reply) => {
      const wait = startLimiter.hit(`ip:${req.ip}`);
      if (wait !== null) return loginPage(ctx, reply.header('retry-after', String(wait)), 429, '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.');
      const chosen = buttons.get(formOf(req).provider ?? '');
      if (!chosen) return toLogin(reply, 'failed');
      const { provider, button } = chosen;
      const browser = browserOf(req) ?? randomUUID();
      const state = randomToken();
      const nonce = randomToken();
      const codeVerifier = randomToken();
      let loginUrl: string;
      try {
        loginUrl = await idps.get(provider.name)!.loginUrl(button, { state, nonce, codeChallenge: s256(codeVerifier) });
      } catch (e) {
        req.log.warn({ err: e }, 'idp discovery 실패');
        return toLogin(reply, 'failed');
      }
      await db.delete(authFlows).where(lt(authFlows.expiresAt, new Date(now())));
      await db.insert(authFlows).values({ state, nonce, codeVerifier, provider: provider.name, adminBrowser: digest(browser), expiresAt: new Date(now() + config.authFlowTtlSeconds * 1000) });
      keepBrowser(reply, browser);
      return reply.redirect(loginUrl, 303);
    });
  }

  if (config.password) registerAdminPassword(scope, ctx);
}

function registerAdminPassword(scope: FastifyInstance, ctx: AppContext): void {
  const { db, config, now, redis } = ctx;
  const mail = ctx.mail!;
  const limits = new AuthLimits(redis, now);
  const codes = new AuthCodes(config.sessionJwtSecret, now);
  const { later, account, codeEntry, attempt } = passwordParts(ctx, limits, codes);
  const formOf = (req: FastifyRequest) => (req.body ?? {}) as Record<string, string>;

  /** 앱의 처음 쓰는 기기 화면과 같은 말이다. 메일을 보내지 못한 흐름은 복구 코드만 받는다. */
  function codePage(reply: FastifyReply, status: number, o: { flowId: string; email: string; mailed: boolean; recovery: boolean; error: string | null }): FastifyReply {
    const recovery = o.recovery || !o.mailed;
    const here = `/admin/code?flow=${o.flowId}&mail=${o.mailed ? 1 : 0}`;
    return sendDocument(
      reply,
      status,
      '로그인 · 피클 관리자',
      html`<main class="narrow"><h1>${recovery ? '복구 코드를 입력해 주세요' : '확인 코드를 입력해 주세요'}</h1>${o.error ? failure(o.error) : ''}${
        !o.mailed ? failure(mailUnavailable().message) : ''
      }<form class="card" method="post" action="/admin/login/code"><input type="hidden" name="flow" value="${o.flowId}"><input type="hidden" name="mail" value="${o.mailed ? 1 : 0}">${
        recovery
          ? html`<label class="field">복구 코드 <input class="in" name="recoveryCode" maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>`
          : html`<p>${o.email}로 코드를 보냈어요. 메일이 안 오면 스팸함을 확인해 주세요.</p><label class="field">확인 코드 <input class="in" name="code" maxlength="40" inputmode="numeric" autocomplete="one-time-code" required></label>`
      }<button class="b p wide">확인</button></form>${recovery ? '' : html`<p><a href="${here}&recovery=1">복구 코드 쓰기</a></p>`}<p><a href="/admin">뒤로</a></p></main>`,
    );
  }

  scope.post('/login/password', async (req, reply) => {
    const b = formOf(req);
    try {
      const email = emailOf(b);
      const password = text(b, 'password', 512);
      await limitPasswordIp(limits, req.ip);
      const found = await account(email);
      await limitPasswordAddress(limits, email, req.ip);
      if (!(await verifyPassword(found?.passwordHash ?? null, password))) throw badLogin();
      const { userId, passwordHash } = found!;
      // 들어갈 수 없는 계정에는 코드를 보내지 않는다.
      if (!(await mayAdminister(db, ctx, userId))) return toLogin(reply, 'denied');
      const browser = browserOf(req) ?? randomUUID();
      const wait = mail.healthy ? await limits.sendWait(email, clientKey(req.ip)) : null;
      const send = mail.healthy && wait === null && (await mail.reserve('device'));
      const { flowId, code } = await unchangedPassword(db, userId, passwordHash, (tx) => codes.create(tx, { purpose: 'admin', email, deviceId: browser, userId, send, replace: send }));
      if (send) later(mailIn(localeOf(req.headers['accept-language']), adminCodeMail(email, code)), { purpose: 'device', flowId, userId });
      keepBrowser(reply, browser);
      return reply.redirect(`/admin/code?flow=${flowId}&mail=${send ? 1 : 0}`, 303);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.status === 429) void reply.headers(e.headers);
      return loginPage(ctx, reply, e.status, e.message, (b.email ?? '').slice(0, 300));
    }
  });

  const flowOf = async (req: FastifyRequest, flowId: string) => {
    const browser = browserOf(req);
    return browser && UUID_RE.test(flowId) ? codes.find(db, flowId, 'admin', browser) : null;
  };

  scope.get('/code', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const flow = await flowOf(req, q.flow ?? '');
    if (!flow) return toLogin(reply, 'failed');
    return codePage(reply, 200, { flowId: flow.flowId, email: flow.email, mailed: q.mail !== '0', recovery: q.recovery === '1', error: null });
  });

  scope.post('/login/code', async (req, reply) => {
    const b = formOf(req);
    const byRecovery = b.recoveryCode !== undefined;
    try {
      await codeEntry(req);
      const flowId = flowIdOf(text(b, 'flow', 64));
      const code = text(b, byRecovery ? 'recoveryCode' : 'code', 40);
      const browser = browserOf(req);
      if (!browser || !(await flowOf(req, flowId))) return toLogin(reply, 'failed');
      const flow = await attempt(req, flowId, 'admin', browser);
      const userId = flow.userId!;
      if (byRecovery) await limits.checkAddressDay('recovery-day', flow.email, clientKey(req.ip), 10);
      else if (!codes.matches(flow, code)) throw codeInvalid();
      const token = await db.transaction(async (tx) => {
        const opened = await openAdminSession(tx, ctx, userId);
        // 흐름을 진 쪽의 복구 코드는 쓰이지 않고, 복구 코드가 틀리면 흐름은 남는다.
        if (!(await codes.use(tx, flowId))) throw codeInvalid();
        if (opened && byRecovery && !(await useRecoveryCode(tx, userId, code, new Date(now())))) throw codeInvalid();
        return opened;
      });
      if (!token) return toLogin(reply, 'denied');
      keepSession(reply, token);
      return reply.redirect('/admin/reports', 303);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.status === 429) void reply.headers(e.headers);
      // 시간이 지났거나 없어진 흐름은 처음부터 다시 한다.
      const flow = await flowOf(req, b.flow ?? '');
      if (!flow) return e.status === 429 ? loginPage(ctx, reply, 429, e.message) : toLogin(reply, 'failed');
      return codePage(reply, e.status, { flowId: flow.flowId, email: flow.email, mailed: b.mail !== '0', recovery: byRecovery, error: e.message });
    }
  });
}
