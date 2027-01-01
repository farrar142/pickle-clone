// 하루 사용량의 셈·창·상태(명세 21 §3). 셈은 `chargeUsage` 한 곳이고, 소진은 `usageStanding` 으로 본다.
import { and, count, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import { contacts, usageTickets, usageWindows, users, type Db, type DbExecutor } from '@pickle/db';
import { DEFAULT_TIME_ZONE, loadUsageSettings, nextUsageReset, USAGE_OVER_RATIO, type UsageResponse, type UsageSettings } from '@pickle/protocol';
import type { Redis } from 'ioredis';
import { isSuspended } from './suspension.js';
import { publishEvent } from './bus.js';

/** `exhausted` 는 새 일을 시작하지 않고, `over`(150%) 는 도는 작업도 멈춘다. */
export type UsageStanding = 'ok' | 'exhausted' | 'over';

/** 서버의 환경값. */
export const usageSettings = (): UsageSettings => loadUsageSettings(process.env);

const percentOf = (used: number, settings: UsageSettings): number => Math.min(100, Math.floor((used / settings.dailyUnits) * 100));

export function standingOf(used: number, settings: UsageSettings): UsageStanding {
  if (settings.dailyUnits === 0 || used < settings.dailyUnits) return 'ok';
  return used < settings.dailyUnits * USAGE_OVER_RATIO ? 'exhausted' : 'over';
}

/** 지금 창의 셈과 초기화 때. 창이 없거나 지났으면 0 과 다음 초기화 때다(창을 만들지 않는다). */
export async function readWindow(db: Db, userId: string, now: Date): Promise<{ used: number; resetAt: Date }> {
  const [row] = await db
    .select({ used: usageWindows.used, resetAt: usageWindows.resetAt, timezone: users.timezone })
    .from(users)
    .leftJoin(usageWindows, eq(usageWindows.userId, users.id))
    .where(eq(users.id, userId));
  if (row?.resetAt && row.resetAt > now) return { used: row.used!, resetAt: row.resetAt };
  return { used: 0, resetAt: nextUsageReset(now, row?.timezone ?? DEFAULT_TIME_ZONE, row?.resetAt ?? undefined) };
}

export async function usageStanding(db: Db, userId: string, now: Date = new Date(), settings: UsageSettings = usageSettings()): Promise<UsageStanding> {
  // 정지한 계정은 한도를 넘은 것처럼 아무 일도 새로 시작하지 않는다.
  if (await isSuspended(db, userId)) return 'over';
  if (settings.dailyUnits === 0) return 'ok';
  return standingOf((await readWindow(db, userId, now)).used, settings);
}

/** 서로 추가한 친구의 수. */
export async function mutualFriendCount(db: DbExecutor, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), sql`EXISTS (SELECT 1 FROM ${contacts} AS back WHERE back.user_id = ${contacts.peerUserId} AND back.peer_user_id = ${contacts.userId})`));
  return row!.n;
}

export async function readUsage(db: Db, userId: string, now: Date = new Date(), settings: UsageSettings = usageSettings()): Promise<UsageResponse> {
  const enabled = settings.dailyUnits > 0;
  const { used, resetAt } = await readWindow(db, userId, now);
  const [ticket] = await db.select({ n: count() }).from(usageTickets).where(and(eq(usageTickets.userId, userId), isNull(usageTickets.usedAt)));
  const [user] = await db.select({ auto: users.ticketAuto }).from(users).where(eq(users.id, userId));
  const [granted] = await db.select({ id: usageTickets.id }).from(usageTickets).where(and(eq(usageTickets.userId, userId), eq(usageTickets.reason, 'friends'))).limit(1);
  return {
    enabled,
    percent: enabled ? percentOf(used, settings) : 0,
    resetAt: resetAt.toISOString(),
    exhausted: standingOf(used, settings) !== 'ok',
    tickets: ticket!.n,
    auto: user?.auto ?? false,
    ...(enabled && !granted ? { friends: await mutualFriendCount(db, userId) } : {}),
  };
}

/** 모델에게 싣는 한 줄(명세 21 §3). 한도를 끈 서버는 싣지 않는다. */
export async function usagePromptLine(db: Db, userId: string, now: Date = new Date(), settings: UsageSettings = usageSettings()): Promise<string | undefined> {
  if (settings.dailyUnits === 0) return undefined;
  const { percent, resetAt, tickets } = await readUsage(db, userId, now, settings);
  const [user] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
  const at = new Intl.DateTimeFormat('ko-KR', { timeZone: user?.timezone ?? DEFAULT_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(resetAt));
  return `- 하루 사용량: 남은 비율 ${100 - percent}%, 초기화 ${at}, 티켓 ${tickets}장. 티켓 사용과 자동 사용은 「나의 피클」의 카드에서 한다(open_screen 이 있으면 usage). 썼다고 말하지 않는다.`;
}

export async function publishUsage(db: Db, redis: Redis, userId: string, now: Date = new Date(), settings: UsageSettings = usageSettings()): Promise<void> {
  await publishEvent(db, redis, userId, 'usage.changed', await readUsage(db, userId, now, settings));
}

const add = (db: Db, userId: string, units: number, now: Date) =>
  db
    .update(usageWindows)
    .set({ used: sql`${usageWindows.used} + ${units}` })
    .where(and(eq(usageWindows.userId, userId), gt(usageWindows.resetAt, now)))
    .returning({ used: usageWindows.used });

/** 지난 창을 닫고 새 창을 연다. 지난 창에 셈이 있었으면 true(초기화를 알린다). 다른 호출이 먼저 열었으면 아무것도 안 한다. */
async function openWindow(db: Db, userId: string, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [user] = await tx.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    if (!user) return false;
    const made = await tx.insert(usageWindows).values({ userId, resetAt: nextUsageReset(now, user.timezone) }).onConflictDoNothing().returning();
    if (made.length > 0) return false;
    const [w] = await tx.select().from(usageWindows).where(eq(usageWindows.userId, userId)).for('update');
    if (!w || w.resetAt > now) return false;
    await tx.update(usageWindows).set({ used: 0, resetAt: nextUsageReset(now, user.timezone, w.resetAt), skipNoticedAt: null }).where(eq(usageWindows.userId, userId));
    return w.used > 0;
  });
}

/** 에너지를 지금 창에 더한다. 비율(1%)이나 상태가 바뀌면 `usage.changed` 를 낸다. */
export async function chargeUsage(db: Db, redis: Redis, userId: string, units: number, now: Date = new Date(), settings: UsageSettings = usageSettings()): Promise<void> {
  if (settings.dailyUnits === 0 || units <= 0) return;
  let [row] = await add(db, userId, units, now);
  let reset = false;
  if (!row) {
    reset = await openWindow(db, userId, now);
    [row] = await add(db, userId, units, now);
  }
  // 지워진 계정.
  if (!row) return;
  const before = row.used - units;
  if (reset || percentOf(before, settings) !== percentOf(row.used, settings) || standingOf(before, settings) !== standingOf(row.used, settings)) {
    await publishUsage(db, redis, userId, now, settings);
  }
}

/** 새벽이 지난 창의 셈을 비우고 알린다. `resetAt` 은 두어 다음 셈이 앞 창에서 이어 잡는다. */
export async function sweepUsage(db: Db, redis: Redis, now: Date = new Date(), settings: UsageSettings = usageSettings()): Promise<void> {
  if (settings.dailyUnits === 0) return;
  const cleared = await db
    .update(usageWindows)
    .set({ used: 0, skipNoticedAt: null })
    .where(and(lte(usageWindows.resetAt, now), gt(usageWindows.used, 0)))
    .returning({ userId: usageWindows.userId });
  for (const { userId } of cleared) await publishUsage(db, redis, userId, now, settings);
}

/** 이번 창에서 「한도 때문에 건너뜀」을 처음 알리는 것이면 true. */
export async function claimSkipNotice(db: Db, userId: string, now: Date = new Date()): Promise<boolean> {
  // 정지한 계정에는 한도 때문이라고 말하지 않는다.
  if (await isSuspended(db, userId)) return false;
  const rows = await db
    .update(usageWindows)
    .set({ skipNoticedAt: now })
    .where(and(eq(usageWindows.userId, userId), isNull(usageWindows.skipNoticedAt)))
    .returning({ userId: usageWindows.userId });
  return rows.length > 0;
}

/** 전화 통수를 세기 시작하는 때: 그날의 시작과 티켓을 쓴 때 중 늦은 쪽. */
export async function phoneCountedSince(db: DbExecutor, userId: string, dayStart: Date): Promise<Date> {
  const [w] = await db.select({ at: usageWindows.phoneResetAt }).from(usageWindows).where(eq(usageWindows.userId, userId));
  return w?.at && w.at > dayStart ? w.at : dayStart;
}
