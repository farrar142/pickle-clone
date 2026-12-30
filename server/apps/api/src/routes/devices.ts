import { and, desc, eq, exists, gt, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { devices, sessions } from '@pickle/db';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

export function registerDeviceRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, now } = ctx;
  const auth = requireAuth(ctx);

  // 내 기기 가운데 살아 있는(취소·만료 안 된) 세션이 있는 것만.
  app.get('/v1/devices', { preHandler: auth }, async (req) => {
    const { sessionId, userId } = req.auth!;
    const alive = db
      .select({ one: sql`1` })
      .from(sessions)
      .where(and(eq(sessions.deviceId, devices.id), eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date(now()))));
    const [mine] = await db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    const rows = await db
      .select({ id: devices.id, model: devices.model, appVersion: devices.appVersion, lastSeenAt: devices.lastSeenAt })
      .from(devices)
      .where(and(eq(devices.userId, userId), exists(alive)))
      .orderBy(desc(devices.lastSeenAt), devices.id);
    return { items: rows.map((d) => ({ ...d, lastSeenAt: d.lastSeenAt?.toISOString() ?? null, current: d.id === mine?.deviceId })) };
  });

  // 로그인한 채 덮어 깐 앱이 자기 버전을 알린다. 로그인 때 적은 값은 그때 것으로 남기 때문이다.
  app.post('/v1/devices/app-version', { preHandler: auth }, async (req, reply) => {
    const appVersion = (req.body as { appVersion?: unknown } | null)?.appVersion;
    if (typeof appVersion !== 'string' || appVersion.length === 0 || appVersion.length > 50) {
      return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    }
    const { sessionId, userId } = req.auth!;
    const [s] = await db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (s?.deviceId) await db.update(devices).set({ appVersion, lastSeenAt: new Date(now()) }).where(and(eq(devices.id, s.deviceId), eq(devices.userId, userId)));
    return reply.status(204).send();
  });

  // 이 세션의 기기에 FCM 토큰을 등록·갱신한다. 같은 토큰이 다른 기기에 남아 있으면 그쪽에서 지운다(토큰 하나는 기기 하나).
  app.post('/v1/devices/push-token', { preHandler: auth }, async (req, reply) => {
    const body = req.body as { fcmToken?: unknown; taskProgress?: unknown } | null;
    const token = body?.fcmToken;
    // 값이 없으면(옛 앱) 끈 것으로 덮어쓴다.
    const taskProgress = body?.taskProgress === true;
    if (typeof token !== 'string' || token.length === 0 || token.length > 4096) {
      return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    }
    const { sessionId, userId } = req.auth!;
    const found = await db.transaction(async (tx) => {
      // 잠가 둔다: 겹쳐 온 세션 끊기가 지운 토큰을 다시 쓰지 않는다.
      const [s] = await tx.select({ deviceId: sessions.deviceId }).from(sessions).where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt))).for('share').limit(1);
      if (!s?.deviceId) return false;
      await tx.update(devices).set({ fcmToken: null }).where(eq(devices.fcmToken, token));
      const upd = await tx.update(devices).set({ fcmToken: token, taskProgress, lastSeenAt: new Date(now()) }).where(and(eq(devices.id, s.deviceId), eq(devices.userId, userId))).returning({ id: devices.id });
      return upd.length > 0;
    });
    if (!found) return sendError(reply, new ApiError(404, 'device_not_found', '기기를 찾지 못했어요.'));
    return reply.status(204).send();
  });
}
