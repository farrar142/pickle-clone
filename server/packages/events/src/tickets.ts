// 사용량 티켓(명세 21 §3): 지급, 쓰기, 자동 사용.
import { and, asc, count, eq, gte, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { invites, phoneCalls, reviewSubmissions, ticketPurchases, usageTickets, usageWindows, users, type Db, type DbExecutor } from '@pickle/db';
import {
  DEFAULT_TIME_ZONE,
  FRIEND_TICKETS,
  HALF_TICKET_AUTO_USED_TEXT,
  HALF_TICKET_USED_TEXT,
  REVIEW_TICKETS,
  nextUsageReset,
  phoneDayStart,
  TICKET_AUTO_USED_TEXT,
  TICKET_FRIENDS_GOAL,
  TICKET_USED_TEXT,
  type TicketKind,
  type TicketPurchaseResponse,
  type TicketUseResult,
  type UsageSettings,
} from '@pickle/protocol';
import type { Redis } from 'ioredis';
import { isSuspended } from './suspended.js';
import { publishEnvelope } from './bus.js';
import { postMessageTx } from './messages.js';
import { mutualFriendCount, publishUsage, standingOf, usageNow, usageSettings, usageStanding } from './usage.js';

type TicketRow = typeof usageTickets.$inferInsert;

/** 새로 준 것이 있으면 true. 같은 이유·출처로는 한 번만 준다. */
async function grant(tx: DbExecutor, userId: string, reason: TicketRow['reason'], n: number, source = '', kind: TicketKind = 'full'): Promise<boolean> {
  const made = await tx
    .insert(usageTickets)
    .values(Array.from({ length: n }, (_, seq) => ({ userId, reason, seq, source, kind })))
    .onConflictDoNothing()
    .returning({ id: usageTickets.id });
  return made.length > 0;
}

/** 온보딩을 마친 트랜잭션에서 부른다. 초대 링크로 왔으면 초대한 사람과 함께 한 장씩 더 받는다. 초대한 사람이 새로 받았으면 그 사람의 id 를 돌려준다. */
export async function grantOnboardingTicket(tx: DbExecutor, userId: string): Promise<string | null> {
  await grant(tx, userId, 'onboarding', 1);
  const [invite] = await tx.select({ id: invites.id, inviter: invites.inviterUserId }).from(invites).where(and(eq(invites.usedBy, userId), isNotNull(invites.inviterUserId))).limit(1);
  if (!invite?.inviter || invite.inviter === userId) return null;
  await grant(tx, userId, 'invite', 1, invite.id);
  return (await grant(tx, invite.inviter, 'invite', 1, invite.id)) ? invite.inviter : null;
}

/** 알림 job 을 맡기는 큐(`@pickle/queues` 의 notice). */
export interface InviteNoticeQueue {
  add(name: 'friend', job: { kind: 'friend'; what: 'invite'; userId: string; peerId: string }): Promise<unknown>;
}

/**
 * 초대받은 사람의 가입이 커밋된 뒤에 부른다. 초대한 사람의 화면을 새로 고치고 알림을 맡긴다.
 * 여기서 실패해도 가입은 끝난 것이라 던지지 않는다.
 */
export async function tellInviter(db: Db, redis: Redis, queue: InviteNoticeQueue | undefined, inviterId: string, joinedId: string): Promise<void> {
  if ((await usageSettings(db)).dailyUnits === 0) return;
  await Promise.all([publishUsage(db, redis, inviterId), queue?.add('friend', { kind: 'friend', what: 'invite', userId: inviterId, peerId: joinedId })]).catch((e: unknown) =>
    console.error(JSON.stringify({ event: 'invite_notice_failed', error: (e as Error).name })),
  );
}

/** 기간 행사 중이면 한 번 준다. */
export async function grantEventTickets(db: Db, userId: string, now: Date, given?: UsageSettings): Promise<void> {
  const settings = given ?? (await usageSettings(db));
  const event = settings.event;
  if (settings.dailyUnits === 0 || !event || now < event.from || now >= event.until) return;
  await grant(db, userId, 'event', event.tickets, event.id);
}

/** 후기 링크를 낸다. 검토 중이거나 이미 받았으면 false. */
export async function submitReview(db: Db, userId: string, url: string): Promise<boolean> {
  const made = await db.insert(reviewSubmissions).values({ userId, url }).onConflictDoNothing().returning({ id: reviewSubmissions.id });
  return made.length > 0;
}

/** 검토를 기다리는 후기, 먼저 낸 순. */
export const pendingReviews = (db: Db) =>
  db
    .select({ id: reviewSubmissions.id, userId: reviewSubmissions.userId, name: users.name, url: reviewSubmissions.url, createdAt: reviewSubmissions.createdAt })
    .from(reviewSubmissions)
    .innerJoin(users, eq(users.id, reviewSubmissions.userId))
    .where(eq(reviewSubmissions.status, 'pending'))
    .orderBy(asc(reviewSubmissions.createdAt), asc(reviewSubmissions.id));

/** 운영자의 검토. 검토 중인 것이 아니면 false. */
export async function decideReview(db: Db, redis: Redis, id: string, grantIt: boolean, now: Date = new Date(), settings?: UsageSettings): Promise<boolean> {
  const userId = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(reviewSubmissions)
      .set({ status: grantIt ? 'granted' : 'rejected', decidedAt: now })
      .where(and(eq(reviewSubmissions.id, id), eq(reviewSubmissions.status, 'pending')))
      .returning({ userId: reviewSubmissions.userId });
    if (row && grantIt) await grant(tx, row.userId, 'review', REVIEW_TICKETS, id);
    return row?.userId;
  });
  if (userId) await publishUsage(db, redis, userId, now, settings);
  return userId !== undefined;
}

/** 같은 `key` 로 다시 오면 처음 만든 주문을 돌려준다. */
export async function createPurchase(db: Db, userId: string, kind: TicketKind, price: number, key: string | null = null): Promise<{ id: string; kind: TicketKind; status: 'pending' | 'paid' | 'refunded' }> {
  const columns = { id: ticketPurchases.id, kind: ticketPurchases.kind, status: ticketPurchases.status };
  const [made] = await db.insert(ticketPurchases).values({ userId, kind, price, key }).onConflictDoNothing().returning(columns);
  if (made) return made;
  const [same] = await db.select(columns).from(ticketPurchases).where(and(eq(ticketPurchases.userId, userId), eq(ticketPurchases.key, key!)));
  return same!;
}

/** 스토어에 확인한 앱 안 구매(`StorePurchase`). */
export interface ConfirmedPurchase {
  store: 'play' | 'appstore';
  ref: string;
  orderId: string | null;
  kind: TicketKind | null;
  state: 'paid' | 'refunded' | 'pending';
}

/**
 * 스토어에 확인한 구매를 주문에 이어 반영한다. 영수증 확인과 알림이 몇 번 와도 스토어의 결제 하나는 한 번만 센다.
 * 다른 계정(또는 지운 계정)의 주문이면 그 주문에 반영하고 `mine` 을 false 로 답한다. `buyer` 가 없으면 알림이다. 이을 주문이 없으면 null.
 */
export async function settleStorePurchase(db: Db, redis: Redis, bought: ConfirmedPurchase, buyer: string | null, prices: Record<TicketKind, number>, now: Date = new Date()): Promise<{ status: 'paid' | 'refunded' | 'pending'; mine: boolean } | null> {
  const columns = { id: ticketPurchases.id, userId: ticketPurchases.userId, kind: ticketPurchases.kind };
  const ofRef = async () => (await db.select(columns).from(ticketPurchases).where(and(eq(ticketPurchases.store, bought.store), eq(ticketPurchases.storeRef, bought.ref))))[0];
  let row = await ofRef();
  if (!row) {
    if (!bought.orderId || !/^[0-9a-f-]{36}$/i.test(bought.orderId)) return null;
    const [order] = await db.select(columns).from(ticketPurchases).where(eq(ticketPurchases.id, bought.orderId));
    if (!order) return null;
    const kind = bought.kind ?? order.kind;
    const claimed = { store: bought.store, storeRef: bought.ref, kind, price: prices[kind] };
    [row] = await db.update(ticketPurchases).set(claimed).where(and(eq(ticketPurchases.id, order.id), isNull(ticketPurchases.storeRef))).returning(columns);
    // 그 주문에 이미 다른 결제가 이어졌으면 돈을 또 낸 것이라 주문을 하나 더 만든다.
    if (!row) await db.insert(ticketPurchases).values({ userId: order.userId, ...claimed }).onConflictDoNothing();
    row ??= await ofRef();
    if (!row) return null;
  }
  const mine = !buyer || row.userId === buyer;
  const status = bought.state === 'pending' ? 'pending' : await settlePurchase(db, redis, row.id, bought.state, now);
  return status && { status, mine };
}

/**
 * 스토어가 알린 결제(`paid`)·환불(`refunded`)을 반영한다. 같은 알림이 다시 와도 한 장이다.
 * 환불하면 그 구매의 안 쓴 티켓을 지운다. 환불이 먼저 온 주문은 결제가 뒤에 와도 주지 않는다.
 */
export async function settlePurchase(db: Db, redis: Redis, orderId: string, type: 'paid' | 'refunded', now: Date = new Date(), settings?: UsageSettings): Promise<TicketPurchaseResponse['status'] | null> {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return null;
  const done = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(ticketPurchases)
      .set({ status: type })
      .where(and(eq(ticketPurchases.id, orderId), type === 'paid' ? eq(ticketPurchases.status, 'pending') : ne(ticketPurchases.status, 'refunded')))
      .returning({ userId: ticketPurchases.userId, kind: ticketPurchases.kind });
    if (!row) {
      const [same] = await tx.select({ status: ticketPurchases.status }).from(ticketPurchases).where(eq(ticketPurchases.id, orderId));
      return { status: same?.status ?? null };
    }
    // 계정을 지운 구매는 기록만 바꾼다. 티켓은 계정과 함께 지워졌다.
    if (!row.userId) return { status: type };
    if (type === 'paid') await grant(tx, row.userId, 'purchase', 1, orderId, row.kind);
    else await tx.delete(usageTickets).where(and(eq(usageTickets.userId, row.userId), eq(usageTickets.reason, 'purchase'), eq(usageTickets.source, orderId), isNull(usageTickets.usedAt)));
    return { status: type, userId: row.userId };
  });
  if (done.userId) await publishUsage(db, redis, done.userId, now, settings);
  return done.status;
}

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

/** 오늘 센 전화(연습·실제)의 시각, 오래된 것부터. 티켓을 쓴 뒤의 것만 센다. */
async function phoneCallsToday(tx: DbExecutor, userId: string, resetAt: Date | null, now: Date): Promise<number[]> {
  const dayStart = phoneDayStart(now);
  const from = resetAt && resetAt > dayStart ? resetAt : dayStart;
  const times: number[] = [];
  for (const practice of [true, false]) {
    const column = practice ? phoneCalls.calledAt : phoneCalls.dialedAt;
    const rows = await tx.select({ at: column }).from(phoneCalls).where(and(eq(phoneCalls.userId, userId), eq(phoneCalls.practice, practice), gte(column, from)));
    times.push(...rows.map((r) => r.at!.getTime()));
  }
  return times.sort((a, b) => a - b);
}

/** 사용량 창을 만들어 잠근다. 셈을 되돌리는 것(티켓, 관리자 초기화)은 이 잠금 안에서 한다. */
async function lockWindow(tx: DbExecutor, userId: string, timeZone: string, now: Date): Promise<typeof usageWindows.$inferSelect> {
  await tx.insert(usageWindows).values({ userId, resetAt: nextUsageReset(now, timeZone) }).onConflictDoNothing();
  const [w] = await tx.select().from(usageWindows).where(eq(usageWindows.userId, userId)).for('update');
  return w!;
}

/** 잠근 창의 셈을 `used` 로 되돌린다. 지난 창이면 새 창으로 넘긴다. `phoneResetAt` 을 주면 전화 통수를 그때부터 센다. */
async function restoreWindow(tx: DbExecutor, w: typeof usageWindows.$inferSelect, o: { timeZone: string; now: Date; used: number; phoneResetAt?: Date }): Promise<void> {
  await tx
    .update(usageWindows)
    .set({ used: o.used, resetAt: w.resetAt > o.now ? w.resetAt : nextUsageReset(o.now, o.timeZone, w.resetAt), ...(o.phoneResetAt ? { phoneResetAt: o.phoneResetAt } : {}), skipNoticedAt: null })
    .where(eq(usageWindows.userId, w.userId));
}

/** 관리자가 한 일의 기록처럼 일과 함께 남아야 하는 것. */
type AlsoInTx = (tx: DbExecutor) => Promise<void>;

/**
 * 관리자의 바로 초기화(명세 24). 전체 티켓을 쓴 것처럼 오늘 사용량과 전화 통수를 0 으로 하되 티켓은 줄지 않고 알리는 말도 없다.
 * 주·월·년 한도에 닿아 있어도 한다. 한도를 끈 서버이거나 없는 사용자면 false.
 */
export async function resetUsage(db: Db, redis: Redis, userId: string, o: { now: Date; record?: AlsoInTx }, given?: UsageSettings): Promise<boolean> {
  const settings = given ?? (await usageSettings(db));
  if (settings.dailyUnits === 0) return false;
  const done = await db.transaction(async (tx) => {
    const [user] = await tx.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    if (!user) return false;
    const w = await lockWindow(tx, userId, user.timezone, o.now);
    await restoreWindow(tx, w, { timeZone: user.timezone, now: o.now, used: 0, phoneResetAt: o.now });
    await o.record?.(tx);
    return true;
  });
  if (done) await publishUsage(db, redis, userId, o.now, settings);
  return done;
}

/**
 * 관리자가 티켓을 준다(명세 24). 같은 `key`·종류·장수의 요청은 함께 와도 한 번만 준다(표의 유일 색인).
 * 이번에 새로 줬으면 true. 한도를 끈 서버면 주지 않는다.
 */
export async function grantAdminTickets(db: Db, redis: Redis, userId: string, o: { key: string; kind: TicketKind; n: number; now: Date; record?: AlsoInTx }, given?: UsageSettings): Promise<boolean> {
  const settings = given ?? (await usageSettings(db));
  if (settings.dailyUnits === 0) return false;
  const made = await db.transaction(async (tx) => {
    if (!(await grant(tx, userId, 'admin', o.n, `${o.key}:${o.kind}:${o.n}`, o.kind))) return false;
    await o.record?.(tx);
    return true;
  });
  if (made) await publishUsage(db, redis, userId, o.now, settings);
  return made;
}

/**
 * 티켓 한 장을 쓴다. 전체는 사용량과 전화 통수를 0 으로, 절반은 하루 양의 절반과 전화 통수의 절반(올림)을 되돌린다.
 * 창 행을 잠그고 상태를 다시 보므로 함께 눌러도 한 장이다. 같은 `key` 는 한 번만 쓴다.
 * `auto` 는 소진일 때만 쓰고, 전체가 없으면 풀리는 경우에만 절반을 쓴다.
 * `have` 는 누른 화면이 본 장수다: 그보다 적으면 다른 기기가 이미 쓴 것이라 더 쓰지 않는다.
 */
export async function useTicket(
  db: Db,
  redis: Redis,
  userId: string,
  o: { key: string; kind?: TicketKind; auto?: boolean; have?: number; now?: Date },
  given?: UsageSettings,
): Promise<TicketUseResult> {
  const settings = given ?? (await usageSettings(db));
  if (settings.dailyUnits === 0) return 'disabled';
  const now = o.now ?? new Date();
  const half = Math.floor(settings.dailyUnits / 2);
  const done = await db.transaction(async (tx) => {
    const [user] = await tx.select({ timezone: users.timezone, auto: users.ticketAuto }).from(users).where(eq(users.id, userId));
    if (!user) return { result: 'disabled' as const };
    const timeZone = user.timezone ?? DEFAULT_TIME_ZONE;
    const w = await lockWindow(tx, userId, timeZone, now);
    const [same] = await tx.select({ id: usageTickets.id }).from(usageTickets).where(and(eq(usageTickets.userId, userId), eq(usageTickets.useKey, o.key)));
    if (same) return { result: 'used' as const };
    const unused = (kind: TicketKind) => and(eq(usageTickets.userId, userId), eq(usageTickets.kind, kind), isNull(usageTickets.usedAt));
    const oldest = async (kind: TicketKind) =>
      (await tx.select({ id: usageTickets.id }).from(usageTickets).where(unused(kind)).orderBy(asc(usageTickets.createdAt), asc(usageTickets.seq), asc(usageTickets.id)).limit(1))[0];
    const asked = o.kind ?? 'full';
    if (o.have !== undefined) {
      const [left] = await tx.select({ n: count() }).from(usageTickets).where(unused(asked));
      if (left!.n < o.have) return { result: 'used' as const };
    }
    const used = w.resetAt > now ? w.used : 0;
    const calls = await phoneCallsToday(tx, userId, w.phoneResetAt, now);
    // 주·월·년 한도는 티켓으로 풀리지 않으니, 닿은 동안에는 쓰지 않고 둔다.
    if ((await usageNow(tx as Db, userId, now, settings)).period) return { result: 'unused' as const };
    let kind = asked;
    if (o.auto) {
      if (!user.auto || standingOf(used, settings) === 'ok') return { result: 'unused' as const };
      if (!(await oldest('full')) && standingOf(used - half, settings) === 'ok') kind = 'half';
    } else if (used === 0 && calls.length === 0) {
      return { result: 'unused' as const };
    }
    const ticket = await oldest(kind);
    if (!ticket) return { result: 'no_ticket' as const };
    await tx.update(usageTickets).set({ usedAt: now, useKey: o.key }).where(eq(usageTickets.id, ticket.id));
    const restored = calls[Math.ceil(calls.length / 2) - 1];
    await restoreWindow(tx, w, {
      timeZone,
      now,
      ...(kind === 'full' ? { used: 0, phoneResetAt: now } : { used: Math.max(0, used - half), ...(restored === undefined ? {} : { phoneResetAt: new Date(restored + 1) }) }),
    });
    const text = kind === 'full' ? (o.auto ? TICKET_AUTO_USED_TEXT : TICKET_USED_TEXT) : o.auto ? HALF_TICKET_AUTO_USED_TEXT : HALF_TICKET_USED_TEXT;
    const told = await postMessageTx(tx, { userId, role: 'pickle', kind: 'text', body: { text }, clientId: `ticket:${ticket.id}` });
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
export async function ensureUsage(db: Db, redis: Redis, userId: string, now: Date = new Date(), settings?: UsageSettings): Promise<boolean> {
  // 정지한 계정의 티켓은 쓰지 않는다.
  if (await isSuspended(db, userId)) return false;
  if ((await usageStanding(db, userId, now, settings)) === 'ok') return true;
  if ((await useTicket(db, redis, userId, { key: `auto:${crypto.randomUUID()}`, auto: true, now }, settings)) === 'used') return true;
  // 함께 시작한 다른 일이 먼저 썼을 수 있다.
  return (await usageStanding(db, userId, now, settings)) === 'ok';
}
