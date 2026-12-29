// 비밀번호 재설정이 예약·신호를 잇는 일과 겹쳐도 아무것도 돌지 않는다(명세 09 §5).
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { automationEvents, automations, permissionRules, scheduleRuns, schedules, tasks } from '@pickle/db';
import { createAutomation, createSchedule, holdForResetTx, lockScheduleOwner } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import { dispatchEvent } from '@pickle/core/automation/dispatch.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { sweepSchedules } from '../../src/schedule/engine.js';
import { startRun } from '@pickle/core/schedule/runs.js';
import { addRule, listRules } from '@pickle/core/base/settings.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

/** 서울 2026-12-23 08:00 과 09:00. */
const START = new Date('2026-12-22T23:00:00Z');
const DUE = new Date('2026-12-23T00:00:10Z');

describe('재설정과 겹친 실행', () => {
  let e: Env;
  let clock = START;
  let deps: FeatureDeps;

  beforeAll(async () => {
    e = await createEnv();
    const push = { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async () => {} };
    deps = { db: e.t.db, redis: e.redis, now: () => clock, router: undefined as never, push, connect: loadConnectSettings({}), queues: e.queues };
  });
  afterAll(async () => e.close());

  /** 사용자 행을 잠근 채 `work` 를 시작하고, 그것이 잠금에서 기다리는 것을 본 뒤에 재설정을 커밋한다. */
  const resetWhile = async (userId: string, work: () => Promise<void>) => {
    let pending!: Promise<void>;
    await e.t.db.transaction(async (tx) => {
      await lockScheduleOwner(tx, userId);
      pending = work();
      await vi.waitFor(async () => {
        const waiting = await e.t.db.execute(sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query ilike '%for no key update%'`);
        expect(waiting.rows.length).toBeGreaterThan(0);
      });
      await holdForResetTx(tx, userId, clock);
    });
    await pending;
  };
  const tasksOf = (userId: string) => e.t.db.select().from(tasks).where(eq(tasks.userId, userId));

  it('때가 된 예약을 잡는 중이면 잡지 않는다', async () => {
    clock = START;
    const userId = await newSettingUser(e);
    const { schedule } = await createSchedule(e.t.db, e.redis, { userId, kind: 'task', madeBy: 'user', title: '우유', instruction: '우유를 찾아줘', rule: { every: 'daily', time: '09:00' } }, clock);
    clock = DUE;
    await resetWhile(userId, () => sweepSchedules(deps));
    expect(await e.t.db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, schedule.id))).toEqual([]);
    expect(await tasksOf(userId)).toEqual([]);
    expect((await e.t.db.select().from(schedules).where(eq(schedules.id, schedule.id)))[0]).toMatchObject({ state: 'paused', pausedReason: 'reset' });
  });

  it('신호를 작업으로 잇는 중이면 잇지 않는다', async () => {
    clock = START;
    const userId = await newSettingUser(e);
    const a = await createAutomation(e.t.db, e.redis, { userId, instruction: '뉴스를 모아줘', trigger: { type: 'cycle', every: 'hours', hours: 6 }, action: 'task', options: { repeat: 'every', ringAtNight: false } }, clock);
    const [event] = await e.t.db.insert(automationEvents).values({ automationId: a.id, dedupeKey: 'k', createdAt: clock }).returning({ id: automationEvents.id });
    await resetWhile(userId, () => dispatchEvent(deps, event!.id));
    expect((await e.t.db.select().from(automationEvents).where(eq(automationEvents.id, event!.id)))[0]!.status).toBe('skipped');
    expect(await tasksOf(userId)).toEqual([]);
    expect((await e.t.db.select().from(automations).where(eq(automations.id, a.id)))[0]).toMatchObject({ state: 'paused', pausedReason: 'reset' });
  });

  it('큐에 들어간 실행은 시작하지 않는다', async () => {
    clock = START;
    const userId = await newSettingUser(e);
    const { schedule } = await createSchedule(e.t.db, e.redis, { userId, kind: 'reminder', madeBy: 'user', title: '약', instruction: '약 먹기', rule: { every: 'daily', time: '09:00' } }, clock);
    const [run] = await e.t.db.insert(scheduleRuns).values({ scheduleId: schedule.id, slot: clock, status: 'queued' }).returning({ id: scheduleRuns.id });
    await e.t.db.transaction(async (tx) => {
      await lockScheduleOwner(tx, userId);
      await holdForResetTx(tx, userId, clock);
    });
    expect(await startRun(deps, run!.id)).toBeNull();
  });

  it('멈춘 예외는 모델에 싣지 않고, 번호와 한도에는 센다. 같은 말을 다시 하면 켠다', async () => {
    const userId = await newSettingUser(e);
    await addRule(e.t.db, userId, '우유는 바로 담아');
    await e.t.db.update(permissionRules).set({ pausedAt: clock }).where(eq(permissionRules.userId, userId));
    expect(await listRules(e.t.db, userId)).toEqual([]);
    await addRule(e.t.db, userId, '빵도 바로 담아');
    expect(await listRules(e.t.db, userId)).toEqual([{ no: 2, text: '빵도 바로 담아' }]);
    await addRule(e.t.db, userId, '우유는 바로 담아');
    expect((await listRules(e.t.db, userId)).map((r) => r.no)).toEqual([1, 2]);
  });
});
