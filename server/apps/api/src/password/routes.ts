import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { authCodes, authIdentities, consumeInvite, invites, passwordCredentials, trustedDevices, usableInvite, users, type Db, type DbExecutor } from '@pickle/db';
import type { DeviceCodeRequired } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { ApiError, sendError } from '../http.js';
import { isMailAddress, type Mail } from '../mail/sender.js';
import type { MailMeta } from '../mail/service.js';
import { deviceOf, issueSession, type DeviceInfo } from '../routes/session.js';
import { verifyInviteToken } from '../tokens.js';
import { AuthCodes, codeMail, equalText, existsMail, newDeviceMail, newRecoveryCodes, sha256, trustDevice, useRecoveryCode, type CodeFlow, type CodePurpose } from './codes.js';
import { registerAccountRoutes } from './accountRoutes.js';
import { lockUser } from './cut.js';
import { clientKey, AuthLimits, DAY, MINUTE, tooMany } from './limits.js';
import { checkNewPassword, hashPassword, verifyPassword } from './passwords.js';

export const PASSWORD_PROVIDER = 'password';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const invalidRequest = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
export const codeInvalid = () => new ApiError(400, 'code_invalid', '코드를 확인해 주세요.');
const badLogin = () => new ApiError(401, 'credentials_invalid', '이메일이나 비밀번호를 확인해 주세요.');
const inviteRequired = () => new ApiError(403, 'invite_required', '초대 코드가 필요해요.');
export const mailUnavailable = () => new ApiError(503, 'mail_unavailable', '지금은 메일을 보낼 수 없어요. 잠시 뒤에 다시 하거나 서버 관리자에게 알려 주세요.');
const signupFailed = () => new ApiError(409, 'signup_failed', '가입할 수 없어요. 로그인해 주세요.');

export type Body = Record<string, unknown>;
export const bodyOf = (req: FastifyRequest): Body => (req.body ?? {}) as Body;

export function text(body: Body, key: string, max: number): string {
  const v = body[key];
  if (typeof v !== 'string' || v.length === 0 || v.length > max) throw invalidRequest();
  return v;
}

/** 주소는 ASCII 하나만. 앞뒤 빈칸을 빼고 소문자로 맞춘다. */
export function emailOf(body: Body): string {
  const email = text(body, 'email', 300).trim().toLowerCase();
  if (!isMailAddress(email)) throw new ApiError(400, 'email_invalid', '이메일 주소를 확인해 주세요.');
  return email;
}

export function deviceIn(body: Body): DeviceInfo {
  const device = deviceOf(body.device);
  if (!device) throw invalidRequest();
  return device;
}

export function flowIdOf(raw: string): string {
  if (!UUID_RE.test(raw)) throw codeInvalid();
  return raw;
}

export function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return (err.cause?.code ?? err.code) === '23505';
}

/** 자체 로그인의 가입·로그인(명세 09 §5). `password` 방식을 켠 서버에만 등록된다. */
export function registerPasswordRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, config, now, redis } = ctx;
  const mail = ctx.mail!;
  const { inviteRequired: needsInvite } = config.password!;
  const limits = new AuthLimits(redis, now);
  const codes = new AuthCodes(config.sessionJwtSecret, now);

  const parts = passwordParts(ctx, limits, codes);
  const { later, account, codeEntry, attempt } = parts;

  app.post('/v1/auth/password/signup/start', async (req) => {
    const b = bodyOf(req);
    const email = emailOf(b);
    const device = deviceIn(b);
    let inviteId: string | null = null;
    if (needsInvite) {
      inviteId = typeof b.inviteToken === 'string' ? await verifyInviteToken(config.sessionJwtSecret, b.inviteToken, now()) : null;
      if (!inviteId) throw inviteRequired();
      const [open] = await db.select({ id: invites.id }).from(invites).where(and(eq(invites.id, inviteId), usableInvite(new Date(now())))).limit(1);
      if (!open) throw inviteRequired();
    }
    if (!mail.healthy) throw mailUnavailable();
    const wait = await limits.sendWait(email, clientKey(req.ip));
    if (wait !== null) throw tooMany(wait);
    if (inviteId && !(await limits.startWithInvite(inviteId, email))) throw new ApiError(409, 'invite_limit', '이 초대 코드로는 더 시작할 수 없어요.');
    if (!(await mail.reserve('signup'))) throw mailUnavailable();
    const existing = await account(email);
    // 있는 주소에도 같은 흐름을 만든다. 코드는 보내지 않으므로 어떤 입력도 맞지 않는다.
    const { flowId, code } = await codes.create(db, { purpose: 'signup', email, deviceId: device.id, inviteId, send: !existing, replace: true });
    later(existing ? existsMail(email) : codeMail(email, code), { purpose: 'signup', flowId });
    return { flowId };
  });

  app.post('/v1/auth/password/signup/verify', async (req) => {
    await codeEntry(req);
    const b = bodyOf(req);
    const flowId = flowIdOf(text(b, 'flowId', 64));
    const code = text(b, 'code', 20);
    const device = deviceIn(b);
    const flow = await attempt(req, flowId, 'signup', device.id);
    if (!codes.matches(flow, code) || !(await codes.use(db, flowId))) throw codeInvalid();
    return { signupToken: codes.signupToken(flow) };
  });

  app.post('/v1/auth/password/signup/complete', async (req) => {
    await codeEntry(req);
    const b = bodyOf(req);
    const token = text(b, 'signupToken', 200);
    const password = text(b, 'password', 512);
    const device = deviceIn(b);
    const expired = () => new ApiError(400, 'signup_expired', '가입 시간이 지났어요. 처음부터 다시 해 주세요.');
    const flowId = token.split('.')[0]!;
    if (!UUID_RE.test(flowId)) throw expired();
    const [flow] = await db.select().from(authCodes).where(and(eq(authCodes.flowId, flowId), eq(authCodes.purpose, 'signup'))).limit(1);
    if (!flow?.usedAt || flow.expiresAt.getTime() <= now() || flow.deviceId !== device.id || !equalText(codes.signupToken(flow), token)) throw expired();
    checkNewPassword(password, flow.email);
    const passwordHash = await hashPassword(password);
    const at = new Date(now());
    try {
      return await db.transaction(async (tx) => {
        const [taken] = await tx.delete(authCodes).where(eq(authCodes.flowId, flowId)).returning({ flowId: authCodes.flowId });
        if (!taken) throw expired();
        const [user] = await tx.insert(users).values({ onboardingStep: 'terms' }).returning({ id: users.id });
        const userId = user!.id;
        await tx.insert(authIdentities).values({ userId, provider: PASSWORD_PROVIDER, subject: flow.email, email: flow.email });
        await tx.insert(passwordCredentials).values({ userId, passwordHash });
        if (needsInvite && !(flow.inviteId && (await consumeInvite(tx, flow.inviteId, userId, at)))) throw inviteRequired();
        const recovery = await newRecoveryCodes(tx, userId);
        const trustToken = await trustDevice(tx, userId, device.id, at);
        // 초대·계정·세션은 함께 생기거나 함께 안 생긴다.
        const session = await issueSession({ ...ctx, db: tx as unknown as Db }, userId, device, 'password');
        return { ...session, trustToken, recoveryCodes: recovery };
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw signupFailed();
      throw e;
    }
  });

  app.post('/v1/auth/password/login', async (req) => {
    const b = bodyOf(req);
    const email = emailOf(b);
    const password = text(b, 'password', 512);
    const device = deviceIn(b);
    await limits.check('login-ip', clientKey(req.ip), 100, 15 * MINUTE);
    const found = await account(email);
    const trustHash = typeof b.trustToken === 'string' && b.trustToken.length <= 100 ? sha256(b.trustToken) : null;
    const mine = and(eq(trustedDevices.userId, found?.userId ?? '00000000-0000-0000-0000-000000000000'), eq(trustedDevices.deviceId, device.id), eq(trustedDevices.tokenHash, trustHash ?? ''));
    const [trusted] = await db.select({ userId: trustedDevices.userId }).from(trustedDevices).where(mine).limit(1);
    // 믿는 기기는 주소 한도 대신 토큰의 한도를 쓴다: 남이 틀린 비밀번호를 넣어 주인을 잠그지 못한다.
    if (trusted) await limits.check('login-trust', trustHash!, 10, 15 * MINUTE);
    else {
      await limits.check('login', `${email} ${clientKey(req.ip)}`, 10, 15 * MINUTE);
      await limits.check('login-day', email, 100, DAY);
    }
    if (!(await verifyPassword(found?.passwordHash ?? null, password))) throw badLogin();
    const { userId, passwordHash } = found!;
    // 확인하는 사이에 비밀번호가 바뀌었으면 옛 비밀번호의 로그인이다.
    const unchanged = <T>(work: (tx: DbExecutor) => Promise<T>): Promise<T> =>
      db.transaction(async (tx) => {
        await lockUser(tx, userId);
        const [cur] = await tx.select({ passwordHash: passwordCredentials.passwordHash }).from(passwordCredentials).where(eq(passwordCredentials.userId, userId)).limit(1);
        if (cur?.passwordHash !== passwordHash) throw badLogin();
        return work(tx);
      });
    if (trusted) {
      const session = await unchanged(async (tx) => {
        const still = await tx.update(trustedDevices).set({ lastUsedAt: new Date(now()) }).where(mine).returning({ userId: trustedDevices.userId });
        return still.length > 0 ? issueSession({ ...ctx, db: tx as unknown as Db }, userId, device, 'password') : null;
      });
      if (session) return session;
    }
    // 새 기기: 메일 코드. 보내지 못해도 흐름은 만든다(복구 코드).
    const wait = mail.healthy ? await limits.sendWait(email, clientKey(req.ip)) : null;
    const send = mail.healthy && wait === null && (await mail.reserve('device'));
    const { flowId, code } = await unchanged((tx) => codes.create(tx, { purpose: 'device', email, deviceId: device.id, userId, send, replace: send }));
    if (send) later(codeMail(email, code), { purpose: 'device', flowId, userId });
    return { status: 'device_code_required', flowId, mail: send, ...(wait === null ? {} : { retryAfterSeconds: wait }) } satisfies DeviceCodeRequired;
  });

  app.post('/v1/auth/password/login/verify', async (req) => {
    await codeEntry(req);
    const b = bodyOf(req);
    const flowId = flowIdOf(text(b, 'flowId', 64));
    const device = deviceIn(b);
    const byRecovery = b.recoveryCode !== undefined;
    const code = text(b, byRecovery ? 'recoveryCode' : 'code', 40);
    const flow = await attempt(req, flowId, 'device', device.id);
    const userId = flow.userId!;
    const at = new Date(now());
    if (byRecovery) await limits.checkAddressDay('recovery-day', flow.email, clientKey(req.ip), 10);
    else if (!codes.matches(flow, code)) throw codeInvalid();
    const done = await db.transaction(async (tx) => {
      await lockUser(tx, userId);
      // 복구 코드가 틀리면 흐름은 남는다. 흐름을 진 쪽의 복구 코드는 쓰이지 않는다.
      if (!(await codes.use(tx, flowId))) throw codeInvalid();
      if (byRecovery && !(await useRecoveryCode(tx, userId, code, at))) throw codeInvalid();
      const trustToken = await trustDevice(tx, userId, device.id, at);
      return { ...(await issueSession({ ...ctx, db: tx as unknown as Db }, userId, device, 'password')), trustToken };
    });
    if (await mail.reserve('notice')) later(newDeviceMail(flow.email), { purpose: 'notice', userId });
    return done;
  });

  registerAccountRoutes(app, ctx, parts, limits, codes);
}

export type PasswordParts = ReturnType<typeof passwordParts>;

/** 가입·로그인과 계정 관리 라우트가 함께 쓰는 것. */
function passwordParts(ctx: AppContext, limits: AuthLimits, codes: AuthCodes) {
  const { db } = ctx;
  const mail = ctx.mail!;
  return {
    /** 답을 보낸 뒤에 보낸다: 걸리는 시간이 주소에 따라 다르지 않게. */
    later: (m: Mail, meta: MailMeta) => void setImmediate(() => void mail.deliver(m, meta)),
    account: async (email: string) => {
      const [row] = await db
        .select({ userId: authIdentities.userId, passwordHash: passwordCredentials.passwordHash })
        .from(authIdentities)
        .innerJoin(passwordCredentials, eq(passwordCredentials.userId, authIdentities.userId))
        .where(and(eq(authIdentities.provider, PASSWORD_PROVIDER), eq(authIdentities.subject, email)))
        .limit(1);
      return row ?? null;
    },
    /** 코드를 넣는 입구는 모두 IP 횟수를 센다. */
    codeEntry: (req: FastifyRequest) => limits.check('code-ip', clientKey(req.ip), 60, 10 * MINUTE),
    /** 주소·IP 마다 하루 50번, 코드 하나에 5번. */
    attempt: async (req: FastifyRequest, flowId: string, purpose: CodePurpose, deviceId: string): Promise<CodeFlow> => {
      const found = await codes.find(db, flowId, purpose, deviceId);
      if (!found) throw codeInvalid();
      const flow = await codes.attempt(db, flowId, purpose, deviceId);
      if (!flow) throw codeInvalid();
      // 다 쓴 흐름은 주소의 하루 횟수를 더 쓰지 않는다.
      await limits.checkAddressDay('code-day', flow.email, clientKey(req.ip), 50);
      return flow;
    },
  };
}

/** 로그인 라우트의 오류. DB 오류 객체에는 넣은 값이 실리므로 코드만 남기고, 답은 정해 둔 글이다. */
export function loginErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((e: { statusCode?: number; code?: string; cause?: { code?: string } }, _req, reply) => {
    if (e instanceof ApiError) return sendError(reply, e);
    if (e.statusCode && e.statusCode < 500) return sendError(reply, invalidRequest());
    console.error(JSON.stringify({ event: 'login_error', code: e.cause?.code ?? e.code ?? null }));
    return sendError(reply, new ApiError(500, 'server_error', '로그인 중 문제가 생겼어요.'));
  });
}
