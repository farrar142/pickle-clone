import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { calendarDevices, deviceRequests, sessions, type Db, type DbExecutor } from '@pickle/db';
import { eventChannel, type Envelope } from './bus.js';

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

export type DeviceOutcome = { status: 'done'; result: Record<string, unknown> } | { status: 'failed' } | { status: 'no_answer' };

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
    return got.ok ? { status: 'done', result: got.result } : { status: 'failed' };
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
): Promise<DeviceOutcome | { status: 'no_device' }> {
  const devices = await deps.db
    .select({ deviceId: calendarDevices.deviceId })
    .from(calendarDevices)
    .where(eq(calendarDevices.userId, ask.userId))
    .orderBy(sql`${calendarDevices.lastMessageAt} DESC NULLS LAST`, desc(calendarDevices.createdAt))
    .limit(ask.retry ? 2 : 1);
  let outcome: DeviceOutcome | { status: 'no_device' } = { status: 'no_device' };
  for (const { deviceId } of devices) {
    outcome = await requestDevice(deps, { userId: ask.userId, deviceId, kind: ask.kind, params: ask.params });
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

/** 기기의 휴대폰 캘린더를 끈다. 기다리는 요청은 닫는다. */
export async function disableCalendarDevice(db: DbExecutor, userId: string, deviceId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(calendarDevices).where(and(eq(calendarDevices.userId, userId), eq(calendarDevices.deviceId, deviceId)));
    await tx
      .update(deviceRequests)
      .set({ state: 'expired' })
      .where(and(eq(deviceRequests.userId, userId), eq(deviceRequests.deviceId, deviceId), eq(deviceRequests.state, 'open')));
  });
}
