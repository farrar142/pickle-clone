// 사용량 티켓(명세 21 §3): 지급, 쓰기, 자동 사용.
import { and, asc, count, eq, gte, isNull, sql } from 'drizzle-orm';
import { phoneCalls, usageTickets, usageWindows, users, type Db, type DbExecutor } from '@pickle/db';
import {
  DEFAULT_TIME_ZONE,
  FRIEND_TICKETS,
  nextUsageReset,
  realPhoneDayStart,
  TICKET_AUTO_USED_TEXT,
  TICKET_FRIENDS_GOAL,
  TICKET_USED_TEXT,
  type TicketUseResult,
  type UsageSettings,
} from '@pickle/protocol';
import type { Redis } from 'ioredis';
import { isSuspended } from './suspension.js';
import { publishEnvelope } from './bus.js';
import { postMessageTx } from './messages.js';
import { phoneDayStart } from './phone.js';
import { mutualFriendCount, publishUsage, standingOf, usageSettings, usageStanding } from './usage.js';

/** 새로 준 것이 있으면 true. */
async function grant(tx: DbExecutor, userId: string, reason: 'onboarding' | 'friends', n: number): Promise<boolean> {
  const made = await tx
    .insert(usageTickets)
    .values(Array.from({ length: n }, (_, seq) => ({ userId, reason, seq })))
    .onConflictDoNothing()
    .returning({ id: usageTickets.id });
  return made.length > 0;
}

/** 온보딩을 마친 트랜잭션에서 부른다. */
export const grantOnboardingTicket = (tx: DbExecutor, userId: string): Promise<boolean> => grant(tx, userId, 'onboarding', 1);

/** 서로 추가가 맺어진 트랜잭션에서 부른다. 친구가 3명이 된 쪽에 티켓을 주고, 받은 사람을 돌려준다. */
export async function grantFriendTickets(tx: DbExecutor, userIds: readonly string[]): Promise<string[]> {
  const granted: string[] = [];
  for (const userId of [...userIds].sort()) {
    // 같은 사람의 친구가 동시에 늘면 서로의 행을 못 보고 둘 다 2명으로 셀 수 있다.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`friend-tickets:${userId}`}, 0))`);
    if ((await mutualFriendCount(tx, userId)) >= TICKET_FRIENDS_GOAL && (await grant(tx, userId, 'friends', FRIEND_TICKETS))) granted.push(userId);
  }
  return granted;
}

/** 오늘 센 전화(연습·실제). 티켓을 쓴 뒤의 것만 센다. */
async function phoneCallsToday(tx: DbExecutor, userId: string, timeZone: string, resetAt: Date | null, now: Date): Promise<number> {
  const since = (dayStart: Date) => (resetAt && resetAt > dayStart ? resetAt : dayStart);
  const counted = async (practice: boolean, from: Date) =>
    (await tx.select({ n: count() }).from(phoneCalls).where(and(eq(phoneCalls.userId, userId), eq(phoneCalls.practice, practice), gte(practice ? phoneCalls.calledAt : phoneCalls.dialedAt, from))))[0]!.n;
  return (await counted(true, since(phoneDayStart(now, timeZone)))) + (await counted(false, since(realPhoneDayStart(now))));
}

/**
 * 티켓 한 장을 쓴다. 창 행을 잠그고 상태를 다시 보므로 함께 눌러도 한 장이다. 같은 `key` 는 한 번만 쓴다.
 * `auto` 는 소진일 때만 쓴다. `have` 는 누른 화면이 본 장수다: 그보다 적으면 다른 기기가 이미 쓴 것이라 더 쓰지 않는다.
 */
export async function useTicket(
  db: Db,
  redis: Redis,
  userId: string,
  o: { key: string; auto?: boolean; have?: number; now?: Date },
  settings: UsageSettings = usageSettings(),
): Promise<TicketUseResult> {
  if (settings.dailyUnits === 0) return 'disabled';
  const now = o.now ?? new Date();
  const done = await db.transaction(async (tx) => {
    const [user] = await tx.select({ timezone: users.timezone, auto: users.ticketAuto }).from(users).where(eq(users.id, userId));
    if (!user) return { result: 'disabled' as const };
    const timeZone = user.timezone ?? DEFAULT_TIME_ZONE;
    await tx.insert(usageWindows).values({ userId, resetAt: nextUsageReset(now, timeZone) }).onConflictDoNothing();
    const [w] = await tx.select().from(usageWindows).where(eq(usageWindows.userId, userId)).for('update');
    const [same] = await tx.select({ id: usageTickets.id }).from(usageTickets).where(and(eq(usageTickets.userId, userId), eq(usageTickets.useKey, o.key)));
    if (same) return { result: 'used' as const };
    if (o.have !== undefined) {
      const [left] = await tx.select({ n: count() }).from(usageTickets).where(and(eq(usageTickets.userId, userId), eq(usageTickets.kind, 'full'), isNull(usageTickets.usedAt)));
      if (left!.n < o.have) return { result: 'used' as const };
    }
    const open = w!.resetAt > now;
    const used = open ? w!.used : 0;
    if (o.auto) {
      if (!user.auto || standingOf(used, settings) === 'ok') return { result: 'unused' as const };
    } else if (used === 0 && (await phoneCallsToday(tx, userId, timeZone, w!.phoneResetAt, now)) === 0) {
      return { result: 'unused' as const };
    }
    const [ticket] = await tx
      .select({ id: usageTickets.id })
      .from(usageTickets)
      .where(and(eq(usageTickets.userId, userId), eq(usageTickets.kind, 'full'), isNull(usageTickets.usedAt)))
      .orderBy(asc(usageTickets.createdAt), asc(usageTickets.seq), asc(usageTickets.id))
      .limit(1);
    if (!ticket) return { result: 'no_ticket' as const };
    await tx.update(usageTickets).set({ usedAt: now, useKey: o.key }).where(eq(usageTickets.id, ticket.id));
    await tx
      .update(usageWindows)
      .set({ used: 0, resetAt: open ? w!.resetAt : nextUsageReset(now, timeZone, w!.resetAt), phoneResetAt: now, skipNoticedAt: null })
      .where(eq(usageWindows.userId, userId));
    const told = await postMessageTx(tx, { userId, role: 'pickle', kind: 'text', body: { text: o.auto ? TICKET_AUTO_USED_TEXT : TICKET_USED_TEXT }, clientId: `ticket:${ticket.id}` });
    return { result: 'used' as const, env: told.env };
  });
  if ('env' in done && done.env) {
    await publishEnvelope(redis, userId, done.env);
    await publishUsage(db, redis, userId, now, settings);
  }
  return done.result;
}

/**
 * 사용자가 시작한 일의 앞에서 부른다. 새 일을 할 수 있으면 true.
 * 소진이고 「티켓 자동 사용」을 켰으면 한 장을 쓴다. 예약·자동화는 부르지 않는다.
 */
export async function ensureUsage(db: Db, redis: Redis, userId: string, now: Date = new Date(), settings: UsageSettings = usageSettings()): Promise<boolean> {
  // 정지한 계정의 티켓은 쓰지 않는다.
  if (await isSuspended(db, userId)) return false;
  if ((await usageStanding(db, userId, now, settings)) === 'ok') return true;
  if ((await useTicket(db, redis, userId, { key: `auto:${crypto.randomUUID()}`, auto: true, now }, settings)) === 'used') return true;
  // 함께 시작한 다른 일이 먼저 썼을 수 있다.
  return (await usageStanding(db, userId, now, settings)) === 'ok';
}
