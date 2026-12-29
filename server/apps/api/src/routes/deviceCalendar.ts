// 기기의 휴대폰 캘린더 `/v1/devices/{id}/calendar`(명세 15 §7).
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { calendarDevices, devices, sessions } from '@pickle/db';
import { disableCalendarDevice } from '@pickle/events';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unknown = () => new ApiError(404, 'not_found', '없는 기기예요');

export function registerDeviceCalendarRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, now } = ctx;
  const auth = requireAuth(ctx);

  // 캘린더 권한은 그 휴대폰에 있다. 켜는 것은 자기 자신만이다.
  app.put<{ Params: { id: string } }>('/v1/devices/:id/calendar', { preHandler: auth }, async (req, reply) => {
    const { userId, sessionId } = req.auth!;
    const [session] = await db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!session?.deviceId || session.deviceId !== req.params.id) return sendError(reply, unknown());
    await db.insert(calendarDevices).values({ deviceId: session.deviceId, userId, createdAt: new Date(now()) }).onConflictDoNothing();
    return reply.status(204).send();
  });

  // 끊는 것은 내 다른 휴대폰에서도 한다.
  app.delete<{ Params: { id: string } }>('/v1/devices/:id/calendar', { preHandler: auth }, async (req, reply) => {
    const { userId } = req.auth!;
    const id = req.params.id;
    const [mine] = UUID.test(id) ? await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, id), eq(devices.userId, userId))).limit(1) : [];
    if (!mine) return sendError(reply, unknown());
    await disableCalendarDevice(db, userId, id);
    return reply.status(204).send();
  });
}
