import { and, desc, eq, exists, gt, inArray, isNull, lt, ne, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { connections, devices, liveActivities, sessions, trustedDevices, vaultItems } from '@pickle/db';
import { cutLive, forgetLocation, publishSessionCut } from '@pickle/events';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { closeCutCalls } from '../callCut.js';
import { ApiError, sendError } from '../http.js';
import { lockUser } from '../password/cut.js';
import { clearTransfer } from '../vaultTransfer.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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
    return { items: rows.map((d) => ({ ...d, lastSeenAt: d.lastSeenAt?.toISOString() ?? null, current: d.id === mine?.deviceId, removable: d.id !== mine?.deviceId })) };
  });

  /** `which` 에 맞는 내 기기를 로그아웃하고 끝낸 세션 수를 준다. */
  async function signOutDevices(userId: string, which: SQL): Promise<number> {
    const ended = await db.transaction(async (tx) => {
      await lockUser(tx, userId);
      const rows = await tx
        .update(sessions)
        .set({ revokedAt: new Date(now()), endReason: 'remote' })
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), which))
        .returning({ id: sessions.id, deviceId: sessions.deviceId });
      const ids = rows.flatMap((r) => (r.deviceId ? [r.deviceId] : []));
      if (ids.length > 0) {
        await tx.update(devices).set({ fcmToken: null }).where(and(eq(devices.userId, userId), inArray(devices.id, ids)));
        await tx.delete(trustedDevices).where(and(eq(trustedDevices.userId, userId), inArray(trustedDevices.deviceId, ids)));
        await forgetLocation(tx, userId, ids);
      }
      return rows.map((r) => r.id);
    });
    if (ended.length === 0) return 0;
    await publishSessionCut(ctx.redis, ended);
    await clearTransfer(ctx.redis, userId);
    await cutLive(db, ctx.redis, [userId]);
    await closeCutCalls(ctx, userId, { only: ended });
    return ended.length;
  }

  const myDevice = async (sessionId: string) => (await db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1))[0]?.deviceId ?? null;

  app.delete('/v1/devices/:id', { preHandler: auth }, async (req, reply) => {
    const { sessionId, userId } = req.auth!;
    const { id } = req.params as { id: string };
    const missing = () => sendError(reply, new ApiError(404, 'device_not_found', '기기를 찾지 못했어요.'));
    // 이 기기의 로그아웃은 `/v1/auth/logout` 이다.
    if (!UUID_RE.test(id) || id === (await myDevice(sessionId))) return missing();
    return (await signOutDevices(userId, eq(sessions.deviceId, id))) > 0 ? reply.status(204).send() : missing();
  });

  app.post('/v1/devices/sign-out-others', { preHandler: auth }, async (req, reply) => {
    const { sessionId, userId } = req.auth!;
    await signOutDevices(userId, ne(sessions.id, sessionId));
    return reply.status(204).send();
  });

  // 앱이 본인 확인을 얼마마다 묻는지, 화면 잠금이 꼭 있어야 하는지(명세 21 §16.26).
  app.get('/v1/account/security', { preHandler: auth }, async (req) => {
    const { userId } = req.auth!;
    const [item] = await db.select({ id: vaultItems.id }).from(vaultItems).where(eq(vaultItems.userId, userId)).limit(1);
    const [connection] = await db.select({ id: connections.id }).from(connections).where(eq(connections.userId, userId)).limit(1);
    return { unlockCheckDays: ctx.config.unlockCheckDays, screenLockRequired: !!item || !!connection };
  });

  // 로그인한 채 덮어 깐 앱이 자기 버전을 알린다. 로그인 때 적은 값은 그때 것으로 남기 때문이다.
  app.post('/v1/devices/app-version', { preHandler: auth }, async (req, reply) => {
    const body = req.body as { appVersion?: unknown; platform?: unknown } | null;
    const appVersion = body?.appVersion;
    const platform = platformOf(body?.platform);
    if (typeof appVersion !== 'string' || appVersion.length === 0 || appVersion.length > 50) {
      return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    }
    const { sessionId, userId } = req.auth!;
    const [s] = await db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (s?.deviceId) await db.update(devices).set({ appVersion, ...platform, lastSeenAt: new Date(now()) }).where(and(eq(devices.id, s.deviceId), eq(devices.userId, userId)));
    return reply.status(204).send();
  });

  // 이 세션의 기기에 FCM 토큰을 등록·갱신한다. 같은 토큰이 다른 기기에 남아 있으면 그쪽에서 지운다(토큰 하나는 기기 하나).
  app.post('/v1/devices/push-token', { preHandler: auth }, async (req, reply) => {
    const body = req.body as { fcmToken?: unknown; taskProgress?: unknown; platform?: unknown } | null;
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
      const upd = await tx.update(devices).set({ fcmToken: token, taskProgress, ...platformOf(body?.platform), lastSeenAt: new Date(now()) }).where(and(eq(devices.id, s.deviceId), eq(devices.userId, userId))).returning({ id: devices.id });
      return upd.length > 0;
    });
    if (!found) return sendError(reply, new ApiError(404, 'device_not_found', '기기를 찾지 못했어요.'));
    return reply.status(204).send();
  });

  // 아이폰이 띄운 잠금 화면 현황의 푸시 토큰(명세 21 §10). 같은 작업·통화는 덮어쓴다.
  app.put('/v1/devices/live-activity', { preHandler: auth }, async (req, reply) => {
    const body = req.body as { key?: unknown; token?: unknown } | null;
    const key = body?.key;
    const token = body?.token;
    if (typeof key !== 'string' || !UUID_RE.test(key) || typeof token !== 'string' || !/^[0-9a-f]{16,512}$/i.test(token)) {
      return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    }
    const { sessionId, userId } = req.auth!;
    const deviceId = await myDevice(sessionId);
    if (!deviceId) return sendError(reply, new ApiError(404, 'device_not_found', '기기를 찾지 못했어요.'));
    await db.transaction(async (tx) => {
      // 끝난 것의 토큰은 남기지 않는다: 하루가 지난 것은 지운다(잠금 화면 현황은 길어도 12시간이다).
      await tx.delete(liveActivities).where(and(eq(liveActivities.deviceId, deviceId), lt(liveActivities.createdAt, new Date(now() - 24 * 60 * 60_000))));
      await tx.insert(liveActivities).values({ deviceId, userId, key, token, createdAt: new Date(now()) }).onConflictDoUpdate({ target: [liveActivities.deviceId, liveActivities.key], set: { userId, token, createdAt: new Date(now()) } });
    });
    return reply.status(204).send();
  });
}

const platformOf = (value: unknown): { platform?: 'ios' | 'android' } => (value === 'ios' || value === 'android' ? { platform: value } : {});
