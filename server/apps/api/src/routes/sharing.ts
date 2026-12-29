// 기본 공개 범위 `/v1/contacts/defaults`(명세 16 §8). 바꾸면 그 뒤에 생기는 연락처에만 적용한다.
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { users } from '@pickle/db';
import { CONTACT_LEVELS, type ContactLevel, type SharingDefaults } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

export const registerSharingRoutes = (app: FastifyInstance, ctx: AppContext): void => {
  const { db } = ctx;
  const auth = requireAuth(ctx);
  const read = async (userId: string): Promise<SharingDefaults> =>
    (await db.select({ invite: users.inviteLevel, phonebook: users.phonebookLevel }).from(users).where(eq(users.id, userId)))[0]!;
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
    const { invite, phonebook } = (req.body ?? {}) as { invite?: unknown; phonebook?: unknown };
    const level = (v: unknown): ContactLevel | undefined => {
      if (v === undefined) return undefined;
      if (!CONTACT_LEVELS.includes(v as ContactLevel)) throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
      return v as ContactLevel;
    };
    const set = { inviteLevel: level(invite), phonebookLevel: level(phonebook) };
    if (!set.inviteLevel && !set.phonebookLevel) throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
    await db.update(users).set(set).where(eq(users.id, userId));
    return read(userId);
  });
};
