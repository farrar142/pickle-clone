// 전화번호 가입·로그인(명세 21 §16.27). 번호가 있는지는 코드를 통과하기 전에는 보지 않아 답과 걸리는 시간이 같다.
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, count, eq, gte, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { authIdentities, consumeInvite, signupWaitlist, smsSends, users, verifiedPhones, type Db } from '@pickle/db';
import { addBuiltinNever, kstDayStart, phoneCodeHmac, phoneIpHash, phoneMatchHash, saveMyPhoneNumber, sealVerifiedNumber, sendSms, SMS_SENDERS, type SmsSender } from '@pickle/events';
import { localeOf, localize, mobileNumberOf, PHONE_CODE_LENGTH, DEFAULT_SMS_COUNTRIES } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { ApiError } from '../http.js';
import { signIn } from '../mfa/gate.js';
import { lockUser } from '../password/cut.js';
import { needsSecondStep } from './dormant.js';
import { deviceOf } from '../routes/session.js';
import { overSmsLimit, PHONE_PROVIDER } from '../routes/verifiedPhone.js';
import { verifyInviteToken } from '../tokens.js';

const CODE_TTL_S = 300;
const RESEND_S = 60;
const ATTEMPTS = 5;
const key = (codeId: string) => `phone-login:${codeId}`;

const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const invalidNumber = () => new ApiError(400, 'invalid_number', '휴대폰 번호를 확인해 주세요.');
const unsupported = () => new ApiError(400, 'country_unsupported', '지원하지 않는 나라예요.');
const expired = () => new ApiError(410, 'code_expired', '코드가 만료됐어요. 새 코드를 받아 주세요.');
const wrong = () => new ApiError(400, 'code_wrong', '코드가 맞지 않아요.');
const unavailable = () => new ApiError(503, 'sms_unavailable', '지금은 문자를 보낼 수 없어요. 잠시 뒤에 다시 해 주세요.');
const smsText = (code: string) => `[Pickle] 인증 코드 ${code}. 5분 안에 넣어 주세요. 요청하지 않았다면 무시하세요.`;

export function registerPhoneLoginRoutes(app: FastifyInstance, ctx: AppContext, sender?: SmsSender): void {
  const { db, config, redis, now } = ctx;
  const sms = config.sms!;
  const secret = config.phonebookKey!;
  const send = sender ?? SMS_SENDERS[sms.provider];

  const numberIn = (b: Record<string, unknown>) => {
    if (typeof b.number !== 'string' || typeof b.country !== 'string') throw invalid();
    if (!(sms.countries ?? DEFAULT_SMS_COUNTRIES).includes(b.country)) throw unsupported();
    const number = mobileNumberOf(b.number, b.country);
    if (!number) throw invalidNumber();
    return number;
  };

  app.post('/v1/auth/phone/codes', async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const number = numberIn(b);
    const at = new Date(now());
    const numberHash = phoneMatchHash(secret, number);
    const ipHash = phoneIpHash(secret, req.ip);
    const code = String(randomInt(10 ** PHONE_CODE_LENGTH)).padStart(PHONE_CODE_LENGTH, '0');
    const codeId = randomUUID();
    const sendId = randomUUID();
    const refused = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('pickle:sms'))`);
      // 로그인 전의 문자는 하루 상한의 절반까지다. 나머지는 로그인한 사람의 번호 인증·2단계 몫이다.
      const [anonymous] = await tx.select({ n: count() }).from(smsSends).where(and(isNull(smsSends.userId), gte(smsSends.at, kstDayStart(at))));
      const over = anonymous!.n >= Math.ceil(sms.dailyCap / 2) ? {} : await overSmsLimit(tx, sms, { numberHash, ipHash, now: at });
      if (!over) await tx.insert(smsSends).values({ id: sendId, numberHash, ipHash, outcome: 'sent', at });
      return over;
    });
    if (refused) throw new ApiError(429, 'rate_limited', '지금은 코드를 더 보낼 수 없어요. 나중에 다시 해 주세요.', refused);
    await redis.multi().hset(key(codeId), { n: numberHash, c: phoneCodeHmac({ secret, userId: codeId, numberHash, code }), tries: 0 }).expire(key(codeId), CODE_TTL_S).exec();

    const result = await sendSms(send, number, localize(localeOf(req.headers['accept-language']), smsText(code)));
    if (!result.ok) {
      await db.update(smsSends).set({ outcome: result.error === 'unavailable' ? 'unconfirmed' : 'refused' }).where(eq(smsSends.id, sendId));
      if (result.error === 'invalid_number') throw invalidNumber();
      console.warn(`[sms] 로그인 코드를 보내지 못했다: ${result.error}`);
      throw unavailable();
    }
    return { codeId, expiresIn: CODE_TTL_S, resendIn: RESEND_S };
  });

  /** 번호가 붙은 계정. */
  const ownerOf = async (numberHash: string) => {
    const [row] = await db
      .select({ userId: verifiedPhones.userId })
      .from(verifiedPhones)
      .innerJoin(users, eq(users.id, verifiedPhones.userId))
      .where(and(eq(verifiedPhones.numberHash, numberHash), isNull(users.deletedAt)));
    return row?.userId ?? null;
  };

  /** 초대로 새 계정. 초대가 없거나 이미 쓰였으면 던진다. */
  async function signUp(number: string, numberHash: string, inviteToken: unknown, locale: ReturnType<typeof localeOf>): Promise<string> {
    const inviteRequired = () => new ApiError(403, 'invite_required', '초대 코드가 필요해요.');
    const inviteId = typeof inviteToken === 'string' ? await verifyInviteToken(config.sessionJwtSecret, inviteToken, now()) : null;
    if (!inviteId) throw inviteRequired();
    return db.transaction(async (tx) => {
      const [user] = await tx.insert(users).values({ onboardingStep: 'terms', locale }).returning({ id: users.id });
      const userId = user!.id;
      await addBuiltinNever(tx, userId);
      await tx.insert(authIdentities).values({ userId, provider: PHONE_PROVIDER, subject: userId });
      // 가입할 때는 「번호로 나 찾기」를 묻지 않아 꺼 둔다. 설정에서 켠다.
      await tx.insert(verifiedPhones).values({ userId, numberHash, record: sealVerifiedNumber({ secret, userId, number }), discoverable: false, verifiedAt: new Date(now()) });
      const lineSecret = ctx.calls.phoneLine === 'sip' ? ctx.calls.phoneSip?.numberHashKey : undefined;
      if (lineSecret) await saveMyPhoneNumber(tx, { userId, secret: lineSecret, now: new Date(now()), number });
      if (!(await consumeInvite(tx, inviteId, userId, new Date(now())))) throw inviteRequired();
      return userId;
    });
  }

  /** 문자 코드를 확인하고 써 버린다. 번호의 해시를 돌려준다. */
  async function verifyCode(b: Record<string, unknown>, number: string): Promise<string> {
    if (typeof b.codeId !== 'string' || b.codeId.length > 64 || typeof b.code !== 'string') throw invalid();
    const numberHash = phoneMatchHash(secret, number);
    const flow = await redis.hgetall(key(b.codeId));
    if (!flow.c || flow.n !== numberHash) throw expired();
    if ((await redis.hincrby(key(b.codeId), 'tries', 1)) > ATTEMPTS) throw expired();
    const given = Buffer.from(phoneCodeHmac({ secret, userId: b.codeId, numberHash, code: b.code.replace(/\s/g, '') }));
    const expected = Buffer.from(flow.c);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw wrong();
    // 코드는 한 번만 쓴다.
    if ((await redis.del(key(b.codeId))) !== 1) throw expired();
    await db.update(smsSends).set({ outcome: 'verified' }).where(and(eq(smsSends.numberHash, numberHash), isNull(smsSends.userId), eq(smsSends.outcome, 'sent')));
    return numberHash;
  }

  const withdrawMac = (numberHash: string) => createHmac('sha256', config.sessionJwtSecret).update(`waitlist:${numberHash}`).digest('base64url');

  // 대기 신청. 이미 가입한 번호도 답이 같고, 그때는 아무것도 두지 않는다.
  app.post('/v1/waitlist', async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const number = numberIn(b);
    const numberHash = await verifyCode(b, number);
    if (await ownerOf(numberHash)) await db.delete(signupWaitlist).where(eq(signupWaitlist.numberHash, numberHash));
    else {
      await db
        .insert(signupWaitlist)
        .values({ numberHash, record: sealVerifiedNumber({ secret, userId: numberHash, number }), locale: localeOf(req.headers['accept-language']), createdAt: new Date(now()) })
        .onConflictDoNothing();
    }
    return { token: `${numberHash}.${withdrawMac(numberHash)}` };
  });

  app.delete('/v1/waitlist', async (req, reply) => {
    const token = (req.body as { token?: unknown } | null)?.token;
    const [numberHash, mac] = typeof token === 'string' && token.length < 200 ? token.split('.') : [];
    const expected = Buffer.from(withdrawMac(numberHash ?? ''));
    const given = Buffer.from(mac ?? '');
    if (!numberHash || given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalid();
    await db.delete(signupWaitlist).where(eq(signupWaitlist.numberHash, numberHash));
    return reply.status(204).send();
  });

  app.post('/v1/auth/phone/login', async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const number = numberIn(b);
    const device = deviceOf(b.device);
    if (!device) throw invalid();
    const numberHash = await verifyCode(b, number);
    let userId = await ownerOf(numberHash);
    if (!userId) {
      userId = await signUp(number, numberHash, b.inviteToken, localeOf(req.headers['accept-language']));
    }
    const found = userId;
    return db.transaction(async (tx) => {
      await lockUser(tx, found);
      // 잠그는 사이에 번호를 바꾸거나 지웠으면 이 번호로는 들어가지 않는다.
      const [still] = await tx.select({ userId: verifiedPhones.userId }).from(verifiedPhones).where(and(eq(verifiedPhones.userId, found), eq(verifiedPhones.numberHash, numberHash)));
      if (!still) throw expired();
      await tx.delete(signupWaitlist).where(eq(signupWaitlist.numberHash, numberHash));
      const required = await needsSecondStep(ctx, tx, found, device.id);
      return signIn({ ...ctx, db: tx as unknown as Db }, found, device, 'phone', b.mfa === true, required);
    });
  });
}
