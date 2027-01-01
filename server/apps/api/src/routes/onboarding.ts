import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { pickles, users } from '@pickle/db';
import { localDay } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { assertOldEnough, birthLocked, cleanBirthDate, cleanCountry, cleanName, countryOf, invalid, isAdult, zoneOf } from '../profile.js';

/** users.onboarding_step 의 순서. 가입 직후는 terms. */
export const ONBOARDING_STEPS = ['terms', 'profile', 'pickle_name', 'setting', 'autonomy', 'done'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/** 지금 약관 판. 약관 본문이 바뀌면 앱의 TERMS_VERSION 과 함께 올린다. */
export const TERMS_VERSION = '2026-12-21';

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= max ? t : null;
}

export function registerOnboardingRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, now, setupQueue } = ctx;
  const auth = requireAuth(ctx);

  const mismatch = async (reply: FastifyReply, userId: string) => {
    const [u] = await db.select({ step: users.onboardingStep }).from(users).where(eq(users.id, userId)).limit(1);
    return sendError(reply, new ApiError(409, 'onboarding_step_mismatch', '지금 단계가 아니에요.', { currentStep: u?.step ?? null }));
  };

  app.get('/v1/me', { preHandler: auth }, async (req) => {
    const userId = req.auth!.userId;
    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    const [p] = await db.select().from(pickles).where(eq(pickles.userId, userId)).limit(1);
    return {
      user: { id: u!.id, name: u!.name, birthDate: u!.birthDate, country: u!.country, birthLocked: birthLocked(u!.birthDate, u!.country, now(), u!.timezone) },
      pickle: p ? { name: p.name, autonomy: p.autonomy, speechStyle: p.speechStyle, readyAt: p.readyAt, look: p.look } : null,
      onboardingStep: u!.onboardingStep,
      settings: { notifyAll: u!.notifyAll, notifyTaskDone: u!.notifyTaskDone, notifyPeer: u!.notifyPeer, notifyProgress: u!.notifyProgress, notifyFriendRequest: u!.notifyFriendRequest, notifyFriendAccept: u!.notifyFriendAccept, notifyChat: u!.notifyChat, marketing: !!u!.marketingConsentAt, notifyQuiet: u!.quietOn, quietFrom: u!.quietFrom, quietTo: u!.quietTo },
      feedbackEmail: ctx.config.feedbackEmail ?? null,
      accountDeletion: !!ctx.config.accountDeletion,
      storeReview: !!ctx.config.storeReview,
    };
  });

  app.post('/v1/onboarding/terms', { preHandler: auth }, async (req, reply) => {
    const b = (req.body ?? {}) as { termsVersion?: unknown; marketing?: unknown };
    const termsVersion = cleanText(b.termsVersion, 50);
    if (!termsVersion || termsVersion !== TERMS_VERSION) return sendError(reply, invalid('약관 판이 맞지 않아요.'));
    const userId = req.auth!.userId;
    const [row] = await db
      .update(users)
      .set({ termsVersion, termsAgreedAt: new Date(now()), marketingConsentAt: b.marketing === true ? new Date(now()) : null, onboardingStep: 'profile' })
      .where(and(eq(users.id, userId), eq(users.onboardingStep, 'terms')))
      .returning({ step: users.onboardingStep });
    return row ? { onboardingStep: row.step } : mismatch(reply, userId);
  });

  app.post('/v1/onboarding/profile', { preHandler: auth }, async (req, reply) => {
    const b = (req.body ?? {}) as { name?: unknown; birthDate?: unknown; country?: unknown };
    const userId = req.auth!.userId;
    let values: { name: string; birthDate: string; country: string | null };
    try {
      const [u] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1);
      const zone = zoneOf(req, u!.timezone);
      // `country` 를 안 보내는 옛 앱은 시간대로 고른 나라를 저장한다.
      values = { name: cleanName(b.name, 40, '이름을 입력해 주세요.'), birthDate: cleanBirthDate(b.birthDate, now(), zone), country: b.country === undefined || b.country === null ? null : cleanCountry(b.country) };
      values.country = countryOf(values.country, zone);
      assertOldEnough(values.birthDate, values.country, now(), zone);
    } catch (e) {
      if (e instanceof ApiError) return sendError(reply, e);
      throw e;
    }
    const [row] = await db
      .update(users)
      .set({ ...values, birthdayVisible: isAdult(values.birthDate, values.country, localDay(now(), 'UTC')), onboardingStep: 'pickle_name' })
      .where(and(eq(users.id, userId), eq(users.onboardingStep, 'profile')))
      .returning({ step: users.onboardingStep });
    return row ? { onboardingStep: row.step } : mismatch(reply, userId);
  });

  app.post('/v1/onboarding/pickle-name', { preHandler: auth }, async (req, reply) => {
    let name: string;
    try {
      name = cleanName((req.body as { name?: unknown } | null)?.name, 40, '피클 이름을 입력해 주세요.');
    } catch (e) {
      if (e instanceof ApiError) return sendError(reply, e);
      throw e;
    }
    const userId = req.auth!.userId;
    // 단계 전이와 피클 생성을 한 트랜잭션으로. 조건부 UPDATE 가 이겨야만 만든다(동시·중복 호출은 한 쪽만).
    const won = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(users)
        .set({ onboardingStep: 'setting' })
        .where(and(eq(users.id, userId), eq(users.onboardingStep, 'pickle_name')))
        .returning({ id: users.id });
      if (!row) return false;
      await tx.insert(pickles).values({ userId, name }).onConflictDoNothing({ target: pickles.userId });
      return true;
    });
    if (!won) return mismatch(reply, userId);
    // 세팅 작업은 커밋 뒤에 큐에 넣는다. 큐 구현은 worker 쪽이다.
    try {
      await setupQueue.enqueue(userId);
    } catch (e) {
      req.log.error({ err: e, userId }, '세팅 작업 큐 삽입 실패');
    }
    return { onboardingStep: 'setting' };
  });
}
