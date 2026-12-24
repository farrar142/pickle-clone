import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { automationEvents, automations, automationUsage, scheduleRuns, schedules, users } from '../src/schema.js';
import { createTestDb, type TestDb } from '../src/testing.js';

describe('자동화 표', () => {
  let t: TestDb;
  let userId: string;
  let automationId: string;
  beforeAll(async () => {
    t = await createTestDb();
    userId = (await t.db.insert(users).values({}).returning({ id: users.id }))[0]!.id;
    automationId = (
      await t.db.insert(automations).values({ userId, title: '확인', instruction: '확인해', trigger: { type: 'cycle', every: 'hours', hours: 2 }, action: 'task', options: { repeat: 'every', ringAtNight: false } }).returning({ id: automations.id })
    )[0]!.id;
  });
  afterAll(async () => {
    await t.drop();
  });

  const violates = (p: Promise<unknown>, constraint: string) => expect(p).rejects.toMatchObject({ cause: { constraint } });

  it('실행은 예약이나 자동화 하나에만 딸린다', async () => {
    const [s] = await t.db.insert(schedules).values({ userId, kind: 'reminder', madeBy: 'user', title: 'a', rule: {} }).returning({ id: schedules.id });
    const slot = new Date('2026-01-01T00:00:00Z');
    await t.db.insert(scheduleRuns).values({ automationId, slot });
    await violates(t.db.insert(scheduleRuns).values({ slot }), 'schedule_runs_owner_check');
    await violates(t.db.insert(scheduleRuns).values({ slot, automationId, scheduleId: s!.id }), 'schedule_runs_owner_check');
  });

  it('같은 신호는 한 번만 남고, 사람 전체의 셈은 날짜·종류마다 한 줄이다', async () => {
    await t.db.insert(automationEvents).values({ automationId, dedupeKey: 'k' });
    await violates(t.db.insert(automationEvents).values({ automationId, dedupeKey: 'k' }), 'automation_events_dedupe_key');
    const row = { userId, day: '2026-01-01', kind: 'judge' as const };
    await t.db.insert(automationUsage).values(row);
    await violates(t.db.insert(automationUsage).values(row), 'automation_usage_key');
  });
});
