import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { devices, sessions } from '@pickle/db';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

export function registerDeviceRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, now } = ctx;
  const auth = requireAuth(ctx);

  // 이 세션의 기기에 FCM 토큰을 등록·갱신한다. 같은 토큰이 다른 기기에 남아 있으면 그쪽에서 지운다(토큰 하나는 기기 하나).
  app.post('/v1/devices/push-token', { preHandler: auth }, async (req, reply) => {
    const token = (req.body as { fcmToken?: unknown } | null)?.fcmToken;
    if (typeof token !== 'string' || token.length === 0 || token.length > 4096) {
      return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    }
    const { sessionId, userId } = req.auth!;
    const found = await db.transaction(async (tx) => {
      const [s] = await tx.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
      if (!s?.deviceId) return false;
      await tx.update(devices).set({ fcmToken: null }).where(eq(devices.fcmToken, token));
      const upd = await tx.update(devices).set({ fcmToken: token, lastSeenAt: new Date(now()) }).where(and(eq(devices.id, s.deviceId), eq(devices.userId, userId))).returning({ id: devices.id });
      return upd.length > 0;
    });
    if (!found) return sendError(reply, new ApiError(404, 'device_not_found', '기기를 찾지 못했어요.'));
    return reply.status(204).send();
  });
}
