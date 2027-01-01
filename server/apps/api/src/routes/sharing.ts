// 기본 공개 범위 `/v1/contacts/defaults`(명세 16 §8). 바꾸면 그 뒤에 생기는 연락처에만 적용한다.
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { users } from '@pickle/db';
import { CONTACT_LEVELS, localDay, type ContactLevel, type SharingDefaults } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { isAdult } from '../profile.js';

export const registerSharingRoutes = (app: FastifyInstance, ctx: AppContext): void => {
  const { db, now } = ctx;
  const auth = requireAuth(ctx);
  const read = async (userId: string): Promise<SharingDefaults> => {
    const [me] = await db
      .select({ invite: users.inviteLevel, phonebook: users.phonebookLevel, birthDate: users.birthDate, country: users.country, suggestMe: users.suggestMe, birthdayVisible: users.birthdayVisible })
      .from(users)
      .where(eq(users.id, userId));
    const adult = isAdult(me!.birthDate, me!.country, localDay(now(), 'UTC'));
    return {
      invite: me!.invite,
      phonebook: me!.phonebook,
      ...(adult === null
        ? { needsBirthDate: true as const }
        : { birthdayVisible: me!.birthdayVisible ?? adult, ...(adult ? { suggestMe: me!.suggestMe ?? true } : {}) }),
    };
  };
  const route = (method: 'GET' | 'PATCH', handler: (req: FastifyRequest, userId: string) => Promise<unknown>) =>
    app.route({
      method,
      url: '/v1/contacts/defaults',
      preHandler: auth,
      handler: async (req: FastifyRequest, reply: FastifyReply) => {
        try {
          return await handler(req, req.auth!.userId);
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          throw e;
        }
      },
    });

  route('GET', async (_req, userId) => read(userId));
  route('PATCH', async (req, userId) => {
    const { invite, phonebook, suggestMe, birthdayVisible } = (req.body ?? {}) as Record<string, unknown>;
    const bad = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
    const level = (v: unknown): ContactLevel | undefined => {
      if (v === undefined) return undefined;
      if (!CONTACT_LEVELS.includes(v as ContactLevel)) throw bad();
      return v as ContactLevel;
    };
    const flag = (v: unknown): boolean | undefined => {
      if (v !== undefined && typeof v !== 'boolean') throw bad();
      return v;
    };
    const set = { inviteLevel: level(invite), phonebookLevel: level(phonebook), suggestMe: flag(suggestMe), birthdayVisible: flag(birthdayVisible) };
    if (Object.values(set).every((v) => v === undefined)) throw bad();
    // 화면에 없는 설정은 저장하지 않는다. 생년월일이 들어온 뒤의 처음 값은 그때 나이로 정한다.
    const shown = await read(userId);
    if ((set.suggestMe !== undefined && shown.suggestMe === undefined) || (set.birthdayVisible !== undefined && shown.birthdayVisible === undefined)) throw bad();
    await db.update(users).set(set).where(eq(users.id, userId));
    return read(userId);
  });
};
