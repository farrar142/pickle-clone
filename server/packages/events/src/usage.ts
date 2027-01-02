// 하루 사용량의 셈·창·상태(명세 21 §3). 셈은 `chargeUsage` 한 곳이고, 소진은 `usageStanding` 으로 본다.
import { and, count, desc, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import { contacts, reviewSubmissions, usagePeriods, usageTickets, usageCharges, usageWindows, users, type Db, type DbExecutor } from '@pickle/db';
import { DEFAULT_TIME_ZONE, usageLimitText, loadUsageSettings, nextPeriodReset, nextUsageReset, USAGE_OVER_RATIO, USAGE_PERIODS, type UsagePeriod, type UsageResponse, type UsageSettings } from '@pickle/protocol';
import type { Redis } from 'ioredis';
import { savedLimits } from './limits.js';
import { isSuspended } from './suspended.js';
import { publishEvent } from './bus.js';

/** `exhausted` 는 새 일을 시작하지 않고, `over`(150%) 는 도는 작업도 멈춘다. */
export type UsageStanding = 'ok' | 'exhausted' | 'over';

/**
 * 지금의 사용량 설정: 환경값 위에 저장한 한도(명세 24)를 덮는다.
 * 아래 함수들은 `settings` 를 주지 않으면 이것을 읽으므로 트랜잭션 밖의 `Db` 를 받는다.
 */
export async function usageSettings(db: DbExecutor, env: Record<string, string | undefined> = process.env): Promise<UsageSettings> {
  const settings = loadUsageSettings(env);
  const saved = await savedLimits(db);
  // 저장한 「제한 없음」(null)은 0, 저장한 적 없으면 환경값.
  const period = (stored: number | null | undefined, fromEnv = 0): number => (stored === undefined ? fromEnv : (stored ?? 0));
  return {
    ...settings,
    dailyUnits: saved.usageDailyUnits ?? settings.dailyUnits,
    periodUnits: {
      week: period(saved.usageWeeklyUnits, settings.periodUnits?.week),
      month: period(saved.usageMonthlyUnits, settings.periodUnits?.month),
      year: period(saved.usageYearlyUnits, settings.periodUnits?.year),
    },
  };
}

/** 하루 사용량의 비율(0–100). 한도를 켠 설정에만 쓴다. */
export const percentOf = (used: number, settings: UsageSettings): number => Math.min(100, Math.floor((used / settings.dailyUnits) * 100));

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

/** 설정에 값이 있는 주·월·년 한도. */
const periodLimits = (settings: UsageSettings): [UsagePeriod, number][] =>
  USAGE_PERIODS.flatMap((period) => {
    const limit = settings.periodUnits?.[period] ?? 0;
    return limit > 0 ? [[period, limit] as [UsagePeriod, number]] : [];
  });

export interface UsageNow {
  standing: UsageStanding;
  /** 가장 먼저 닿는 한도까지 남은 양. 한도를 끄면 Infinity. */
  remaining: number;
  /** 소진이면 다시 쓸 수 있는 때, 아니면 하루 창의 초기화 때. */
  resetAt: Date;
  /** 주·월·년 한도에 닿았으면 그 기간. */
  period?: UsagePeriod;
  /** 남은 양을 주·월·년 한도가 정한다. 티켓은 그 한도를 풀지 않는다. */
  periodBound?: true;
  /** 하루 창의 셈. */
  used: number;
}

const WORSE: Record<UsageStanding, number> = { ok: 0, exhausted: 1, over: 2 };

/** 하루와 주·월·년 한도를 함께 본 지금의 상태. */
export async function usageNow(db: Db, userId: string, now: Date = new Date(), given?: UsageSettings): Promise<UsageNow> {
  const settings = given ?? (await usageSettings(db));
  const daily = await readWindow(db, userId, now);
  if (settings.dailyUnits === 0) return { ...daily, standing: 'ok', remaining: Infinity };
  const out: UsageNow = { ...daily, standing: standingOf(daily.used, settings), remaining: Math.max(0, settings.dailyUnits - daily.used) };
  const limits = periodLimits(settings);
  if (limits.length === 0) return out;
  const rows = await db.select().from(usagePeriods).where(and(eq(usagePeriods.userId, userId), gt(usagePeriods.resetAt, now)));
  const dailyLeft = out.remaining;
  let blockedUntil = out.standing === 'ok' ? 0 : daily.resetAt.getTime();
  for (const [period, limit] of limits) {
    const row = rows.find((r) => r.period === period);
    const left = Math.max(0, limit - (row?.used ?? 0));
    if (left <= dailyLeft) out.periodBound = true;
    out.remaining = Math.min(out.remaining, left);
    if (!row) continue;
    const standing = standingOf(row.used, { ...settings, dailyUnits: limit });
    if (standing === 'ok') continue;
    if (WORSE[standing] > WORSE[out.standing]) out.standing = standing;
    // 하루와 같은 때에 풀려도 기간 한도가 닿은 것이다(주·달·해의 마지막 날).
    if (row.resetAt.getTime() >= blockedUntil) {
      blockedUntil = row.resetAt.getTime();
      out.resetAt = row.resetAt;
      out.period = period;
    }
  }
  return out;
}

/** 닿은 주·월·년 한도와 각각의 초기화 때. */
export async function reachedPeriods(db: Db, userId: string, now: Date = new Date(), given?: UsageSettings): Promise<{ period: UsagePeriod; resetAt: Date }[]> {
  const settings = given ?? (await usageSettings(db));
  if (settings.dailyUnits === 0) return [];
  const rows = await db.select().from(usagePeriods).where(and(eq(usagePeriods.userId, userId), gt(usagePeriods.resetAt, now)));
  return periodLimits(settings).flatMap(([period, limit]) => {
    const row = rows.find((r) => r.period === period);
    return row && standingOf(row.used, { ...settings, dailyUnits: limit }) !== 'ok' ? [{ period, resetAt: row.resetAt }] : [];
  });
}

/** 주·월·년 한도가 닿아 멈출 때 할 말. 하루 한도면 null(자리마다 정한 말을 한다). */
export async function periodStopText(db: Db, userId: string, now: Date = new Date(), settings?: UsageSettings): Promise<string | null> {
  const { period, resetAt } = await usageNow(db, userId, now, settings);
  return period ? usageLimitText(resetAt, now, period) : null;
}

export async function usageStanding(db: Db, userId: string, now: Date = new Date(), given?: UsageSettings): Promise<UsageStanding> {
  // 정지한 계정은 한도를 넘은 것처럼 아무 일도 새로 시작하지 않는다.
  if (await isSuspended(db, userId)) return 'over';
  const settings = given ?? (await usageSettings(db));
  if (settings.dailyUnits === 0) return 'ok';
  return (await usageNow(db, userId, now, settings)).standing;
}

/** 서로 추가한 친구의 수. */
export async function mutualFriendCount(db: DbExecutor, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), sql`EXISTS (SELECT 1 FROM ${contacts} AS back WHERE back.user_id = ${contacts.peerUserId} AND back.peer_user_id = ${contacts.userId})`));
  return row!.n;
}

/** 티켓이 자동으로 이어 줄 수 있다. 기간 한도는 티켓으로 풀리지 않는다. */
export const resumesByTicket = (u: Pick<UsageResponse, 'period' | 'auto' | 'tickets' | 'halfTickets'>): boolean => !u.period && u.auto && (u.tickets > 0 || (u.halfTickets ?? 0) > 0);

export async function readUsage(db: Db, userId: string, now: Date = new Date(), given?: UsageSettings): Promise<UsageResponse> {
  const settings = given ?? (await usageSettings(db));
  const enabled = settings.dailyUnits > 0;
  const { used, resetAt, period, standing } = await usageNow(db, userId, now, settings);
  const unused = await db.select({ kind: usageTickets.kind, n: count() }).from(usageTickets).where(and(eq(usageTickets.userId, userId), isNull(usageTickets.usedAt))).groupBy(usageTickets.kind);
  const have = (kind: 'full' | 'half') => unused.find((t) => t.kind === kind)?.n ?? 0;
  const [user] = await db.select({ auto: users.ticketAuto }).from(users).where(eq(users.id, userId));
  const [granted] = await db.select({ id: usageTickets.id }).from(usageTickets).where(and(eq(usageTickets.userId, userId), eq(usageTickets.reason, 'friends'))).limit(1);
  const [review] = await db.select({ status: reviewSubmissions.status }).from(reviewSubmissions).where(eq(reviewSubmissions.userId, userId)).orderBy(desc(reviewSubmissions.createdAt)).limit(1);
  // 절반 티켓만 남아 시작할 때 자동으로 풀리면 소진으로 답하지 않는다. 절반 티켓을 모르는 앱도 입력을 막지 않는다.
  const halfResumes = !period && (user?.auto ?? false) && have('full') === 0 && have('half') > 0 && used - Math.floor(settings.dailyUnits / 2) < settings.dailyUnits;
  return {
    enabled,
    percent: enabled ? percentOf(used, settings) : 0,
    resetAt: resetAt.toISOString(),
    exhausted: standing !== 'ok' && !halfResumes,
    tickets: have('full'),
    halfTickets: have('half'),
    auto: user?.auto ?? false,
    ...(period ? { period } : {}),
    ...(review ? { review: review.status } : {}),
    ...(enabled && !granted ? { friends: await mutualFriendCount(db, userId) } : {}),
  };
}

/** 모델에게 싣는 한 줄(명세 21 §3). 한도를 끈 서버는 싣지 않는다. */
export async function usagePromptLine(db: Db, userId: string, now: Date = new Date(), given?: UsageSettings): Promise<string | undefined> {
  const settings = given ?? (await usageSettings(db));
  if (settings.dailyUnits === 0) return undefined;
  const { percent, resetAt, tickets, halfTickets, period } = await readUsage(db, userId, now, settings);
  const [user] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
  const at = new Intl.DateTimeFormat('ko-KR', { timeZone: user?.timezone ?? DEFAULT_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(resetAt));
  const held = `티켓 ${tickets}장${halfTickets ? `, 절반 티켓 ${halfTickets}장` : ''}`;
  const blocked = period ? ` ${{ week: '주간', month: '월간', year: '연간' }[period]} 한도에 닿았고 티켓으로 풀리지 않는다.` : '';
  return `- 하루 사용량: 남은 비율 ${100 - percent}%, 초기화 ${at}, ${held}.${blocked} 티켓 사용과 자동 사용은 「나의 피클」의 카드에서 한다(open_screen 이 있으면 usage). 썼다고 말하지 않는다.`;
}

export async function publishUsage(db: Db, redis: Redis, userId: string, now: Date = new Date(), settings?: UsageSettings): Promise<void> {
  await publishEvent(db, redis, userId, 'usage.changed', await readUsage(db, userId, now, settings));
}

const add = (db: DbExecutor, userId: string, units: number, now: Date) =>
  db
    .update(usageWindows)
    .set({ used: sql`${usageWindows.used} + ${units}` })
    .where(and(eq(usageWindows.userId, userId), gt(usageWindows.resetAt, now)))
    .returning({ used: usageWindows.used });

/** 지난 창을 닫고 새 창을 연다. 지난 창에 셈이 있었으면 true(초기화를 알린다). 다른 호출이 먼저 열었으면 아무것도 안 한다. */
async function openWindow(db: DbExecutor, userId: string, now: Date): Promise<boolean> {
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

/** 주·월·년의 셈에 더한다. 지난 기간의 행은 새 기간으로 넘긴다. 어느 한도에 새로 닿으면 true. */
async function chargePeriods(db: DbExecutor, userId: string, units: number, now: Date, settings: UsageSettings): Promise<boolean> {
  const limits = periodLimits(settings);
  if (limits.length === 0) return false;
  const [user] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
  if (!user) return false;
  let crossed = false;
  for (const [period, limit] of limits) {
    const resetAt = nextPeriodReset(now, user.timezone ?? DEFAULT_TIME_ZONE, period);
    const stale = sql`${usagePeriods.resetAt} <= ${now.toISOString()}::timestamptz`;
    const [row] = await db
      .insert(usagePeriods)
      .values({ userId, period, used: units, resetAt })
      .onConflictDoUpdate({
        target: [usagePeriods.userId, usagePeriods.period],
        set: { used: sql`CASE WHEN ${stale} THEN ${units} ELSE ${usagePeriods.used} + ${units} END`, resetAt: sql`CASE WHEN ${stale} THEN ${resetAt.toISOString()}::timestamptz ELSE ${usagePeriods.resetAt} END` },
      })
      .returning({ used: usagePeriods.used });
    const at = { ...settings, dailyUnits: limit };
    if (standingOf(row!.used - units, at) !== standingOf(row!.used, at)) crossed = true;
  }
  return crossed;
}

/**
 * 에너지를 지금 창과 기간에 한 트랜잭션으로 더한다. 비율(1%)이나 상태가 바뀌면 `usage.changed` 를 낸다.
 * `key` 가 있으면 그 값의 셈은 한 번만이다(다시 불러도 안전하다).
 */
export async function chargeUsage(db: Db, redis: Redis, userId: string, units: number, now: Date = new Date(), given?: UsageSettings, key?: string): Promise<void> {
  const settings = given ?? (await usageSettings(db));
  if (settings.dailyUnits === 0 || units <= 0) return;
  const changed = await db.transaction(async (tx) => {
    if (key && (await tx.insert(usageCharges).values({ userId, key }).onConflictDoNothing().returning({ key: usageCharges.key })).length === 0) return false;
    const crossed = await chargePeriods(tx, userId, units, now, settings);
    let [row] = await add(tx, userId, units, now);
    let reset = false;
    if (!row) {
      reset = await openWindow(tx, userId, now);
      [row] = await add(tx, userId, units, now);
    }
    // 지워진 계정.
    if (!row) return false;
    const before = row.used - units;
    return reset || crossed || percentOf(before, settings) !== percentOf(row.used, settings) || standingOf(before, settings) !== standingOf(row.used, settings);
  });
  if (changed) await publishUsage(db, redis, userId, now, settings);
}

/** 새벽이 지난 창의 셈을 비우고 알린다. `resetAt` 은 두어 다음 셈이 앞 창에서 이어 잡는다. */
export async function sweepUsage(db: Db, redis: Redis, now: Date = new Date(), given?: UsageSettings): Promise<void> {
  const settings = given ?? (await usageSettings(db));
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
