// 기기의 휴대폰 캘린더 `/v1/devices/{id}/calendar`, `/v1/calendar-devices`(명세 15 §7).
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { calendarDevices, cards, devices, pendingActions, sessions, users, type DbExecutor } from '@pickle/db';
import { disableCalendarDevice, patchCardTx, publishEnvelope, type Envelope } from '@pickle/events';
import type { PatchOp } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { zoneOf } from '../profile.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unknown = () => new ApiError(404, 'not_found', '없는 기기예요');

/** 채팅에 띄운 휴대폰 캘린더 연결 카드는 켜면 닫는다. */
async function closeConnectCards(tx: DbExecutor, userId: string): Promise<Envelope[]> {
  const open = await tx
    .select()
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'connect'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload}->>'provider' = 'device-calendar'`))
    .for('update');
  const envs: Envelope[] = [];
  for (const a of open) {
    const version = a.version + 1;
    await tx.update(pendingActions).set({ state: 'done', version }).where(eq(pendingActions.id, a.id));
    const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
    if (!card) continue;
    const ops: PatchOp[] = [
      { op: 'replace', path: '/status', value: 'done' },
      { op: 'replace', path: '/statusText', value: '연결했어요' },
      { op: 'replace', path: '/version', value: version },
    ];
    envs.push((await patchCardTx(tx, { userId, cardId: card.id, ops })).env);
  }
  return envs;
}

export function registerDeviceCalendarRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, now } = ctx;
  const auth = requireAuth(ctx);

  // 연결 화면: 캘린더를 켠 내 휴대폰들과 이 휴대폰. 확인 카드를 쓸 수 없는 서버면 `available` 이 false 다.
  app.get('/v1/calendar-devices', { preHandler: auth }, async (req) => {
    const { userId, sessionId } = req.auth!;
    const [session] = await db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    const rows = await db
      .select({ id: devices.id, model: devices.model })
      .from(calendarDevices)
      .innerJoin(devices, eq(devices.id, calendarDevices.deviceId))
      .where(eq(calendarDevices.userId, userId))
      .orderBy(calendarDevices.createdAt);
    return { available: ctx.connect.enabled, deviceId: session?.deviceId ?? null, devices: rows };
  });

  // 캘린더 권한은 그 휴대폰에 있다. 켜는 것은 자기 자신만이다.
  app.put<{ Params: { id: string } }>('/v1/devices/:id/calendar', { preHandler: auth }, async (req, reply) => {
    const { userId, sessionId } = req.auth!;
    const [session] = await db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!session?.deviceId || session.deviceId !== req.params.id) return sendError(reply, unknown());
    const [u] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1);
    const connected = await db.transaction(async (tx) => {
      await tx.insert(calendarDevices).values({ deviceId: session.deviceId!, userId, createdAt: new Date(now()) }).onConflictDoNothing();
      // 휴대폰 캘린더만 켜도 말의 시간대를 안다.
      await tx.update(users).set({ timezone: zoneOf(req, u!.timezone) }).where(eq(users.id, userId));
      return closeConnectCards(tx, userId);
    });
    for (const env of connected) await publishEnvelope(ctx.redis, userId, env);
    return reply.status(204).send();
  });

  // 끊는 것은 내 다른 휴대폰에서도 한다.
  app.delete<{ Params: { id: string } }>('/v1/devices/:id/calendar', { preHandler: auth }, async (req, reply) => {
    const { userId } = req.auth!;
    const id = req.params.id;
    const [mine] = UUID.test(id) ? await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, id), eq(devices.userId, userId))).limit(1) : [];
    if (!mine) return sendError(reply, unknown());
    for (const env of await disableCalendarDevice(db, userId, id)) await publishEnvelope(ctx.redis, userId, env);
    return reply.status(204).send();
  });
}
