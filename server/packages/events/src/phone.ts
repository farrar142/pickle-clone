// 연습 전화 가운데 api 와 worker 가 함께 쓰는 것: 하루 횟수와 허락 카드 닫기(명세 07 §5·§8).
import { and, count, eq, gte, sql } from 'drizzle-orm';
import { cards, pendingActions, phoneCalls, users, type DbExecutor } from '@pickle/db';
import { CALL_LIMITS, DEFAULT_TIME_ZONE, instantOf, wallTime, type PatchOp } from '@pickle/protocol';
import type { Envelope } from './bus.js';
import { patchCardTx } from './cards.js';

export const PHONE_TITLE = '연습 전화';
export const PHONE_LIMIT_TEXT = '오늘 걸 수 있는 횟수를 다 썼어요';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** 하루 횟수는 사용자 시간대의 새벽 4시에 새로 센다. */
const DAY_STARTS = 4 * HOUR;

export function phoneDayStart(now: Date, timeZone: string): Date {
  const wall = wallTime(now, timeZone).getTime() - DAY_STARTS;
  return instantOf(new Date(Math.floor(wall / DAY) * DAY + DAY_STARTS), timeZone);
}

/** 거는 중이 된 전화를 센다. 지운 것도 센다. */
export async function phoneLimitReached(db: DbExecutor, userId: string, now: Date): Promise<boolean> {
  const [user] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1);
  const [row] = await db
    .select({ n: count() })
    .from(phoneCalls)
    .where(and(eq(phoneCalls.userId, userId), gte(phoneCalls.calledAt, phoneDayStart(now, user?.timezone ?? DEFAULT_TIME_ZONE))));
  return row!.n >= CALL_LIMITS.phonePerDay;
}

/** `phone_call` 카드 행의 payload. */
export interface PhoneCallPayload {
  phoneCallId: string;
}

/**
 * 그 전화의 허락 카드 행을 잠근다. 전화 행보다 카드 행을 먼저 잠근다(승인과 취소가 엇갈려 잠기지 않게).
 */
export async function lockPhoneAction(tx: DbExecutor, userId: string, phoneCallId: string) {
  const [row] = await tx
    .select()
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'phone_call'), sql`${pendingActions.payload}->>'phoneCallId' = ${phoneCallId}`))
    .for('update');
  return row ?? null;
}

export interface ClosedPhoneAction {
  envs: Envelope[];
  version: number;
  /** 이번에 취소한 전화. */
  cancelled: string | null;
}

/** 잠근 카드를 닫는다. `done` 이 아니면 허락을 기다리던 전화를 취소한다. [wipe] 는 카드의 내용도 지운다. */
export async function closePhoneAction(
  tx: DbExecutor,
  o: { userId: string; action: { id: string; version: number; payload: unknown }; state: 'done' | 'failed' | 'dismissed' | 'expired'; statusText: string; now: Date; wipe?: boolean },
): Promise<ClosedPhoneAction> {
  const version = o.action.version + 1;
  await tx.update(pendingActions).set({ state: o.state, version }).where(eq(pendingActions.id, o.action.id));
  let cancelled: string | null = null;
  if (o.state !== 'done') {
    const [row] = await tx
      .update(phoneCalls)
      .set({ status: 'cancelled', endedAt: o.now })
      .where(and(eq(phoneCalls.id, (o.action.payload as PhoneCallPayload).phoneCallId), eq(phoneCalls.userId, o.userId), eq(phoneCalls.status, 'awaiting_approval')))
      .returning({ id: phoneCalls.id });
    cancelled = row?.id ?? null;
  }
  const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, o.action.id)).limit(1);
  if (!card) return { envs: [], version, cancelled };
  const ops: PatchOp[] = [
    { op: 'replace', path: '/status', value: o.state },
    { op: 'replace', path: '/statusText', value: o.statusText },
    { op: 'replace', path: '/version', value: version },
    ...(o.wipe ? ([{ op: 'replace', path: '/rows', value: [] }] as PatchOp[]) : []),
  ];
  return { envs: [(await patchCardTx(tx, { userId: o.userId, cardId: card.id, ops })).env], version, cancelled };
}
