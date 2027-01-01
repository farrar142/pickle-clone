import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { users, verifiedPhones } from '@pickle/db';
import { deleteMyPhoneNumber, readMyPhoneNumber, saveMyPhoneNumber } from '@pickle/events';
import { formatPhoneNumber, ownMobileNumber } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

export function registerSettingsRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const auth = requireAuth(ctx);

  /** 「내 전화번호」. 실제 전화를 켠 서버에만 있다(명세 14 §14). */
  for (const method of ['GET', 'PUT', 'DELETE'] as const) {
    app.route({
      method,
      url: '/v1/me/phone',
      preHandler: auth,
      handler: async (req, reply) => {
        const secret = ctx.calls.phoneLine === 'sip' ? ctx.calls.phoneSip?.numberHashKey : undefined;
        if (!secret) return sendError(reply, new ApiError(404, 'not_found', '찾을 수 없어요.'));
        const userId = req.auth!.userId;
        // 번호 인증을 켠 서버(명세 17)는 인증으로만 번호를 바꾼다.
        if (ctx.config.sms && method !== 'GET') {
          if (method === 'PUT') return sendError(reply, new ApiError(409, 'verification_required', '앱을 업데이트해 번호를 인증해 주세요.'));
          const [verified] = await db.select({ userId: verifiedPhones.userId }).from(verifiedPhones).where(eq(verifiedPhones.userId, userId));
          if (verified) return sendError(reply, new ApiError(409, 'verification_required', '앱을 업데이트해 바꿔 주세요.'));
        }
        if (method === 'DELETE') {
          await deleteMyPhoneNumber(db, userId);
          return reply.status(204).send();
        }
        if (method === 'GET') {
          const number = await readMyPhoneNumber(db, { userId, secret });
          return { number: number && formatPhoneNumber(number) };
        }
        const raw = (req.body as { number?: unknown } | null)?.number;
        const number = typeof raw === 'string' ? ownMobileNumber(raw) : null;
        if (!number) return sendError(reply, new ApiError(400, 'invalid_number', '010으로 시작하는 번호를 적어 주세요.'));
        await saveMyPhoneNumber(db, { userId, number, secret, now: new Date(ctx.now()) });
        return { number: formatPhoneNumber(number) };
      },
    });
  }

  app.put('/v1/settings/notifications', { preHandler: auth }, async (req, reply) => {
    const { all, taskDone, peer, progress, friendRequest, friendAccept, chat } = (req.body ?? {}) as { [k in 'all' | 'taskDone' | 'peer' | 'progress' | 'friendRequest' | 'friendAccept' | 'chat']?: unknown };
    const valid = (v: unknown): v is boolean | undefined => v === undefined || typeof v === 'boolean';
    const values = [all, taskDone, peer, progress, friendRequest, friendAccept, chat];
    if (!values.every(valid) || values.every((v) => v === undefined)) {
      return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    }
    const [u] = await db
      .update(users)
      .set({ notifyAll: all as boolean | undefined, notifyTaskDone: taskDone as boolean | undefined, notifyPeer: peer as boolean | undefined, notifyProgress: progress as boolean | undefined, notifyFriendRequest: friendRequest as boolean | undefined, notifyFriendAccept: friendAccept as boolean | undefined, notifyChat: chat as boolean | undefined })
      .where(eq(users.id, req.auth!.userId))
      .returning({ all: users.notifyAll, taskDone: users.notifyTaskDone, peer: users.notifyPeer, progress: users.notifyProgress, friendRequest: users.notifyFriendRequest, friendAccept: users.notifyFriendAccept, chat: users.notifyChat });
    return u;
  });
}
