// 번호 인증(명세 17 §3·§8). 코드는 문자 발송 말고는 어디에도 싣지 않는다. 번호는 응답의 내 번호 말고는 내보내지 않고 로그에 쓰지 않는다.
import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, count, eq, gte, inArray, max, ne, sum, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authIdentities, devices, phoneCodes, SELF_PROVIDER, sessions, signupWaitlist, smsSends, users, verifiedPhones, type DbExecutor } from '@pickle/db';
import {
  kstDayStart, openVerifiedNumber, phoneCodeHmac, phoneIpHash, phoneMatchHash, removeVerifiedPhone, saveMyPhoneNumber, sealVerifiedNumber, sendSms, SMS_SENDERS,
  userLocale, type SmsConfig, type SmsSender,
} from '@pickle/events';
import { localize, mobileNumberOf, DEFAULT_SMS_COUNTRIES, PHONE_CODE_LENGTH, type PhoneCodeResponse, type PhoneIdentityErrorCode, type VerifiedPhoneResponse } from '@pickle/protocol';
import { PASSWORD_PROVIDER } from '../password/routes.js';
import { requireAuth, type AuthInfo } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import type { AppContext } from '../app.js';

export const smsText = (code: string) => `[Pickle] 인증 코드 ${code}. 5분 안에 넣어 주세요. 요청하지 않았다면 무시하세요.`;

const URL = '/v1/me/verified-phone';
const CODE_TTL = 300;
const RESEND = 60;
const DAY_MS = 24 * 3600_000;
const NEW_DEVICE_MS = 7 * DAY_MS;
/** `auth_identities` 의 전화번호 가입 표시. subject 는 사용자 id 라 번호를 바꿔도 그대로다. */
export const PHONE_PROVIDER = 'phone';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 코드 하나, 계정 하루의 틀릴 수 있는 횟수. */
const WRONG_PER_CODE = 5;
const WRONG_PER_DAY = 20;
/** 상한에 드는 것. `refused`(업체가 거절)와 `reset`(서버 명령)은 서버 전체 상한에만 든다. */
const COUNTED: Array<'sent' | 'unconfirmed' | 'verified'> = ['sent', 'unconfirmed', 'verified'];

const ERRORS: Record<Exclude<PhoneIdentityErrorCode, 'verification_required'>, [number, string]> = {
  invalid_number: [400, '010으로 시작하는 번호를 적어 주세요.'],
  country_unsupported: [400, '지원하지 않는 나라예요.'],
  number_device_new: [403, '이 기기에서 로그인한 지 7일이 지나면 번호를 바꿀 수 있어요.'],
  number_other_login: [403, '가입한 로그인으로 들어온 기기에서만 번호를 바꿀 수 있어요.'],
  number_is_login: [409, '전화번호로 가입한 계정은 번호를 지울 수 없어요. 다른 번호로 바꿔 주세요.'],
  reauth_required: [403, '다시 로그인해 주세요.'],
  rate_limited: [429, '지금은 코드를 더 보낼 수 없어요. 나중에 다시 해 주세요.'],
  code_wrong: [400, '코드가 맞지 않아요.'],
  code_expired: [410, '코드가 만료됐어요. 새 코드를 받아 주세요.'],
  number_in_use: [409, '다른 계정에 등록된 번호예요. 옛 계정에서 번호를 지우거나 서버 관리자에게 풀어 달라고 하세요.'],
  sms_unavailable: [503, '지금은 문자를 보낼 수 없어요. 잠시 뒤에 다시 해 주세요.'],
};
const fail = (code: keyof typeof ERRORS, extra: Record<string, unknown> = {}) => new ApiError(ERRORS[code][0], code, ERRORS[code][1], extra);


async function sends(db: DbExecutor, ...where: SQL[]): Promise<number> {
  const [row] = await db.select({ n: count() }).from(smsSends).where(and(...where));
  return row!.n;
}

/** 보내도 되면 null. 아니면 429 에 실을 값(다시 보내기를 기다리는 때만 남은 초). */
export async function overSmsLimit(db: DbExecutor, sms: SmsConfig, o: { userId?: string; numberHash: string; ipHash: string; now: Date }): Promise<Record<string, unknown> | null> {
  const today = gte(smsSends.at, kstDayStart(o.now));
  const month = gte(smsSends.at, new Date(o.now.getTime() - 30 * DAY_MS));
  const counted = inArray(smsSends.outcome, COUNTED);
  const mine = o.userId ? eq(smsSends.userId, o.userId) : null;
  const number = eq(smsSends.numberHash, o.numberHash);

  // 확인하지 않은 요청이 그 번호에 쌓일수록 오래 기다린다.
  const [pending] = await db
    .select({ n: count(), last: max(smsSends.at) })
    .from(smsSends)
    .where(and(number, inArray(smsSends.outcome, ['sent', 'unconfirmed']), gte(smsSends.at, new Date(o.now.getTime() - DAY_MS))));
  if (pending!.last) {
    const wait = pending!.n >= 5 ? 3600 : pending!.n >= 3 ? 600 : RESEND;
    const left = Math.ceil((pending!.last.getTime() + wait * 1000 - o.now.getTime()) / 1000);
    if (left > 0) return { retryAfterSeconds: left };
  }
  const limits: Array<[SQL[], number]> = [
    ...(mine ? ([[[mine, number, counted, today], 5], [[mine, counted, today], 5]] as Array<[SQL[], number]>) : []),
    [[number, counted, today], 10],
    [[number, counted, month], 20],
    [[eq(smsSends.ipHash, o.ipHash), counted, today], 20],
  ];
  for (const [where, limit] of limits) if ((await sends(db, ...where)) >= limit) return {};
  if ((await sends(db, today)) >= sms.dailyCap || (await sends(db, month)) >= sms.monthlyCap) {
    console.warn('[sms] 서버 상한에 닿았다');
    return {};
  }
  return null;
}

export function registerVerifiedPhoneRoutes(app: FastifyInstance, ctx: AppContext, sender?: SmsSender): void {
  const sms = ctx.config.sms;
  const secret = ctx.config.phonebookKey;
  if (!sms || !secret) return;
  const smsSender = sender ?? SMS_SENDERS[sms.provider];
  const delivery = sms.provider === 'stub' ? 'log' : 'sms';
  const preHandler = requireAuth(ctx);
  const countries = sms.countries ?? DEFAULT_SMS_COUNTRIES;
  const run = <T>(handler: (req: FastifyRequest, reply: FastifyReply) => Promise<T>) => async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      return await handler(req, reply);
    } catch (e) {
      if (e instanceof ApiError) return sendError(reply, e);
      throw e;
    }
  };

  const saved = async (userId: string): Promise<VerifiedPhoneResponse> => {
    const [row] = await ctx.db.select().from(verifiedPhones).where(eq(verifiedPhones.userId, userId));
    return row ? { number: openVerifiedNumber({ secret, userId, sealed: row.record }), discoverable: row.discoverable, delivery, countries } : { number: null, discoverable: true, delivery, countries };
  };
  /** 번호가 있는 계정은 5분 안의 로그인이어야 한다. */
  const freshIfRegistered = async (auth: AuthInfo): Promise<boolean> => {
    const [row] = await ctx.db.select({ userId: verifiedPhones.userId }).from(verifiedPhones).where(eq(verifiedPhones.userId, auth.userId));
    if (row && !(await ctx.reauth.isFresh(auth))) throw fail('reauth_required');
    if (row) await allowedChange(auth);
    return !!row;
  };

  /**
   * 번호를 바꾸거나 지울 수 있는 기기(명세 21 §16.27): 외부 로그인·이메일로 가입한 계정은 그 로그인으로 들어온 세션,
   * 번호로만 가입한 계정은 이 기기에서 처음 로그인한 지 7일이 지난 뒤다.
   */
  const allowedChange = async (auth: AuthInfo): Promise<void> => {
    const providers = (await ctx.db.select({ provider: authIdentities.provider }).from(authIdentities).where(eq(authIdentities.userId, auth.userId))).map((r) => r.provider);
    const [session] = await ctx.db.select({ method: sessions.method, deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, auth.sessionId));
    // 번호로 가입한 계정은 나중에 이메일을 더해도 번호 가입이다.
    if (providers.includes(PHONE_PROVIDER)) {
      const [device] = session?.deviceId ? await ctx.db.select({ since: devices.signedInAt }).from(devices).where(eq(devices.id, session.deviceId)) : [];
      if (!device || (device.since && ctx.now() - device.since.getTime() < NEW_DEVICE_MS)) throw fail('number_device_new');
      return;
    }
    const external = providers.filter((p) => p !== PASSWORD_PROVIDER && p !== SELF_PROVIDER);
    if (external.length === 0 && !providers.includes(PASSWORD_PROVIDER)) return;
    const signedUpWith = external.length > 0 ? 'oidc' : 'password';
    // 방식을 적기 전의 세션은 어느 로그인인지 몰라 막지 않는다.
    if (session?.method && session.method !== signedUpWith) {
      const login = external.length > 0 ? ctx.config.oidc.find((p) => external.includes(p.subjectKey))?.buttons[0]?.id : 'password';
      throw fail('number_other_login', { login: login ?? 'oidc' });
    }
  };

  app.get(URL, { preHandler }, run(async (req) => saved(req.auth!.userId)));

  app.post(`${URL}/codes`, { preHandler }, run(async (req): Promise<PhoneCodeResponse> => {
    const userId = req.auth!.userId;
    const body = (req.body ?? {}) as { number?: unknown; discoverable?: unknown };
    const country = typeof (body as { country?: unknown }).country === 'string' ? (body as { country: string }).country : '82';
    if (!countries.includes(country)) throw fail('country_unsupported');
    const number = typeof body.number === 'string' ? mobileNumberOf(body.number, country) : null;
    if (!number || typeof body.discoverable !== 'boolean') throw fail('invalid_number');
    await freshIfRegistered(req.auth!);

    const now = new Date(ctx.now());
    const numberHash = phoneMatchHash(secret, number);
    const ipHash = phoneIpHash(secret, req.ip);
    const code = String(randomInt(10 ** PHONE_CODE_LENGTH)).padStart(PHONE_CODE_LENGTH, '0');
    const codeId = randomUUID();
    const sendId = randomUUID();
    const discoverable = body.discoverable;
    // 등록한 사람이 있는 번호인지는 여기서 보지 않는다. 답과 걸리는 시간이 같아야 한다.
    const refused = await ctx.db.transaction(async (tx) => {
      // api 가 여럿이어도 세기와 적기가 겹치지 않는다.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('pickle:sms'))`);
      const over = await overSmsLimit(tx, sms, { userId, numberHash, ipHash, now });
      if (over) return over;
      await tx.update(phoneCodes).set({ expiresAt: now }).where(and(eq(phoneCodes.userId, userId), eq(phoneCodes.numberHash, numberHash), gte(phoneCodes.expiresAt, now)));
      await tx.insert(phoneCodes).values({
        id: codeId, userId, numberHash, discoverable, createdAt: now, expiresAt: new Date(now.getTime() + CODE_TTL * 1000),
        record: sealVerifiedNumber({ secret, userId, number }), codeHmac: phoneCodeHmac({ secret, userId, numberHash, code }),
      });
      await tx.insert(smsSends).values({ id: sendId, userId, numberHash, ipHash, outcome: 'sent', at: now });
      return null;
    });
    if (refused) throw fail('rate_limited', refused);

    const result = await sendSms(smsSender, number, localize(await userLocale(ctx.db, userId), smsText(code)));
    if (!result.ok) {
      const notSent = result.error === 'no_balance' || result.error === 'rejected';
      await ctx.db.update(smsSends).set({ outcome: notSent ? 'refused' : 'unconfirmed' }).where(eq(smsSends.id, sendId));
      if (result.error === 'invalid_number') throw fail('invalid_number');
      // `check-sms.sh` 가 이 낱말로 최근 로그를 본다.
      const why = { no_balance: '잔액 부족', rejected: `업체 거절(rejected) ${result.code ?? ''}`.trim(), unavailable: '업체 장애' }[result.error];
      console.warn(`[sms] 보내지 못했다: ${why}`);
      throw fail('sms_unavailable');
    }
    return { codeId, expiresIn: CODE_TTL, resendIn: RESEND };
  }));

  app.post(`${URL}/verify`, { preHandler }, run(async (req) => {
    const userId = req.auth!.userId;
    const { codeId, code } = (req.body ?? {}) as { codeId?: unknown; code?: unknown };
    if (typeof codeId !== 'string' || !UUID_RE.test(codeId)) throw fail('code_expired');
    if (typeof code !== 'string') throw fail('code_wrong');
    const now = new Date(ctx.now());
    // 코드를 받은 뒤에 로그인이 바뀌었을 수 있다.
    if ((await ctx.db.select({ userId: verifiedPhones.userId }).from(verifiedPhones).where(eq(verifiedPhones.userId, userId))).length > 0) await allowedChange(req.auth!);
    // 틀린 횟수와 「다 쓴 코드」가 남아야 해서 오류는 트랜잭션 밖에서 던진다.
    const error = await ctx.db.transaction(async (tx): Promise<keyof typeof ERRORS | null> => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`pickle:phone-verify:${userId}`}))`);
      const [row] = await tx.select().from(phoneCodes).where(and(eq(phoneCodes.id, codeId), eq(phoneCodes.userId, userId)));
      if (!row || row.usedAt || row.expiresAt <= now || row.attempts >= WRONG_PER_CODE) return 'code_expired';
      const [wrong] = await tx.select({ n: sum(phoneCodes.attempts) }).from(phoneCodes).where(and(eq(phoneCodes.userId, userId), gte(phoneCodes.createdAt, kstDayStart(now))));
      if (Number(wrong!.n ?? 0) >= WRONG_PER_DAY) return 'rate_limited';
      const expected = Buffer.from(row.codeHmac);
      const given = Buffer.from(phoneCodeHmac({ secret, userId, numberHash: row.numberHash, code }));
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
        await tx.update(phoneCodes).set({ attempts: row.attempts + 1 }).where(eq(phoneCodes.id, row.id));
        return 'code_wrong';
      }
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`pickle:phone-number:${row.numberHash}`}))`);
      await tx.update(phoneCodes).set({ usedAt: now }).where(eq(phoneCodes.id, row.id));
      // 번호가 확인됐으면 대기 신청은 더 두지 않는다.
      await tx.delete(signupWaitlist).where(eq(signupWaitlist.numberHash, row.numberHash));
      const [owner] = await tx
        .select({ userId: verifiedPhones.userId, deletingAt: users.deletingAt, deletedAt: users.deletedAt })
        .from(verifiedPhones)
        .innerJoin(users, eq(users.id, verifiedPhones.userId))
        .where(eq(verifiedPhones.numberHash, row.numberHash));
      if (owner && owner.userId !== userId) {
        if (!owner.deletingAt && !owner.deletedAt) return 'number_in_use';
        await removeVerifiedPhone(tx, owner.userId, now);
      }
      // 번호를 바꿔도 「번호로 나를 찾게 하기」는 그대로다.
      const value = { numberHash: row.numberHash, record: row.record, verifiedAt: now };
      await tx.insert(verifiedPhones).values({ userId, discoverable: row.discoverable, ...value }).onConflictDoUpdate({ target: verifiedPhones.userId, set: value });
      await tx.update(smsSends).set({ outcome: 'verified' }).where(and(eq(smsSends.userId, userId), eq(smsSends.numberHash, row.numberHash), inArray(smsSends.outcome, ['sent', 'unconfirmed'])));
      await tx.update(phoneCodes).set({ expiresAt: now }).where(and(eq(phoneCodes.userId, userId), gte(phoneCodes.expiresAt, now)));
      // 실제 전화를 쓰는 서버는 「내 전화번호」도 같은 번호다.
      const lineSecret = ctx.calls.phoneLine === 'sip' ? ctx.calls.phoneSip?.numberHashKey : undefined;
      if (lineSecret) await saveMyPhoneNumber(tx, { userId, secret: lineSecret, now, number: openVerifiedNumber({ secret, userId, sealed: row.record }) });
      return null;
    });
    if (error) throw fail(error);
    // 내 주소록 전체와, 내 번호를 가진 주소록을 맞춘다.
    await ctx.phonebookQueue.add('match', { owner: userId });
    await ctx.phonebookQueue.add('match', { peer: userId });
    return saved(userId);
  }));

  app.patch(URL, { preHandler }, run(async (req) => {
    const userId = req.auth!.userId;
    const discoverable = (req.body as { discoverable?: unknown } | null)?.discoverable;
    if (typeof discoverable !== 'boolean') throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
    const done = await ctx.db.update(verifiedPhones).set({ discoverable }).where(eq(verifiedPhones.userId, userId)).returning({ userId: verifiedPhones.userId });
    if (!done.length) throw new ApiError(404, 'not_found', '찾을 수 없어요.');
    if (discoverable) await ctx.phonebookQueue.add('match', { peer: userId });
    return saved(userId);
  }));

  app.delete(URL, { preHandler }, run(async (req, reply) => {
    const [signup] = await ctx.db.select({ provider: authIdentities.provider }).from(authIdentities).where(and(eq(authIdentities.userId, req.auth!.userId), ne(authIdentities.provider, PHONE_PROVIDER))).limit(1);
    const [byPhone] = await ctx.db.select({ provider: authIdentities.provider }).from(authIdentities).where(and(eq(authIdentities.userId, req.auth!.userId), eq(authIdentities.provider, PHONE_PROVIDER))).limit(1);
    if (byPhone && !signup) throw fail('number_is_login');
    if (await freshIfRegistered(req.auth!)) await ctx.db.transaction((tx) => removeVerifiedPhone(tx, req.auth!.userId, new Date(ctx.now())));
    return reply.status(204).send();
  }));
}
