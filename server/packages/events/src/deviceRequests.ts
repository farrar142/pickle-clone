import { and, desc, eq, gt, inArray, isNull, lt, notExists, or, sql, exists } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { calendarDevices, cards, deviceRequests, devices, pendingActions, phoneDataDevices, sessions, userLocations, type Db, type DbExecutor } from '@pickle/db';
import type { PatchOp, PhoneKind } from '@pickle/protocol';
import { eventChannel, type Envelope } from './bus.js';
import { patchCardTx } from './cards.js';

/** 앱의 답을 기다리는 시간(명세 15 §7). */
export const DEVICE_WAIT_MS = 15_000;

/** 시간이 다 된 순간에 받은 답의 알림을 더 기다리는 상한. */
const LATE_ANSWER_MS = 1_000;

export interface DeviceDeps {
  db: Db;
  redis: Redis;
  now: () => number;
  waitMs?: number;
}

export interface DeviceAsk {
  userId: string;
  kind: string;
  params: Record<string, unknown>;
}

export type DeviceOutcome = { status: 'done'; result: Record<string, unknown> } | { status: 'failed'; result: Record<string, unknown> } | { status: 'no_answer' };

interface Answer {
  ok: boolean;
  result: Record<string, unknown>;
}

const answerChannel = (requestId: string) => `pickle:device-request:${requestId}`;

/**
 * 한 기기에 일을 시키고 답을 기다린다. `device.request` 는 번호 없이 보내고 DB 에 남기지 않는다:
 * 그때 열려 있지 않은 앱은 받지 못하고, 늦게 열어도 이어서 하지 않는다.
 * 결과는 pub/sub 으로만 지나가고 어디에도 저장하지 않는다.
 */
export async function requestDevice(deps: DeviceDeps, ask: DeviceAsk & { deviceId: string }): Promise<DeviceOutcome> {
  const { db, redis } = deps;
  const waitMs = deps.waitMs ?? DEVICE_WAIT_MS;
  const [row] = await db
    .insert(deviceRequests)
    .values({ userId: ask.userId, deviceId: ask.deviceId, kind: ask.kind, params: ask.params, expiresAt: new Date(deps.now() + waitMs) })
    .returning({ id: deviceRequests.id });
  const requestId = row!.id;
  const sub = redis.duplicate();
  let timer: NodeJS.Timeout | undefined;
  try {
    let answered!: (a: Answer) => void;
    const answer = new Promise<Answer>((resolve) => (answered = resolve));
    sub.on('message', (_channel, raw: string) => answered(JSON.parse(raw) as Answer));
    // 구독이 먼저다. 답이 시킨 것보다 먼저 지나가지 않는다.
    await sub.subscribe(answerChannel(requestId));
    const env: Envelope = {
      type: 'device.request',
      ts: new Date(deps.now()).toISOString(),
      payload: { requestId, deviceId: ask.deviceId, kind: ask.kind, params: ask.params },
    };
    await redis.publish(eventChannel(ask.userId), JSON.stringify(env));
    const timeout = new Promise<null>((resolve) => (timer = setTimeout(resolve, waitMs, null)));
    let got = await Promise.race([answer, timeout]);
    if (!got) {
      const expired = await db
        .update(deviceRequests)
        .set({ state: 'expired' })
        .where(and(eq(deviceRequests.id, requestId), eq(deviceRequests.state, 'open')))
        .returning({ id: deviceRequests.id });
      if (expired.length) return { status: 'no_answer' };
      // 시간이 다 된 순간에 답을 받았으면 그 알림이 곧 온다. 기기를 꺼서 닫힌 것이면 오지 않는다.
      const [closed] = await db.select({ state: deviceRequests.state }).from(deviceRequests).where(eq(deviceRequests.id, requestId)).limit(1);
      if (closed?.state !== 'done' && closed?.state !== 'failed') return { status: 'no_answer' };
      // 답을 받은 쪽이 알리기 전에 죽으면 알림은 오지 않는다.
      const late = new Promise<null>((resolve) => (timer = setTimeout(resolve, Math.min(waitMs, LATE_ANSWER_MS), null)));
      got = await Promise.race([answer, late]);
      if (!got) return { status: 'no_answer' };
    }
    return got.ok ? { status: 'done', result: got.result } : { status: 'failed', result: got.result };
  } finally {
    clearTimeout(timer);
    sub.disconnect();
  }
}

/**
 * 캘린더를 켠 기기에 시킨다. 마지막으로 말을 보낸 기기가 먼저다. [retry] 는 답이 없으면 다음 기기에 한 번 더
 * 시키는 것으로, 읽기에만 쓴다.
 */
export async function askCalendarDevices(
  deps: DeviceDeps,
  ask: DeviceAsk & { retry?: boolean },
): Promise<(DeviceOutcome & { deviceId: string }) | { status: 'no_device' }> {
  const devices = await deps.db
    .select({ deviceId: calendarDevices.deviceId })
    .from(calendarDevices)
    .where(eq(calendarDevices.userId, ask.userId))
    .orderBy(sql`${calendarDevices.lastMessageAt} DESC NULLS LAST`, desc(calendarDevices.createdAt))
    .limit(ask.retry ? 2 : 1);
  let outcome: (DeviceOutcome & { deviceId: string }) | { status: 'no_device' } = { status: 'no_device' };
  for (const { deviceId } of devices) {
    outcome = { ...(await requestDevice(deps, { userId: ask.userId, deviceId, kind: ask.kind, params: ask.params })), deviceId };
    if (outcome.status !== 'no_answer') break;
  }
  return outcome;
}

/** 앱이 낸 답. 시킨 기기의 열려 있는 요청만 받는다. 시간이 지났거나 이미 닫혔으면 `expired`. */
export async function answerDeviceRequest(
  db: Db,
  redis: Redis,
  a: { userId: string; deviceId: string; requestId: string; ok: boolean; result: Record<string, unknown>; now: Date },
): Promise<'ok' | 'not_found' | 'expired'> {
  const mine = and(eq(deviceRequests.id, a.requestId), eq(deviceRequests.userId, a.userId), eq(deviceRequests.deviceId, a.deviceId));
  const taken = await db
    .update(deviceRequests)
    .set({ state: a.ok ? 'done' : 'failed', answeredAt: a.now })
    .where(and(mine, eq(deviceRequests.state, 'open'), gt(deviceRequests.expiresAt, a.now)))
    .returning({ id: deviceRequests.id });
  if (taken.length) {
    await redis.publish(answerChannel(a.requestId), JSON.stringify({ ok: a.ok, result: a.result } satisfies Answer));
    return 'ok';
  }
  const [row] = await db.select({ id: deviceRequests.id }).from(deviceRequests).where(mine).limit(1);
  return row ? 'expired' : 'not_found';
}

/** 캘린더를 켠 기기에서 말을 보냈다. 켜지 않은 기기면 아무것도 하지 않는다. */
export async function touchCalendarDevice(db: DbExecutor, sessionId: string, now: Date): Promise<void> {
  const device = db.select({ id: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId));
  await db.update(calendarDevices).set({ lastMessageAt: now }).where(inArray(calendarDevices.deviceId, device));
}

/** 그 사용자의 켠 휴대폰 캘린더가 있는가. */
export async function hasCalendarDevice(db: DbExecutor, userId: string): Promise<boolean> {
  const [row] = await db.select({ id: calendarDevices.deviceId }).from(calendarDevices).where(eq(calendarDevices.userId, userId)).limit(1);
  return !!row;
}

export const CALENDAR_DISCONNECTED_TEXT = '연결을 끊어 닫았어요';

/**
 * 기기의 휴대폰 캘린더를 끈다. 기다리는 요청과 그 휴대폰의 대기 중 카드는 닫고 카드에 옮긴 값을 지운다.
 * 돌려준 봉투는 커밋한 뒤 보낸다.
 */
export async function disableCalendarDevice(db: DbExecutor, userId: string, deviceId: string): Promise<Envelope[]> {
  return db.transaction(async (tx) => {
    await tx.delete(calendarDevices).where(and(eq(calendarDevices.userId, userId), eq(calendarDevices.deviceId, deviceId)));
    await tx
      .update(deviceRequests)
      .set({ state: 'expired' })
      .where(and(eq(deviceRequests.userId, userId), eq(deviceRequests.deviceId, deviceId), eq(deviceRequests.state, 'open')));
    const waiting = await tx
      .select()
      .from(pendingActions)
      .where(and(eq(pendingActions.userId, userId), inArray(pendingActions.state, ['open', 'approved', 'failed']), sql`${pendingActions.payload}->'device'->>'deviceId' = ${deviceId}`))
      .for('update');
    const envs: Envelope[] = [];
    for (const a of waiting) {
      const version = a.version + 1;
      await tx.update(pendingActions).set({ state: 'expired', version, payload: {} }).where(eq(pendingActions.id, a.id));
      const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
      if (!card) continue;
      const ops: PatchOp[] = [
        { op: 'replace', path: '/status', value: 'expired' },
        { op: 'replace', path: '/statusText', value: CALENDAR_DISCONNECTED_TEXT },
        { op: 'replace', path: '/version', value: version },
        { op: 'replace', path: '/rows', value: [] },
      ];
      envs.push((await patchCardTx(tx, { userId, cardId: card.id, ops })).env);
    }
    return envs;
  });
}

/** 켠 행 가운데 지금 로그인해 있는 휴대폰의 것. 로그아웃한 휴대폰은 다시 로그인할 때까지 꺼진 것으로 본다. */
export const signedInPhone = (db: DbExecutor) =>
  exists(
    db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.userId, phoneDataDevices.userId), eq(sessions.deviceId, phoneDataDevices.deviceId), isNull(sessions.revokedAt))),
  );

/** 그 사용자의 휴대폰 가운데 하나라도 켠 것. */
export async function phoneKinds(db: DbExecutor, userId: string): Promise<Set<PhoneKind>> {
  const rows = await db.select({ kind: phoneDataDevices.kind }).from(phoneDataDevices).where(and(eq(phoneDataDevices.userId, userId), signedInPhone(db)));
  return new Set(rows.map((r) => r.kind as PhoneKind));
}

/** [phoneKind] 를 켠 기기에 시킨다. 마지막으로 쓴 기기가 먼저고, [retry] 는 답이 없으면 다음 기기에 한 번 더(읽기만). */
export async function askPhoneDevices(
  deps: DeviceDeps,
  ask: DeviceAsk & { phoneKind: PhoneKind; retry?: boolean },
): Promise<DeviceOutcome | { status: 'no_device' }> {
  const rows = await deps.db
    .select({ deviceId: phoneDataDevices.deviceId })
    .from(phoneDataDevices)
    .innerJoin(devices, eq(devices.id, phoneDataDevices.deviceId))
    .where(and(eq(phoneDataDevices.userId, ask.userId), eq(phoneDataDevices.kind, ask.phoneKind), signedInPhone(deps.db)))
    .orderBy(sql`${devices.lastSeenAt} DESC NULLS LAST`, desc(phoneDataDevices.createdAt))
    .limit(ask.retry ? 2 : 1);
  let outcome: DeviceOutcome | { status: 'no_device' } = { status: 'no_device' };
  for (const { deviceId } of rows) {
    outcome = await requestDevice(deps, { userId: ask.userId, deviceId, kind: ask.kind, params: ask.params });
    if (outcome.status !== 'no_answer') break;
  }
  return outcome;
}

/** 기기에서 한 가지를 끈다. 그 종류를 기다리는 요청은 닫는다. */
export async function disablePhoneData(db: DbExecutor, userId: string, deviceId: string, kind: PhoneKind): Promise<void> {
  // 위치를 끄면 백그라운드 위치도 꺼진다. 저장한 위치는 켠 행을 따라 지워진다.
  const gone: PhoneKind[] = kind === 'location' ? ['location', 'location_background'] : [kind];
  await db.transaction(async (tx) => {
    await tx.delete(phoneDataDevices).where(and(eq(phoneDataDevices.userId, userId), eq(phoneDataDevices.deviceId, deviceId), inArray(phoneDataDevices.kind, gone)));
    const asked = kind === 'alarm' ? sql`${deviceRequests.kind} = 'phone.clock'` : sql`${deviceRequests.kind} = 'phone.read' AND ${deviceRequests.params}->>'kind' = ${kind}`;
    await tx
      .update(deviceRequests)
      .set({ state: 'expired' })
      .where(and(eq(deviceRequests.userId, userId), eq(deviceRequests.deviceId, deviceId), eq(deviceRequests.state, 'open'), asked));
  });
}

/** 새 위치가 오지 않으면 이만큼 뒤에 지운다. */
export const LOCATION_KEEP_MS = 24 * 60 * 60_000;

/** 로그아웃한 휴대폰이 올린 위치를 지운다. */
export async function forgetLocation(db: DbExecutor, userId: string, deviceIds: string[]): Promise<void> {
  if (deviceIds.length === 0) return;
  await db.delete(userLocations).where(and(eq(userLocations.userId, userId), inArray(userLocations.deviceId, deviceIds)));
}

/** 오래된 위치와, 다른 길로 로그아웃된 휴대폰의 위치를 지운다. */
export async function sweepLocations(db: DbExecutor, now: Date): Promise<void> {
  const signedIn = db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.userId, userLocations.userId), eq(sessions.deviceId, userLocations.deviceId), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)));
  await db.delete(userLocations).where(or(lt(userLocations.at, new Date(now.getTime() - LOCATION_KEEP_MS)), notExists(signedIn)));
}
