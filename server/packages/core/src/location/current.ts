// 지금 위치(명세 21 §16.29). 위치 연결을 켠 사람만 읽고, 서버에는 가장 최근 것 하나만 둔다.
// 좌표는 로그에 남기지 않는다.
import { and, desc, eq, sql } from 'drizzle-orm';
import { devices, phoneDataDevices, userLocations, type Db } from '@pickle/db';
import { askPhoneDevices, signedInPhone } from '@pickle/events';
import { PHONE_LOCATION, PHONE_READ, parsePhoneLocation, type PhoneLocation } from '@pickle/protocol';
import { deviceDeps } from '../base/device.js';
import type { FeatureDeps } from '../base/feature.js';

/** 이만큼 안에 받은 것은 휴대폰에 다시 묻지 않는다. */
export const LOCATION_FRESH_MS = 5 * 60_000;
/** 휴대폰이 답하지 않을 때 쓸 수 있는 가장 오래된 것. */
export const LOCATION_STALE_MS = 60 * 60_000;

export interface KnownLocation extends PhoneLocation {
  at: Date;
}

/** 위치를 켠 기기. 마지막으로 쓴 것이 먼저다. */
export async function locationDevice(db: Db, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ deviceId: phoneDataDevices.deviceId })
    .from(phoneDataDevices)
    .innerJoin(devices, eq(devices.id, phoneDataDevices.deviceId))
    .where(and(eq(phoneDataDevices.userId, userId), eq(phoneDataDevices.kind, PHONE_LOCATION), signedInPhone(db)))
    .orderBy(sql`${devices.lastSeenAt} DESC NULLS LAST`, desc(phoneDataDevices.createdAt))
    .limit(1);
  return row?.deviceId ?? null;
}

/** 휴대폰이 보낸 위치를 가장 최근 것으로 둔다. */
export async function saveLocation(db: Db, userId: string, deviceId: string, at: Date, where: PhoneLocation): Promise<void> {
  const values = { deviceId, lat: where.lat, lng: where.lng, accuracy: where.accuracy ?? null, at };
  await db.insert(userLocations).values({ userId, ...values }).onConflictDoUpdate({ target: userLocations.userId, set: values });
}

/** 지금 위치. 켜지 않았거나 알 수 없으면 null. */
export async function currentLocation(deps: FeatureDeps, userId: string): Promise<KnownLocation | null> {
  const { db } = deps;
  const deviceId = await locationDevice(db, userId);
  if (!deviceId) return null;
  const now = deps.now();
  const [stored] = await db.select().from(userLocations).where(eq(userLocations.userId, userId)).limit(1);
  const known = stored ? { lat: stored.lat, lng: stored.lng, ...(stored.accuracy === null ? {} : { accuracy: stored.accuracy }), at: stored.at } : null;
  const age = known ? now.getTime() - known.at.getTime() : Infinity;
  if (age <= LOCATION_FRESH_MS) return known;
  const got = await askPhoneDevices(deviceDeps(deps), { userId, phoneKind: PHONE_LOCATION, kind: PHONE_READ, params: { kind: PHONE_LOCATION }, retry: true });
  const read = got.status === 'done' ? parsePhoneLocation(got.result) : null;
  if (read) {
    // 읽는 사이에 껐으면 두지 않는다.
    const still = await locationDevice(db, userId);
    if (!still) return null;
    await saveLocation(db, userId, still, deps.now(), read);
    return { ...read, at: deps.now() };
  }
  return age <= LOCATION_STALE_MS ? known : null;
}
