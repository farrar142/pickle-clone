import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { events, usageTickets, usageWindows, users } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { loadUsageSettings } from '@pickle/protocol';
import { chargeUsage, claimSkipNotice, createRedis, readUsage, sweepUsage, usageStanding } from '../src/index.js';

let t: TestDb;
const redis = createRedis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');
const settings = loadUsageSettings({ USAGE_DAILY_UNITS: '1000' });
const at = (iso: string) => new Date(iso);
/** 서울 12:00. 초기화는 그날 19:00Z. */
const NOON = at('2026-12-30T03:00:00Z');

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  redis.disconnect();
  await t.drop();
});

const newUser = async () => (await t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id }))[0]!.id;
const charge = (userId: string, units: number, now = NOON) => chargeUsage(t.db, redis, userId, units, now, settings);
const sent = async (userId: string) =>
  (await t.db.select().from(events).where(and(eq(events.userId, userId), eq(events.type, 'usage.changed'))).orderBy(events.seq)).map((e) => e.payload as { percent: number; exhausted: boolean });

describe('하루 사용량', () => {
  it('처음 셀 때 창을 만들고, 비율이 바뀔 때만 알리고, 100%·150% 를 가른다', async () => {
    const userId = await newUser();
    await charge(userId, 5);
    expect(await sent(userId)).toEqual([]);
    await charge(userId, 995);
    expect(await usageStanding(t.db, userId, NOON, settings)).toBe('exhausted');
    await charge(userId, 500);
    expect(await usageStanding(t.db, userId, NOON, settings)).toBe('over');
    expect((await sent(userId)).map((p) => [p.percent, p.exhausted])).toEqual([[100, true], [100, true]]);
    expect(await readUsage(t.db, userId, NOON, settings)).toEqual({ enabled: true, percent: 100, resetAt: '2026-12-30T19:00:00.000Z', exhausted: true, tickets: 0, auto: false, friends: 0, halfTickets: 0 });
  });

  it('동시에 더해도 빠지지 않는다', async () => {
    const userId = await newUser();
    await Promise.all(Array.from({ length: 8 }, () => charge(userId, 10)));
    expect((await readUsage(t.db, userId, NOON, settings)).percent).toBe(8);
  });

  it('새벽이 지나면 새 창이고, 시간대를 바꿔도 지금 창은 하나다', async () => {
    const userId = await newUser();
    await charge(userId, 1_000);
    await t.db.update(users).set({ timezone: 'UTC' }).where(eq(users.id, userId));
    await charge(userId, 100);
    expect(await readUsage(t.db, userId, NOON, settings)).toMatchObject({ percent: 100, resetAt: '2026-12-30T19:00:00.000Z' });
    const later = at('2026-12-30T19:00:01Z');
    await charge(userId, 100, later);
    // 앞 창에서 20시간 안의 04:00 은 건너뛴다.
    expect(await readUsage(t.db, userId, later, settings)).toMatchObject({ percent: 10, resetAt: '2027-01-01T04:00:00.000Z', exhausted: false });
    expect((await t.db.select().from(usageWindows).where(eq(usageWindows.userId, userId))).length).toBe(1);
    expect((await sent(userId)).at(-1)).toMatchObject({ percent: 10, exhausted: false });
  });

  it('새벽이 지난 창은 한 번 비우고 알린다', async () => {
    const userId = await newUser();
    await charge(userId, 1_000);
    const later = at('2026-12-30T19:00:00Z');
    await sweepUsage(t.db, redis, later, settings);
    await sweepUsage(t.db, redis, later, settings);
    expect((await sent(userId)).map((p) => p.percent)).toEqual([100, 0]);
  });

  it('건너뜀 알림은 창마다 한 번', async () => {
    const userId = await newUser();
    await charge(userId, 1_000);
    expect(await claimSkipNotice(t.db, userId, NOON)).toBe(true);
    expect(await claimSkipNotice(t.db, userId, NOON)).toBe(false);
    await charge(userId, 1, at('2026-12-30T19:00:00Z'));
    expect(await claimSkipNotice(t.db, userId, at('2026-12-30T19:00:00Z'))).toBe(true);
  });

  it('남은 티켓을 세고, 0 이면 아무것도 세지 않는다', async () => {
    const userId = await newUser();
    await t.db.insert(usageTickets).values([{ userId, reason: 'onboarding' }, { userId, reason: 'friends', usedAt: NOON }]);
    const off = loadUsageSettings({ USAGE_DAILY_UNITS: '0' });
    await chargeUsage(t.db, redis, userId, 10_000, NOON, off);
    expect(await readUsage(t.db, userId, NOON, off)).toMatchObject({ enabled: false, percent: 0, exhausted: false, tickets: 1 });
    expect(await t.db.select().from(usageWindows).where(eq(usageWindows.userId, userId))).toEqual([]);
  });
});
