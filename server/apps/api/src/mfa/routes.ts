// 2단계 인증(명세 21 §16.25): 로그인의 두 번째 단계, 계정의 설정, 로그인한 기기의 승인.
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { and, count, desc, eq, gt, isNull, lt, ne, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { devices, generateInviteCode, hashInviteCode, mfaBackupCodes, mfaChallenges, mfaSettings, passkeys, sessions, smsSends, verifiedPhones, type Db, type DbExecutor } from '@pickle/db';
import { openVerifiedNumber, phoneIpHash, phoneMatchHash, sendSms, SMS_SENDERS, userLocale, type SmsSender } from '@pickle/events';
import { localize, type LoginRequestInfo, type MfaMethod, type MfaStatusResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth, type AuthInfo } from '../auth.js';
import { ApiError } from '../http.js';
import { equalText } from '../password/codes.js';
import { lockLiveSession, lockUser } from '../password/cut.js';
import { AuthLimits, clientKey, DAY, MINUTE, tooMany } from '../password/limits.js';
import { bodyOf, deviceIn, invalidRequest, text, UUID_RE, type Body } from '../password/request.js';
import { issueSession, type SessionMethod } from '../routes/session.js';
import { overSmsLimit } from '../routes/verifiedPhone.js';
import { CHALLENGE_TTL_MS, factorsOf } from './gate.js';
import { matchTotp, newTotpSecret, seal, totpUri, unseal } from './totp.js';

const CODE_ATTEMPTS = 5;
const BACKUP_CODES = 10;
const SMS_TTL_MS = 5 * MINUTE;
const SMS_GAP_MS = MINUTE;
const SETUP_TTL_SECONDS = 600;

type Challenge = typeof mfaChallenges.$inferSelect;

const expired = () => new ApiError(410, 'mfa_expired', '로그인 시간이 지났어요. 처음부터 다시 해 주세요.');
const codeWrong = () => new ApiError(400, 'mfa_code_wrong', '코드가 맞지 않아요.');
const smsUnavailable = () => new ApiError(503, 'sms_unavailable', '지금은 문자를 보낼 수 없어요. 잠시 뒤에 다시 해 주세요.');

const smsText = (code: string) => `[Pickle] 로그인 인증 코드 ${code}. 5분 안에 넣어 주세요. 요청하지 않았다면 비밀번호를 바꿔 주세요.`;

export async function newBackupCodes(db: DbExecutor, userId: string): Promise<string[]> {
  const codes = Array.from({ length: BACKUP_CODES }, generateInviteCode);
  await db.delete(mfaBackupCodes).where(eq(mfaBackupCodes.userId, userId));
  await db.insert(mfaBackupCodes).values(codes.map((c) => ({ userId, codeHash: hashInviteCode(c) })));
  return codes;
}

/** 2단계의 코드를 맞춰 보고 문자를 보내는 부분. 앱의 로그인과 관리자 로그인(`admin/mfa.ts`)이 같은 셈을 나눠 쓴다. */
export function mfaParts(ctx: AppContext, sender?: SmsSender) {
  const { db, now, config } = ctx;
  const limits = new AuthLimits(ctx.redis, now);
  const secret = config.sessionJwtSecret;
  const sms = config.sms && config.phonebookKey ? { config: config.sms, secret: config.phonebookKey, send: sender ?? SMS_SENDERS[config.sms.provider] } : null;
  const smsHmac = (token: string, code: string) => createHmac('sha256', secret).update(`pickle:mfa-sms\n${token}\n${code}`).digest('base64url');

  /** 코드를 넣는 일은 IP·계정마다 센다. */
  const countTry = async (req: FastifyRequest, userId: string) => {
    await limits.check('mfa-ip', clientKey(req.ip), 60, 10 * MINUTE);
    await limits.check('mfa', userId, 10, 15 * MINUTE);
    await limits.check('mfa-day', userId, 50, DAY);
  };

  /** 앱의 진행과 관리자의 진행은 서로의 길에서 보이지 않는다. */
  const alive = (token: string, deviceId: string, admin: boolean) =>
    and(eq(mfaChallenges.id, token), eq(mfaChallenges.deviceId, deviceId), eq(mfaChallenges.admin, admin), gt(mfaChallenges.expiresAt, new Date(now())));

  const find = async (token: string, deviceId: string, admin: boolean): Promise<Challenge> => {
    const [row] = await db.select().from(mfaChallenges).where(alive(token, deviceId, admin)).limit(1);
    if (!row) throw expired();
    return row;
  };

  /** 코드 하나를 넣어 보기 전에 센다. */
  const attempt = async (req: FastifyRequest, token: string, deviceId: string, admin: boolean): Promise<Challenge> => {
    // 코드 하나의 시도는 다섯 번이다. 조건부 UPDATE 라 동시에 와도 넘지 않는다.
    const [flow] = await db
      .update(mfaChallenges)
      .set({ attempts: sql`${mfaChallenges.attempts} + 1` })
      .where(and(alive(token, deviceId, admin), lt(mfaChallenges.attempts, CODE_ATTEMPTS)))
      .returning();
    if (!flow) throw expired();
    await countTry(req, flow.userId);
    return flow;
  };

  /** 계정을 잠그고 진행을 한 번만 가져간다. 트랜잭션 안에서 부르고, 뒤에서 던지면 진행은 남는다. */
  const claim = async (tx: DbExecutor, flow: Challenge): Promise<Challenge> => {
    await lockUser(tx, flow.userId);
    const [used] = await tx.delete(mfaChallenges).where(and(eq(mfaChallenges.id, flow.id), gt(mfaChallenges.expiresAt, new Date(now())))).returning();
    if (!used) throw expired();
    return used;
  };

  /** 문자 코드·인증 앱 코드(`code`) 또는 복구 코드(`backup`)를 한 번만 쓴다. [claim] 뒤에 부른다. */
  const prove = async (tx: DbExecutor, flow: Challenge, code: string, backup: boolean): Promise<void> => {
    const at = new Date(now());
    if (backup) {
      const used = await tx
        .update(mfaBackupCodes)
        .set({ usedAt: at })
        .where(and(eq(mfaBackupCodes.userId, flow.userId), eq(mfaBackupCodes.codeHash, hashInviteCode(code)), isNull(mfaBackupCodes.usedAt)))
        .returning({ userId: mfaBackupCodes.userId });
      if (used.length !== 1) throw codeWrong();
      return;
    }
    if (flow.smsHmac && flow.smsSentAt && at.getTime() - flow.smsSentAt.getTime() < SMS_TTL_MS && equalText(flow.smsHmac, smsHmac(flow.id, code.replace(/\s/g, '')))) {
      if (sms) await tx.update(smsSends).set({ outcome: 'verified' }).where(and(eq(smsSends.userId, flow.userId), eq(smsSends.outcome, 'sent')));
      return;
    }
    const [settings] = await tx.select().from(mfaSettings).where(eq(mfaSettings.userId, flow.userId)).limit(1);
    const step = settings?.totpSecret ? matchTotp(unseal(secret, flow.userId, settings.totpSecret), code, now(), settings.totpLastStep) : null;
    if (step === null) throw codeWrong();
    await tx.update(mfaSettings).set({ totpLastStep: step }).where(eq(mfaSettings.userId, flow.userId));
  };

  const sendCode = async (flow: Challenge, ip: string): Promise<{ resendIn: number }> => {
    if (!sms || flow.method === 'phone' || !(await factorsOf(db, flow.userId)).sms) throw smsUnavailable();
    const at = new Date(now());
    const wait = flow.smsSentAt ? flow.smsSentAt.getTime() + SMS_GAP_MS - at.getTime() : 0;
    if (wait > 0) throw tooMany(Math.ceil(wait / 1000));
    const [phone] = await db.select().from(verifiedPhones).where(eq(verifiedPhones.userId, flow.userId)).limit(1);
    const number = openVerifiedNumber({ secret: sms.secret, userId: flow.userId, sealed: phone!.record });
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    const sendId = randomUUID();
    const numberHash = phoneMatchHash(sms.secret, number);
    const ipHash = phoneIpHash(sms.secret, ip);
    await db.transaction(async (tx) => {
      // 번호 인증과 같은 상한을 센다.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('pickle:sms'))`);
      const over = await overSmsLimit(tx, sms.config, { userId: flow.userId, numberHash, ipHash, now: at });
      if (over) throw tooMany(typeof over.retryAfterSeconds === 'number' ? over.retryAfterSeconds : 3600);
      await tx.insert(smsSends).values({ id: sendId, userId: flow.userId, numberHash, ipHash, outcome: 'sent', at });
      await tx.update(mfaChallenges).set({ smsHmac: smsHmac(flow.id, code), smsSentAt: at }).where(eq(mfaChallenges.id, flow.id));
    });
    const result = await sendSms(sms.send, number, localize(await userLocale(db, flow.userId), smsText(code)));
    if (!result.ok) {
      await db.update(smsSends).set({ outcome: result.error === 'unavailable' ? 'unconfirmed' : 'refused' }).where(eq(smsSends.id, sendId));
      console.warn(`[sms] 로그인 코드를 보내지 못했다: ${result.error}`);
      throw smsUnavailable();
    }
    return { resendIn: SMS_GAP_MS / 1000 };
  };

  return { smsOn: !!sms, find, attempt, claim, prove, sendCode };
}

export function registerMfaRoutes(app: FastifyInstance, ctx: AppContext, sender?: SmsSender): void {
  const { db, redis, now, config } = ctx;
  const limits = new AuthLimits(redis, now);
  const auth = requireAuth(ctx);
  const secret = config.sessionJwtSecret;
  const parts = mfaParts(ctx, sender);

  const requestOf = (body: Body) => {
    const token = text(body, 'token', 64);
    if (!UUID_RE.test(token)) throw expired();
    return { token, deviceId: deviceIn(body).id };
  };
  const alive = (token: string, deviceId: string) => and(eq(mfaChallenges.id, token), eq(mfaChallenges.deviceId, deviceId), eq(mfaChallenges.admin, false), gt(mfaChallenges.expiresAt, new Date(now())));

  /** 2단계를 통과한 로그인 하나를 한 번만 세션으로 바꾼다. `proof` 가 던지면 아무것도 쓰지 않는다. */
  const finish = (flow: Challenge, proof: (tx: DbExecutor) => Promise<void>) =>
    db.transaction(async (tx) => {
      const used = await parts.claim(tx, flow);
      await proof(tx);
      const device = { id: used.deviceId, model: used.model, appVersion: used.appVersion };
      return issueSession({ ...ctx, db: tx as unknown as Db }, used.userId, device, used.method as SessionMethod);
    });

  app.post('/v1/auth/mfa/verify', async (req) => {
    const b = bodyOf(req);
    const { token, deviceId } = requestOf(b);
    const backup = b.backupCode !== undefined;
    const code = text(b, backup ? 'backupCode' : 'code', 40);
    const flow = await parts.attempt(req, token, deviceId, false);
    return finish(flow, (tx) => parts.prove(tx, flow, code, backup));
  });

  app.post('/v1/auth/mfa/sms', async (req) => {
    const { token, deviceId } = requestOf(bodyOf(req));
    return parts.sendCode(await parts.find(token, deviceId, false), req.ip);
  });

  app.post('/v1/auth/mfa/approval', async (req, reply) => {
    const { token, deviceId } = requestOf(bodyOf(req));
    const flow = await parts.find(token, deviceId, false);
    await limits.check('mfa-approval', flow.userId, 10, 15 * MINUTE);
    const at = new Date(now());
    await db.transaction(async (tx) => {
      await lockUser(tx, flow.userId);
      // 계정마다 기다리는 요청은 하나다.
      await tx.delete(mfaChallenges).where(and(eq(mfaChallenges.userId, flow.userId), eq(mfaChallenges.approval, 'pending'), ne(mfaChallenges.id, flow.id)));
      await tx.update(mfaChallenges).set({ approval: 'pending', approvalAt: at, expiresAt: new Date(at.getTime() + CHALLENGE_TTL_MS) }).where(eq(mfaChallenges.id, flow.id));
    });
    // 알림이 실패해도 로그인한 기기의 설정 화면에서 볼 수 있다.
    await ctx.noticeQueue.add('login', { kind: 'login', userId: flow.userId }).catch((e: unknown) => console.error(JSON.stringify({ event: 'login_notice_enqueue_failed', error: (e as Error).name })));
    return reply.status(204).send();
  });

  app.post('/v1/auth/mfa/approval/result', async (req) => {
    const { token, deviceId } = requestOf(bodyOf(req));
    const flow = await parts.find(token, deviceId, false);
    if (flow.approval === 'approved') return finish(flow, async () => {});
    if (flow.approval === 'denied') {
      await db.delete(mfaChallenges).where(eq(mfaChallenges.id, flow.id));
      return { status: 'denied' };
    }
    if (flow.approval !== 'pending') throw expired();
    return { status: 'pending' };
  });

  app.post('/v1/auth/mfa/cancel', async (req, reply) => {
    const { token, deviceId } = requestOf(bodyOf(req));
    await db.delete(mfaChallenges).where(alive(token, deviceId));
    return reply.status(204).send();
  });

  app.get('/v1/mfa/requests', { preHandler: auth }, async (req): Promise<{ requests: LoginRequestInfo[] }> => {
    const rows = await db
      .select({ id: mfaChallenges.id, model: mfaChallenges.model, at: mfaChallenges.approvalAt })
      .from(mfaChallenges)
      .where(and(eq(mfaChallenges.userId, req.auth!.userId), eq(mfaChallenges.approval, 'pending'), gt(mfaChallenges.expiresAt, new Date(now()))))
      .orderBy(desc(mfaChallenges.approvalAt));
    return { requests: rows.map((r) => ({ id: r.id, device: r.model, requestedAt: r.at!.toISOString() })) };
  });

  app.post('/v1/mfa/requests/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { approve } = bodyOf(req);
    if (!UUID_RE.test(id) || typeof approve !== 'boolean') throw invalidRequest();
    const done = await db
      .update(mfaChallenges)
      .set({ approval: approve ? 'approved' : 'denied' })
      .where(and(eq(mfaChallenges.id, id), eq(mfaChallenges.userId, req.auth!.userId), eq(mfaChallenges.approval, 'pending'), gt(mfaChallenges.expiresAt, new Date(now()))))
      .returning({ id: mfaChallenges.id });
    if (done.length !== 1) throw new ApiError(404, 'not_found', '찾을 수 없어요.');
    return reply.status(204).send();
  });

  /** 2단계 설정을 바꾸려면 5분 안의 로그인이어야 한다. */
  const fresh = async (info: AuthInfo) => {
    if (!(await ctx.reauth.isFresh(info))) throw new ApiError(403, 'reauth_required', '다시 로그인해 주세요.');
  };
  const smsAvailable = async (userId: string) => {
    if (!parts.smsOn) return false;
    const [phone] = await db.select({ userId: verifiedPhones.userId }).from(verifiedPhones).where(eq(verifiedPhones.userId, userId)).limit(1);
    return !!phone;
  };
  const status = async (userId: string): Promise<MfaStatusResponse> => {
    const factors = await factorsOf(db, userId);
    const [left] = await db.select({ n: count() }).from(mfaBackupCodes).where(and(eq(mfaBackupCodes.userId, userId), isNull(mfaBackupCodes.usedAt)));
    const mine = config.passkey ? await db.select().from(passkeys).where(eq(passkeys.userId, userId)).orderBy(passkeys.createdAt) : null;
    return {
      totp: factors.totp,
      sms: factors.sms,
      smsAvailable: await smsAvailable(userId),
      defaultMethod: factors.defaultMethod,
      backupCodesLeft: left!.n,
      passkeys: mine?.map((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt.toISOString() })) ?? null,
    };
  };
  /** 첫 수단을 켠 때만 복구 코드를 만든다. */
  const enable = async ({ userId, sessionId }: AuthInfo, value: Partial<typeof mfaSettings.$inferInsert>): Promise<string[] | null> =>
    db.transaction(async (tx) => {
      await lockLiveSession(tx, userId, sessionId);
      const first = !(await factorsOf(tx, userId)).defaultMethod;
      await tx.insert(mfaSettings).values({ userId, ...value }).onConflictDoUpdate({ target: mfaSettings.userId, set: value });
      return first ? newBackupCodes(tx, userId) : null;
    });
  const disable = (userId: string, value: Partial<typeof mfaSettings.$inferInsert>) =>
    db.transaction(async (tx) => {
      await lockUser(tx, userId);
      await tx.update(mfaSettings).set({ ...value, defaultMethod: null }).where(eq(mfaSettings.userId, userId));
      if ((await factorsOf(tx, userId)).defaultMethod) return;
      await tx.delete(mfaBackupCodes).where(eq(mfaBackupCodes.userId, userId));
      await tx.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId));
    });

  app.get('/v1/mfa', { preHandler: auth }, async (req) => status(req.auth!.userId));

  const setupKey = (sessionId: string) => `pickle:totp-setup:${sessionId}`;

  app.post('/v1/mfa/totp', { preHandler: auth }, async (req) => {
    const { userId, sessionId } = req.auth!;
    await fresh(req.auth!);
    const key = newTotpSecret();
    await redis.set(setupKey(sessionId), seal(secret, userId, key), 'EX', SETUP_TTL_SECONDS);
    const [device] = await db.select({ model: devices.model }).from(sessions).innerJoin(devices, eq(devices.id, sessions.deviceId)).where(eq(sessions.id, sessionId)).limit(1);
    return { secret: key, uri: totpUri(key, device?.model ?? 'Pickle') };
  });

  app.post('/v1/mfa/totp/confirm', { preHandler: auth }, async (req) => {
    const { userId, sessionId } = req.auth!;
    const code = text(bodyOf(req), 'code', 20);
    await limits.check('mfa-setup', userId, 10, 15 * MINUTE);
    const sealed = await redis.get(setupKey(sessionId));
    if (!sealed) throw expired();
    const step = matchTotp(unseal(secret, userId, sealed), code, now(), 0);
    if (step === null) throw codeWrong();
    const backupCodes = await enable(req.auth!, { totpSecret: sealed, totpLastStep: step });
    await redis.del(setupKey(sessionId));
    return { backupCodes };
  });

  app.delete('/v1/mfa/totp', { preHandler: auth }, async (req, reply) => {
    await fresh(req.auth!);
    await disable(req.auth!.userId, { totpSecret: null, totpLastStep: 0 });
    return reply.status(204).send();
  });

  app.post('/v1/mfa/sms', { preHandler: auth }, async (req) => {
    const { userId } = req.auth!;
    await fresh(req.auth!);
    if (!(await smsAvailable(userId))) throw smsUnavailable();
    return { backupCodes: await enable(req.auth!, { smsEnabledAt: new Date(now()) }) };
  });

  app.delete('/v1/mfa/sms', { preHandler: auth }, async (req, reply) => {
    await fresh(req.auth!);
    await disable(req.auth!.userId, { smsEnabledAt: null });
    return reply.status(204).send();
  });

  app.put('/v1/mfa/default', { preHandler: auth }, async (req) => {
    const { userId } = req.auth!;
    const method = bodyOf(req).method as MfaMethod;
    const factors = await factorsOf(db, userId);
    if ((method !== 'totp' && method !== 'sms') || !factors[method]) throw invalidRequest();
    await db.update(mfaSettings).set({ defaultMethod: method }).where(eq(mfaSettings.userId, userId));
    return status(userId);
  });

  app.post('/v1/mfa/backup-codes', { preHandler: auth }, async (req) => {
    const { userId } = req.auth!;
    await fresh(req.auth!);
    if (!(await factorsOf(db, userId)).defaultMethod) throw invalidRequest();
    return {
      backupCodes: await db.transaction(async (tx) => {
        await lockLiveSession(tx, userId, req.auth!.sessionId);
        return newBackupCodes(tx, userId);
      }),
    };
  });
}
