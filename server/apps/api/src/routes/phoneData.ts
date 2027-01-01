// 휴대폰 데이터와 알람 `/v1/phone-data`, `/v1/devices/{id}/phone-data/{kind}`(명세 21 §16.31).
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { devices, phoneDataDevices, phoneShares, sessions, users } from '@pickle/db';
import { bumpShareVersion, disablePhoneData, publishEnvelope, signedInPhone } from '@pickle/events';
import { reportLocation, watchesLocation } from '@pickle/core/location/report.js';
import { LOCATION_EVENTS, PHONE_KINDS, PHONE_SHARE_KINDS, parsePhoneLocation, type PhoneDataView, type PhoneKind, type PhoneShareKind } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { closeConnectCards, resumeAsked } from '../connectCards.js';
import { ApiError, sendError } from '../http.js';
import { zoneOf } from '../profile.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unknown = () => new ApiError(404, 'not_found', '없는 기기예요');
const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');

export function registerPhoneDataRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, now } = ctx;
  const auth = requireAuth(ctx);
  const deviceOf = async (sessionId: string) => (await db.select({ id: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1))[0]?.id ?? null;

  app.get('/v1/phone-data', { preHandler: auth }, async (req): Promise<PhoneDataView> => {
    const { userId, sessionId } = req.auth!;
    const rows = await db
      .select({ id: devices.id, model: devices.model, kind: phoneDataDevices.kind })
      .from(phoneDataDevices)
      .innerJoin(devices, eq(devices.id, phoneDataDevices.deviceId))
      .where(and(eq(phoneDataDevices.userId, userId), signedInPhone(db)))
      .orderBy(phoneDataDevices.createdAt);
    const found = new Map<string, PhoneDataView['devices'][number]>();
    for (const r of rows) {
      const device = found.get(r.id) ?? { id: r.id, model: r.model, kinds: [] };
      device.kinds.push(r.kind as PhoneKind);
      found.set(r.id, device);
    }
    const shared = await db.select({ kind: phoneShares.kind }).from(phoneShares).where(eq(phoneShares.userId, userId));
    return { deviceId: await deviceOf(sessionId), devices: [...found.values()], shared: shared.map((s) => s.kind as PhoneShareKind) };
  });

  // 권한은 그 휴대폰에 있다. 켜는 것은 자기 자신만이다.
  app.put<{ Params: { id: string; kind: string } }>('/v1/devices/:id/phone-data/:kind', { preHandler: auth }, async (req, reply) => {
    const { userId, sessionId } = req.auth!;
    const kind = req.params.kind as PhoneKind;
    if (!PHONE_KINDS.includes(kind)) return sendError(reply, invalid());
    const deviceId = await deviceOf(sessionId);
    if (!deviceId || deviceId !== req.params.id) return sendError(reply, unknown());
    const [u] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1);
    const closed = await db.transaction(async (tx) => {
      await tx.insert(phoneDataDevices).values({ deviceId, userId, kind, createdAt: new Date(now()) }).onConflictDoNothing();
      // 읽은 것의 날짜를 사용자의 시간대로 본다.
      await tx.update(users).set({ timezone: zoneOf(req, u!.timezone) }).where(eq(users.id, userId));
      return kind === 'location_background' ? null : closeConnectCards(tx, userId, `phone:${kind}`, now());
    });
    for (const env of closed?.envs ?? []) await publishEnvelope(ctx.redis, userId, env);
    if (closed?.resume) await resumeAsked(ctx, userId, closed.resume);
    return reply.status(204).send();
  });

  // 끄는 것은 내 다른 기기에서도 한다.
  app.delete<{ Params: { id: string; kind: string } }>('/v1/devices/:id/phone-data/:kind', { preHandler: auth }, async (req, reply) => {
    const { userId } = req.auth!;
    const { id } = req.params;
    const kind = req.params.kind as PhoneKind;
    if (!PHONE_KINDS.includes(kind)) return sendError(reply, invalid());
    const [mine] = UUID.test(id) ? await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, id), eq(devices.userId, userId))).limit(1) : [];
    if (!mine) return sendError(reply, unknown());
    await disablePhoneData(db, userId, id, kind);
    return reply.status(204).send();
  });

  // 백그라운드 위치를 켠 휴대폰만 보낸다. 좌표는 본문으로만 받는다(주소는 로그에 남는다).
  app.post('/v1/location', { preHandler: auth }, async (req, reply) => {
    const { userId, sessionId } = req.auth!;
    const where = parsePhoneLocation((req.body ?? {}) as Record<string, unknown>);
    const event = LOCATION_EVENTS.find((e) => e === (req.body as { event?: unknown } | null)?.event);
    if (!where || !event) return sendError(reply, invalid());
    const deviceId = await deviceOf(sessionId);
    if (!deviceId || !(await watchesLocation(db, userId, deviceId))) return sendError(reply, unknown());
    const at = new Date(now());
    const speak = await reportLocation(db, userId, deviceId, at, where, event);
    if (speak) await ctx.noticeQueue.add('location', { kind: 'location', userId, event: speak, at: at.toISOString() }).catch((e: unknown) => console.error(JSON.stringify({ event: 'location_notice_enqueue_failed', error: (e as Error).name })));
    return reply.status(204).send();
  });

  app.patch<{ Params: { kind: string } }>('/v1/phone-data/:kind', { preHandler: auth }, async (req, reply) => {
    const { userId } = req.auth!;
    const kind = req.params.kind as PhoneShareKind;
    const share = (req.body as { peerShare?: unknown } | null)?.peerShare;
    if (!PHONE_SHARE_KINDS.includes(kind) || (share !== 'never' && share !== 'by_level')) return sendError(reply, invalid());
    if (share === 'by_level') await db.insert(phoneShares).values({ userId, kind, createdAt: new Date(now()) }).onConflictDoNothing();
    else {
      const gone = await db.delete(phoneShares).where(and(eq(phoneShares.userId, userId), eq(phoneShares.kind, kind))).returning({ kind: phoneShares.kind });
      if (gone.length) await bumpShareVersion(db, userId);
    }
    return reply.status(204).send();
  });
}
