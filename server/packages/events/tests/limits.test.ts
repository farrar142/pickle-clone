import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, serverLimits, usagePeriods, users, type Db } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { chargeUsage, createRedis, LIMIT_KEYS, limitNow, limitStatus, saveLimits, usageNow, usageSettings, type LimitChanges } from '../src/index.js';
import { storeLimits } from '../src/testing.js';

let t: TestDb;
const redis = createRedis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  redis.disconnect();
  await t.drop();
});
let ahead = 0;
/** 1분 뒤: 읽어 둔 값은 이보다 오래 남지 않는다. 기다리지 않고 시계를 당긴다. */
function passMinute(): void {
  ahead += 61_000;
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ahead });
}
beforeEach(async () => {
  await t.db.delete(serverLimits);
  passMinute();
});

/** 저장한 값만 본다(읽어 둔 것이 없는 새 Db). */
async function withFreshDb<T>(run: (db: Db) => Promise<T>): Promise<T> {
  const handle = createDb(t.url, { max: 2 });
  try {
    return await run(handle.db);
  } finally {
    await handle.close();
  }
}

const save = (changes: LimitChanges) => storeLimits(t.db, changes);

describe('한도의 값과 출처', () => {
  it('저장한 값, 환경값, 기본 차례로 고르고 출처를 낸다', async () => {
    const env = { CALLS_MAX_MINUTES: '30', USAGE_WEEKLY_UNITS: '0', DICTATION_MAX_SECONDS: '900', TAKEOVER_DRIVE_SECONDS: '86400', INVITE_LINK_MAX: 'abc' };
    const { revision, limits } = await limitStatus(t.db, env);
    expect(revision).toBe(0);
    expect(Object.keys(limits).sort()).toEqual([...LIMIT_KEYS].sort());
    expect(LIMIT_KEYS).toHaveLength(14);
    expect(limits.callMaxMinutes).toEqual({ value: 30, source: 'env' });
    expect(limits.usageWeeklyUnits).toEqual({ value: null, source: 'env' });
    expect(limits.dictationMaxSeconds).toEqual({ value: 600, source: 'env' });
    expect(limits.takeoverDriveSeconds).toEqual({ value: null, source: 'env' });
    expect(limits.inviteLinkMax).toEqual({ value: 5, source: 'default' });
    expect(limits.usageDailyUnits).toEqual({ value: 10_000_000, source: 'default' });
    expect(limits.reportsPerDay).toEqual({ value: null, source: 'default' });

    await save({ callMaxMinutes: 10 });
    expect((await limitStatus(t.db, env)).limits.callMaxMinutes).toEqual({ value: 10, source: 'saved' });
  });

  it('「제한 없음」으로 저장한 것과 저장한 적 없는 것이 갈리고, 「환경값 사용」으로 되돌린다', async () => {
    const env = { CALLS_MAX_CONCURRENT: '2' };
    expect(await withFreshDb((db) => limitNow(db, 'callMaxConcurrent', 2))).toBe(2);
    await save({ callMaxConcurrent: null });
    expect(await withFreshDb((db) => limitNow(db, 'callMaxConcurrent', 2))).toBeNull();
    expect((await limitStatus(t.db, env)).limits.callMaxConcurrent).toEqual({ value: null, source: 'saved' });
    await save({ callMaxConcurrent: 'env' });
    expect(await withFreshDb((db) => limitNow(db, 'callMaxConcurrent', 2))).toBe(2);
    expect((await limitStatus(t.db, env)).limits.callMaxConcurrent).toEqual({ value: 2, source: 'env' });
  });

  it('틀린 칸이 하나라도 있으면 아무것도 저장하지 않는다', async () => {
    const changes = { usageDailyUnits: -1, usageWeeklyUnits: 0, callMaxMinutes: 1.5, dictationMaxSeconds: 601, inviteLinkMax: null, inviteLinkTtlDays: 1e12, reportsPerDay: 3 } as unknown as LimitChanges;
    expect(await saveLimits(t.db, { revision: 0, changes })).toEqual({
      ok: false,
      reason: 'invalid',
      keys: ['usageDailyUnits', 'usageWeeklyUnits', 'callMaxMinutes', 'dictationMaxSeconds', 'inviteLinkMax', 'inviteLinkTtlDays'],
    });
    expect(await limitStatus(t.db, {})).toMatchObject({ revision: 0, limits: { reportsPerDay: { source: 'default' } } });
    expect((await saveLimits(t.db, { revision: 0, changes: { usageDailyUnits: 0, dictationMaxSeconds: 600 } })).ok).toBe(true);
  });

  it('고친 칸만 바꾸고, 판 번호가 지난 저장은 받지 않는다', async () => {
    expect(await saveLimits(t.db, { revision: 0, changes: { reportsPerDay: 3 } })).toEqual({ ok: true, revision: 1 });
    expect(await saveLimits(t.db, { revision: 0, changes: { reportsPerDay: 9 } })).toEqual({ ok: false, reason: 'conflict' });
    const both = await Promise.all([9, 8].map((inviteLinkMax) => saveLimits(t.db, { revision: 1, changes: { inviteLinkMax } })));
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    expect((await limitStatus(t.db, {})).limits.reportsPerDay).toEqual({ value: 3, source: 'saved' });
  });
});

describe('다시 띄우지 않고 읽기', () => {
  it('저장하면 1분 안에 새 값을 읽는다', async () => {
    expect(await limitNow(t.db, 'reportsPerDay', 7)).toBe(7);
    await save({ reportsPerDay: 2 });
    passMinute();
    expect(await limitNow(t.db, 'reportsPerDay', 7)).toBe(2);
  });

  it('읽지 못하면 마지막으로 읽은 값을, 한 번도 읽지 못했으면 환경값을 쓴다', async () => {
    await save({ reportsPerDay: 2 });
    const handle = createDb(t.url, { max: 1 });
    const never = createDb(t.url, { max: 1 });
    expect(await limitNow(handle.db, 'reportsPerDay', 7)).toBe(2);
    await Promise.all([handle.close(), never.close()]);
    passMinute();
    expect(await limitNow(handle.db, 'reportsPerDay', 7)).toBe(2);
    expect(await limitNow(never.db, 'reportsPerDay', 7)).toBe(7);
  });

  it('읽기가 돌아오지 않아도 멈추지 않는다', async () => {
    vi.useFakeTimers();
    const stuck = { select: () => ({ from: () => new Promise(() => {}) }) } as unknown as Db;
    const first = limitNow(stuck, 'reportsPerDay', 7);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await first).toBe(7);
    // 바로 다음 요청은 기다리지 않는다.
    expect(await limitNow(stuck, 'reportsPerDay', 7)).toBe(7);
  });
});

describe('사용량 한도', () => {
  const NOON = new Date('2026-12-30T03:00:00Z');
  const env = { USAGE_DAILY_UNITS: '1000', USAGE_WEEKLY_UNITS: '500' };
  const newUser = async () => (await t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id }))[0]!.id;
  const charge = async (userId: string, units: number) => chargeUsage(t.db, redis, userId, units, NOON, await usageSettings(t.db, env));
  const weekUsed = async (userId: string) => (await t.db.select().from(usagePeriods).where(eq(usagePeriods.userId, userId)))[0]?.used;

  it('저장한 값이 하루와 주·월·년 한도에 쓰인다', async () => {
    const userId = await newUser();
    await charge(userId, 400);
    expect((await usageNow(t.db, userId, NOON, await usageSettings(t.db, env))).remaining).toBe(100);
    await save({ usageDailyUnits: 2000, usageWeeklyUnits: null, usageMonthlyUnits: 900 });
    passMinute();
    const settings = await usageSettings(t.db, env);
    expect(settings).toMatchObject({ dailyUnits: 2000, periodUnits: { week: 0, month: 900, year: 0 } });
    expect((await usageNow(t.db, userId, NOON, settings)).remaining).toBe(900);

    // 하루를 0 으로 저장하면 월 한도도 함께 꺼진다.
    await save({ usageDailyUnits: 0, usageMonthlyUnits: 1 });
    passMinute();
    expect(await usageNow(t.db, userId, NOON, await usageSettings(t.db, env))).toMatchObject({ standing: 'ok', remaining: Infinity });
  });

  it.each([
    ['그 한도를 비웠다가', { usageWeeklyUnits: null }, { usageWeeklyUnits: 500 }],
    ['하루를 0 으로 했다가', { usageDailyUnits: 0 }, { usageDailyUnits: 'env' }],
  ] as const)('주 한도는 %s 다시 켜면 켠 때부터 센다', async (_name, off, on) => {
    const userId = await newUser();
    await save({ usageWeeklyUnits: 500 });
    passMinute();
    await charge(userId, 400);
    expect(await weekUsed(userId)).toBe(400);
    await save(off);
    await save(on);
    expect(await weekUsed(userId)).toBeUndefined();
  });

  it('켜져 있는 한도의 크기만 바꾸면 센 것이 남는다', async () => {
    const userId = await newUser();
    await save({ usageWeeklyUnits: 500 });
    passMinute();
    await charge(userId, 400);
    await save({ usageWeeklyUnits: 800 });
    expect(await weekUsed(userId)).toBe(400);
  });
});
