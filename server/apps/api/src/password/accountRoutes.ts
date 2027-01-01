import { and, eq, isNull, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { authIdentities, passwordCredentials, sessions, type Db, type DbExecutor, vaultKeys } from '@pickle/db';
import { localeOf, type PasswordStatusResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError } from '../http.js';
import { dropSignInMethods, resetMfa, signIn } from '../mfa/gate.js';
import {
  addedElsewhereMail,
  addedMail,
  codeMail,
  mailIn,
  countRecoveryCodes,
  existsMail,
  findRecoveryCode,
  newRecoveryCodes,
  passwordChangedMail,
  trustDevice,
  useRecoveryCode,
  type AuthCodes,
} from './codes.js';
import { announceResetHold, holdForResetTx } from '@pickle/events';
import { closeCutCalls } from '../callCut.js';
import { announceAccountCut } from './accountCut.js';
import { announceSignInCut, cutGrants, cutSignIns, lockUser, setPasswordHash } from './cut.js';
import { clientKey, DAY, MINUTE, tooMany, type AuthLimits } from './limits.js';
import { checkNewPassword, hashPassword, verifyPassword } from './passwords.js';
import { bodyOf, codeInvalid, deviceIn, emailOf, flowIdOf, isUniqueViolation, mailUnavailable, PASSWORD_PROVIDER, text } from './request.js';
import type { PasswordParts } from './routes.js';

const NOBODY = '00000000-0000-0000-0000-000000000000';

/** 재설정·이메일 로그인 추가·바꾸기·복구 코드(명세 09 §5·§8). */
export function registerAccountRoutes(app: FastifyInstance, ctx: AppContext, parts: PasswordParts, limits: AuthLimits, codes: AuthCodes): void {
  const { db, now } = ctx;
  const mail = ctx.mail!;
  const { later, account, codeEntry, attempt } = parts;
  const auth = requireAuth(ctx);

  const notice = async (m: ReturnType<typeof passwordChangedMail>, userId: string) => {
    if (await mail.reserve('notice')) later(m, { purpose: 'notice', userId });
  };

  /** 잠근 뒤에 다시 본다: 확인하는 사이에 끊긴 세션이나 바뀐 비밀번호로는 쓰지 못한다. */
  const stillSignedIn = async (tx: DbExecutor, userId: string, sessionId: string, passwordHash?: string) => {
    await lockUser(tx, userId);
    const [live] = await tx.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt))).limit(1);
    if (!live) throw new ApiError(401, 'unauthorized', '로그인이 필요해요.');
    if (passwordHash === undefined) return;
    const [cur] = await tx.select({ passwordHash: passwordCredentials.passwordHash }).from(passwordCredentials).where(eq(passwordCredentials.userId, userId)).limit(1);
    if (cur?.passwordHash !== passwordHash) throw new ApiError(403, 'password_invalid', '지금 비밀번호를 확인해 주세요.');
  };

  app.post('/v1/auth/password/reset/start', async (req) => {
    const b = bodyOf(req);
    const email = emailOf(b);
    const device = deviceIn(b);
    if (!mail.healthy) throw mailUnavailable();
    const wait = await limits.sendWait(email, clientKey(req.ip));
    if (wait !== null) throw tooMany(wait);
    // 없는 주소도 하루 상한에서 같게 센다.
    await limits.check('reset-day-ip', clientKey(req.ip), 15, DAY);
    if (!(await mail.reserve('reset'))) throw mailUnavailable();
    const found = await account(email);
    const { flowId, code } = await codes.create(db, { purpose: 'reset', email, deviceId: device.id, userId: found?.userId ?? null, send: !!found, replace: true });
    if (found) later(mailIn(localeOf(req.headers['accept-language']), codeMail(email, code)), { purpose: 'reset', flowId, userId: found.userId });
    return { flowId };
  });

  /** 메일 코드(`flowId`,`code`) 또는 복구 코드(`recoveryCode`). 복구 코드는 메일 없이도 된다. */
  app.post('/v1/auth/password/reset/complete', async (req) => {
    const b = bodyOf(req);
    const email = emailOf(b);
    const password = text(b, 'password', 512);
    const device = deviceIn(b);
    const recoveryCode = b.recoveryCode === undefined ? null : text(b, 'recoveryCode', 40);
    const at = new Date(now());

    let userId: string;
    let flowId: string | null = null;
    /** 서버 관리자가 준 코드로 하는 복구. */
    let byOperator = false;
    if (recoveryCode !== null) {
      const found = await account(email);
      const kind = await findRecoveryCode(db, found?.userId ?? NOBODY, recoveryCode, at);
      // `account recover` 의 코드는 주소·IP 한도를 건너뛴다: 남의 시도에 막힌 주인이 들어오는 길.
      byOperator = kind === 'operator';
      if (!byOperator) {
        await codeEntry(req);
        await limits.checkAddressDay('recovery-day', email, clientKey(req.ip), 10);
      }
      checkNewPassword(password, email);
      if (!found || !kind) throw codeInvalid();
      userId = found.userId;
    } else {
      await codeEntry(req);
      flowId = flowIdOf(text(b, 'flowId', 64));
      const code = text(b, 'code', 20);
      checkNewPassword(password, email);
      const flow = await attempt(req, flowId, 'reset', device.id);
      if (flow.email !== email || !flow.userId || !codes.matches(flow, code)) throw codeInvalid();
      userId = flow.userId;
    }

    const passwordHash = await hashPassword(password);
    const done = await db.transaction(async (tx) => {
      await lockUser(tx, userId);
      if (flowId ? !(await codes.use(tx, flowId)) : !(await useRecoveryCode(tx, userId, recoveryCode!, at))) throw codeInvalid();
      await setPasswordHash(tx, userId, passwordHash, at);
      const sessionIds = await cutSignIns(tx, userId, at);
      const pcIds = await cutGrants(tx, userId, at);
      // 옮긴 보관함 키는 거둘 수 없어, 옮긴 적이 있으면 앱이 알린다.
      const [key] = await tx.select({ takenAt: vaultKeys.takenAt }).from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
      const held = await holdForResetTx(tx, userId, at);
      // 앞의 복구 코드는 누가 가졌는지 알 수 없다: 모두 버리고 새로 준다.
      const recoveryCodes = await newRecoveryCodes(tx, userId);
      const trustToken = await trustDevice(tx, userId, device.id, at);
      // 새로 등록한 로그인 수단은 남이 만들었을 수 있다. 관리자의 복구는 잃은 2단계 수단도 끈다.
      await dropSignInMethods(tx, userId);
      if (byOperator) await resetMfa(tx, userId);
      const session = await signIn({ ...ctx, db: tx as unknown as Db }, userId, device, 'password', b.mfa === true);
      return { sessionIds, pcIds, held, body: { ...session, trustToken, recoveryCodes, keyTaken: !!key?.takenAt } };
    });
    await announceSignInCut(db, ctx.redis, userId, done.sessionIds);
    await announceAccountCut(ctx, userId, done.pcIds);
    await announceResetHold(db, ctx.redis, userId, done.held);
    await notice(mailIn(localeOf(req.headers['accept-language']), passwordChangedMail(email)), userId);
    return done.body;
  });

  const identityOf = async (userId: string) => {
    const [row] = await db
      .select({ email: authIdentities.subject, passwordHash: passwordCredentials.passwordHash })
      .from(authIdentities)
      .innerJoin(passwordCredentials, eq(passwordCredentials.userId, authIdentities.userId))
      .where(and(eq(authIdentities.userId, userId), eq(authIdentities.provider, PASSWORD_PROVIDER)))
      .limit(1);
    return row ?? null;
  };

  /** 지금 비밀번호를 확인한다. 훔친 세션으로 맞혀 보지 못하게 계정마다 센다. */
  const current = async (userId: string, password: string) => {
    await limits.check('current', userId, 10, 15 * MINUTE);
    const mine = await identityOf(userId);
    if (!mine) throw new ApiError(409, 'no_password', '이메일 로그인이 없는 계정이에요.');
    if (!(await verifyPassword(mine.passwordHash, password))) throw new ApiError(403, 'password_invalid', '지금 비밀번호를 확인해 주세요.');
    return mine;
  };

  const alreadyAdded = () => new ApiError(409, 'already_added', '이미 이메일 로그인이 있어요.');

  app.get('/v1/auth/password/status', { preHandler: auth }, async (req): Promise<PasswordStatusResponse> => {
    const { userId } = req.auth!;
    const mine = await identityOf(userId);
    return { email: mine?.email ?? null, recoveryCodesLeft: mine ? await countRecoveryCodes(db, userId) : 0 };
  });

  app.post('/v1/auth/password/add', { preHandler: auth }, async (req) => {
    const { userId, sessionId } = req.auth!;
    const b = bodyOf(req);
    const email = emailOf(b);
    const device = deviceIn(b);
    if (!(await ctx.reauth.isFresh({ userId, sessionId }))) throw new ApiError(403, 'reauth_required', '다시 로그인해 주세요.');
    if (await identityOf(userId)) throw alreadyAdded();
    if (!mail.healthy) throw mailUnavailable();
    const wait = await limits.sendWait(email, clientKey(req.ip));
    if (wait !== null) throw tooMany(wait);
    if (!(await mail.reserve('add'))) throw mailUnavailable();
    const taken = await account(email);
    const { flowId, code } = await codes.create(db, { purpose: 'add', email, deviceId: device.id, userId, send: !taken, replace: true });
    later(mailIn(localeOf(req.headers['accept-language']), taken ? existsMail(email) : codeMail(email, code)), { purpose: 'add', flowId, userId });
    return { flowId };
  });

  app.post('/v1/auth/password/add/verify', { preHandler: auth }, async (req) => {
    const { userId, sessionId } = req.auth!;
    await codeEntry(req);
    const b = bodyOf(req);
    const flowId = flowIdOf(text(b, 'flowId', 64));
    const code = text(b, 'code', 20);
    const password = text(b, 'password', 512);
    const device = deviceIn(b);
    const flow = await attempt(req, flowId, 'add', device.id);
    if (flow.userId !== userId || !codes.matches(flow, code)) throw codeInvalid();
    checkNewPassword(password, flow.email);
    const passwordHash = await hashPassword(password);
    const at = new Date(now());
    let result;
    try {
      result = await db.transaction(async (tx) => {
        await stillSignedIn(tx, userId, sessionId);
        if (!(await codes.use(tx, flowId))) throw codeInvalid();
        await tx.insert(authIdentities).values({ userId, provider: PASSWORD_PROVIDER, subject: flow.email, email: flow.email });
        await tx.insert(passwordCredentials).values({ userId, passwordHash });
        return { recoveryCodes: await newRecoveryCodes(tx, userId), trustToken: await trustDevice(tx, userId, device.id, at) };
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw alreadyAdded();
      throw e;
    }
    await notice(mailIn(localeOf(req.headers['accept-language']), addedMail(flow.email)), userId);
    const known = await db.selectDistinct({ email: authIdentities.email }).from(authIdentities).where(and(eq(authIdentities.userId, userId), ne(authIdentities.provider, PASSWORD_PROVIDER)));
    for (const { email } of known) if (email && email.toLowerCase() !== flow.email) await notice(mailIn(localeOf(req.headers['accept-language']), addedElsewhereMail(email, flow.email)), userId);
    return result;
  });

  app.post('/v1/auth/password/change', { preHandler: auth }, async (req) => {
    const { userId, sessionId } = req.auth!;
    const b = bodyOf(req);
    const oldPassword = text(b, 'currentPassword', 512);
    const password = text(b, 'password', 512);
    const { email, passwordHash: checked } = await current(userId, oldPassword);
    checkNewPassword(password, email);
    const passwordHash = await hashPassword(password);
    const at = new Date(now());
    const done = await db.transaction(async (tx) => {
      await stillSignedIn(tx, userId, sessionId, checked);
      await setPasswordHash(tx, userId, passwordHash, at);
      const sessionIds = await cutSignIns(tx, userId, at, sessionId);
      const recoveryCodes = await newRecoveryCodes(tx, userId);
      const [mine] = await tx.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
      return { sessionIds, recoveryCodes, trustToken: mine?.deviceId ? await trustDevice(tx, userId, mine.deviceId, at) : null };
    });
    await announceSignInCut(db, ctx.redis, userId, done.sessionIds);
    await closeCutCalls(ctx, userId, { keep: sessionId });
    await notice(mailIn(localeOf(req.headers['accept-language']), passwordChangedMail(email)), userId);
    return { trustToken: done.trustToken, recoveryCodes: done.recoveryCodes };
  });

  app.post('/v1/auth/password/recovery-codes', { preHandler: auth }, async (req) => {
    const { userId, sessionId } = req.auth!;
    const { passwordHash } = await current(userId, text(bodyOf(req), 'password', 512));
    return {
      recoveryCodes: await db.transaction(async (tx) => {
        await stillSignedIn(tx, userId, sessionId, passwordHash);
        return newRecoveryCodes(tx, userId);
      }),
    };
  });
}
