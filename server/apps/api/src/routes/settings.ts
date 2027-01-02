import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { improvementSamples, users, verifiedPhones } from '@pickle/db';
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

  /** 「데이터와 개인 정보」 화면(명세 21 §16.23): 개선 참여 스위치와 운영자가 설정한 요청 메일·정책 주소. */
  app.get('/v1/privacy', { preHandler: auth }, async (req) => {
    const [u] = await db.select({ improve: users.improveOptIn }).from(users).where(eq(users.id, req.auth!.userId));
    return { improve: u!.improve, requestEmail: ctx.config.privacyEmail ?? null, policyUrl: ctx.config.privacyPolicyUrl ?? null, staffAccess: !!ctx.config.admins };
  });

  app.put('/v1/privacy/improve', { preHandler: auth }, async (req, reply) => {
    const { on } = (req.body ?? {}) as { on?: unknown };
    if (typeof on !== 'boolean') return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    const userId = req.auth!.userId;
    await db.transaction(async (tx) => {
      await tx.update(users).set({ improveOptIn: on }).where(eq(users.id, userId));
      // 끄면 아직 쓰지 않은 표본을 지운다.
      if (!on) await tx.delete(improvementSamples).where(and(eq(improvementSamples.userId, userId), isNull(improvementSamples.usedAt)));
    });
    return reply.status(204).send();
  });

  app.put('/v1/settings/notifications', { preHandler: auth }, async (req, reply) => {
    const { all, taskDone, peer, progress, friendRequest, friendAccept, chat } = (req.body ?? {}) as { [k in 'all' | 'taskDone' | 'peer' | 'progress' | 'friendRequest' | 'friendAccept' | 'chat']?: unknown };
    const { quiet, quietFrom, quietTo } = (req.body ?? {}) as { quiet?: unknown; quietFrom?: unknown; quietTo?: unknown };
    const { marketing } = (req.body ?? {}) as { marketing?: unknown };
    const valid = (v: unknown): v is boolean | undefined => v === undefined || typeof v === 'boolean';
    const hour = (v: unknown) => v === undefined || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 23);
    const values = [all, taskDone, peer, progress, friendRequest, friendAccept, chat, quiet, marketing];
    const hours = [quietFrom, quietTo];
    if (!values.every(valid) || !hours.every(hour) || [...values, ...hours].every((v) => v === undefined)) {
      return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    }
    // 시작과 끝이 같으면 조용한 시간이 없는지 하루 종일인지 알 수 없다. 끄는 것은 `quiet` 로 한다.
    if (hours.some((v) => v !== undefined)) {
      const [now] = await db.select({ from: users.quietFrom, to: users.quietTo }).from(users).where(eq(users.id, req.auth!.userId));
      if ((quietFrom ?? now!.from) === (quietTo ?? now!.to)) return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    }
    const [u] = await db
      .update(users)
      .set({ notifyAll: all as boolean | undefined, notifyTaskDone: taskDone as boolean | undefined, notifyPeer: peer as boolean | undefined, notifyProgress: progress as boolean | undefined, notifyFriendRequest: friendRequest as boolean | undefined, notifyFriendAccept: friendAccept as boolean | undefined, notifyChat: chat as boolean | undefined, quietOn: quiet as boolean | undefined, quietFrom: quietFrom as number | undefined, quietTo: quietTo as number | undefined, marketingConsentAt: marketing === undefined ? undefined : marketing ? new Date(ctx.now()) : null })
      .where(eq(users.id, req.auth!.userId))
      .returning({ all: users.notifyAll, taskDone: users.notifyTaskDone, peer: users.notifyPeer, progress: users.notifyProgress, friendRequest: users.notifyFriendRequest, friendAccept: users.notifyFriendAccept, chat: users.notifyChat, quiet: users.quietOn, quietFrom: users.quietFrom, quietTo: users.quietTo, marketingAt: users.marketingConsentAt });
    const { marketingAt, ...rest } = u!;
    return { ...rest, marketing: !!marketingAt };
  });
}
