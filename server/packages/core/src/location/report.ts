// 백그라운드 위치를 켠 휴대폰이 알리는 도착·출발·먼 이동(명세 21 §16.29).
// 서버에는 가장 최근 위치와 기준점(마지막으로 말을 건 곳, 아직 없으면 처음 받은 곳)만 둔다. 좌표는 로그에 남기지 않는다.
import { and, eq } from 'drizzle-orm';
import { phoneDataDevices, userLocations, type Db } from '@pickle/db';
import { PHONE_LOCATION, PHONE_LOCATION_BACKGROUND, type LocationEvent, type PhoneLocation } from '@pickle/protocol';
import { saveLocation } from './current.js';

/** 이 안이면 같은 장소다. */
export const SAME_PLACE_METERS = 500;
/** 같은 장소에서는 이만큼 안에 다시 말하지 않는다. */
export const SAME_PLACE_MS = 60 * 60_000;
/** 먼 이동. */
export const FAR_METERS = 30_000;

export function metersBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6_371_000;
}

/** 이 기기가 백그라운드 위치를 켰는가. */
export async function watchesLocation(db: Db, userId: string, deviceId: string): Promise<boolean> {
  const rows = await db.select({ kind: phoneDataDevices.kind }).from(phoneDataDevices).where(and(eq(phoneDataDevices.userId, userId), eq(phoneDataDevices.deviceId, deviceId)));
  const on = new Set(rows.map((r) => r.kind));
  return on.has(PHONE_LOCATION) && on.has(PHONE_LOCATION_BACKGROUND);
}

/** 위치를 남기고, 말을 걸 일이면 그 종류를 돌려준다. */
export async function reportLocation(db: Db, userId: string, deviceId: string, now: Date, where: PhoneLocation, event: LocationEvent): Promise<LocationEvent | null> {
  const [before] = await db.select().from(userLocations).where(eq(userLocations.userId, userId)).limit(1);
  await saveLocation(db, userId, deviceId, now, where);
  // 먼 이동은 기준점에서 잰다. 조금씩 옮겨 가도 쌓인다.
  const anchor = before && before.spokenLat !== null && before.spokenLng !== null ? { lat: before.spokenLat, lng: before.spokenLng, at: before.spokenAt } : { lat: (before ?? where).lat, lng: (before ?? where).lng, at: null };
  if (event === 'move' && metersBetween(anchor, where) < FAR_METERS) {
    await db.update(userLocations).set({ spokenLat: anchor.lat, spokenLng: anchor.lng }).where(eq(userLocations.userId, userId));
    return null;
  }
  if (anchor.at && now.getTime() - anchor.at.getTime() < SAME_PLACE_MS && metersBetween(anchor, where) < SAME_PLACE_METERS) return null;
  await db.update(userLocations).set({ spokenLat: where.lat, spokenLng: where.lng, spokenAt: now }).where(eq(userLocations.userId, userId));
  return event;
}
