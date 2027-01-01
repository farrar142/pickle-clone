// 계정의 값 바꾸기 `PATCH /v1/me`(명세 16 §6).
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { accountProfiles, pickles, users } from '@pickle/db';
import { bumpShareVersion } from '@pickle/events';
import { localDay } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { assertOldEnough, birthLocked, cleanBirthDate, cleanCountry, cleanName, countryOf, invalid, isAdult, isOffensive, zoneOf } from '../profile.js';
import { RateLimiter } from '../rateLimit.js';

/** 피클 ID 를 바꾸는 시도. 남의 ID 가 있는지 더듬지 못하게 한다. */
const ID_MAX = 20;
const ID_WINDOW_MS = 60 * 60 * 1000;
const ID_SHAPE = /^[a-z0-9_]{3,20}$/;

const taken = () => new ApiError(409, 'id_taken', '이미 쓰는 ID 예요.');

export function registerAccountRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, now } = ctx;
  const limiter = new RateLimiter(ID_MAX, ID_WINDOW_MS, now);

  // 정지한 계정도 읽는다(`auth.ts` 의 예외).
  app.get('/v1/account/suspension', { preHandler: requireAuth(ctx) }, async (req) => {
    const [u] = await ctx.db.select({ at: users.suspendedAt, reason: users.suspensionReason }).from(users).where(eq(users.id, req.auth!.userId));
    return { suspended: !!u?.at, reason: u?.at ? u.reason : null, accountDeletion: !!ctx.config.accountDeletion };
  });

  app.patch('/v1/me', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const userId = req.auth!.userId;
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const name = body.name === undefined ? undefined : cleanName(body.name, 40, '이름을 입력해 주세요.');
      const pickleName = body.pickleName === undefined ? undefined : cleanName(body.pickleName, 40, '피클 이름을 입력해 주세요.');
      const country = body.country === undefined ? undefined : cleanCountry(body.country);
      let pickleId: string | undefined;
      if (body.pickleId !== undefined) {
        if (typeof body.pickleId !== 'string' || !ID_SHAPE.test(body.pickleId)) throw invalid('ID 는 영문 소문자, 숫자, _ 3~20자예요.');
        if (isOffensive(body.pickleId)) throw new ApiError(400, 'offensive', '쓸 수 없는 표현이에요.');
        pickleId = body.pickleId;
      }
      if ([name, pickleName, pickleId, country, body.birthDate].every((v) => v === undefined)) throw invalid('바꿀 값이 없어요.');

      return await db.transaction(async (tx) => {
        const [u] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
        if (u!.onboardingStep === 'terms' || u!.onboardingStep === 'profile' || u!.onboardingStep === 'pickle_name') throw new ApiError(409, 'onboarding_required', '가입을 먼저 마쳐 주세요.');
        const [p] = await tx.select().from(pickles).where(eq(pickles.userId, userId));
        const zone = zoneOf(req, u!.timezone);

        const birthDate = body.birthDate === undefined ? u!.birthDate : cleanBirthDate(body.birthDate, now(), zone);
        let nextCountry = country ?? u!.country;
        if (birthDate !== u!.birthDate || nextCountry !== u!.country) {
          if (birthLocked(u!.birthDate, u!.country, now(), u!.timezone)) throw new ApiError(403, 'birth_locked', '생년월일과 사용 국가를 바꿀 수 없어요. 잘못 넣었으면 의견 보내기로 알려 주세요.');
          if (birthDate) assertOldEnough(birthDate, countryOf(nextCountry, zone), now(), zone);
        }
        // 생년월일을 저장할 때 사용 국가도 함께 저장한다.
        if (birthDate !== u!.birthDate) nextCountry = countryOf(nextCountry, zone);

        if (pickleId !== undefined && pickleId !== p!.contactId) {
          if (limiter.hit(userId) !== null) throw new ApiError(429, 'rate_limited', '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.');
          // 저장된 ID 는 서버가 뽑은 대문자이거나 사용자가 지은 소문자다.
          const [other] = await tx.select({ id: pickles.id }).from(pickles).where(and(inArray(pickles.contactId, [pickleId, pickleId.toUpperCase()]), ne(pickles.userId, userId)));
          if (other) throw taken();
        }

        const renamed = name !== undefined && name !== u!.name;
        const nextName = name ?? u!.name;
        // 친구에게 생일을 보일지의 처음 값은 생년월일을 넣을 때의 나이로 정하고, 나이가 들어도 저절로 바뀌지 않는다.
        const birthdayVisible = u!.birthdayVisible ?? isAdult(birthDate, nextCountry, localDay(now(), 'UTC'));
        await tx.update(users).set({ name: nextName, birthDate, country: nextCountry, birthdayVisible }).where(eq(users.id, userId));
        const nextPickle = { name: pickleName ?? p!.name, contactId: pickleId ?? p!.contactId };
        if (pickleName !== undefined || pickleId !== undefined) await tx.update(pickles).set(nextPickle).where(eq(pickles.id, p!.id));
        // 앞 이름으로 만들던 말이 나가지 않게 한다.
        if (renamed || (pickleName !== undefined && pickleName !== p!.name)) await bumpShareVersion(tx, userId);
        // 프로필 화면이 앞 이름으로 덮지 않게 한다(저장 충돌).
        if (renamed) await tx.update(accountProfiles).set({ version: sql`${accountProfiles.version} + 1` }).where(eq(accountProfiles.userId, userId));
        return {
          name: nextName,
          birthDate,
          country: nextCountry,
          birthLocked: birthLocked(birthDate, nextCountry, now(), u!.timezone),
          pickleName: nextPickle.name,
          pickleId: nextPickle.contactId,
        };
      });
    } catch (e) {
      if (e instanceof ApiError) return sendError(reply, e);
      // 같은 ID 를 동시에 저장한 쪽.
      const cause = (e as { cause?: { code?: string } }).cause;
      if ((e as { code?: string }).code === '23505' || cause?.code === '23505') return sendError(reply, taken());
      throw e;
    }
  });
}
