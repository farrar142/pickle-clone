// 하루 사용량 소진 중의 예약과 도는 작업(명세 21 §3).
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withoutUsage } from '@pickle/agent';
import { messages, scheduleRuns, schedules, tasks, usageTickets, users } from '@pickle/db';
import { chargeUsage, createSchedule } from '@pickle/events';
import { loadConnectSettings, loadUsageSettings } from '@pickle/protocol';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { sweepSchedules } from '../../src/schedule/engine.js';
import { runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, seedTask, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

/** 서울 2026-12-23 09:00. */
const DUE = new Date('2026-12-23T00:00:10Z');

let e: Env;
let clock = new Date('2026-12-22T23:00:00Z');
let deps: FeatureDeps;

beforeAll(async () => {
  e = await createEnv();
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: undefined as never, connect: loadConnectSettings({}), queues: e.queues, push: { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async () => {} } };
});
afterAll(async () => {
  await e.close();
});

const spend = (userId: string, ratio: number) => chargeUsage(e.t.db, e.redis, userId, loadUsageSettings(process.env).dailyUnits * ratio, DUE);
const texts = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => (m.body as { text?: string }).text);

describe('사용량 소진', () => {
  it('예약한 작업은 「건너뜀(한도)」로 적고 창마다 한 번만 알린다', async () => {
    const userId = await newSettingUser(e);
    const made = [];
    for (const title of ['우유 주문', '뉴스 정리']) made.push((await createSchedule(e.t.db, e.redis, { userId, kind: 'task', madeBy: 'user', title, instruction: '찾아줘', rule: { every: 'daily', time: '09:00' } }, clock)).schedule);
    await spend(userId, 1);
    clock = DUE;
    await sweepSchedules(deps);

    for (const s of made) expect(await e.t.db.select({ status: scheduleRuns.status, limited: scheduleRuns.limited, taskId: scheduleRuns.taskId }).from(scheduleRuns).where(eq(scheduleRuns.scheduleId, s.id))).toEqual([{ status: 'skipped', limited: true, taskId: null }]);
    expect(await texts(userId)).toEqual([expect.stringMatching(/^한도 때문에 「(우유 주문|뉴스 정리)」 예약을 건너뛰었어요$/)]);
    await e.t.db.delete(schedules);
  });

  it('도는 작업은 100% 를 넘어도 가고, 150% 에 닿으면 멈춘다', async () => {
    const userId = await newSettingUser(e);
    const run = async () => {
      const { taskId } = await seedTask(e, userId, []);
      const { router, seen } = scriptedRouter(() => textReply('끝'));
      await withoutUsage('briefing', () => runTask({ db: e.t.db, redis: e.redis, router, computer: new FakeComputer(), now: () => DUE }, taskId));
      const [task] = await e.t.db.select({ status: tasks.status, errorCode: tasks.errorCode }).from(tasks).where(eq(tasks.id, taskId));
      return { task, calls: seen.length };
    };
    await spend(userId, 1);
    expect((await run()).task).toEqual({ status: 'succeeded', errorCode: null });
    await spend(userId, 0.5);
    expect(await run()).toEqual({ task: { status: 'failed', errorCode: 'usage_over' }, calls: 0 });
    expect((await texts(userId)).at(-1)).toBe('오늘 한도를 넘어 멈췄어요');

    // 「티켓 자동 사용」을 켜면 내가 시작한 작업은 멈출 자리에서 한 장을 쓰고 잇는다.
    await e.t.db.update(users).set({ ticketAuto: true }).where(eq(users.id, userId));
    await e.t.db.insert(usageTickets).values({ userId, reason: 'onboarding', seq: 0 });
    expect((await run()).task).toEqual({ status: 'succeeded', errorCode: null });
    expect(await texts(userId)).toContain('티켓 1장을 자동으로 사용했어요');
  });

  it('연간 한도로 작업이 멈추면 그 한도와 다시 쓸 수 있는 때를 남긴다', async () => {
    vi.stubEnv('USAGE_YEARLY_UNITS', '100');
    const userId = await newSettingUser(e);
    await chargeUsage(e.t.db, e.redis, userId, 200, DUE);
    const { taskId } = await seedTask(e, userId, []);
    await withoutUsage('briefing', () => runTask({ db: e.t.db, redis: e.redis, router: scriptedRouter(() => textReply('끝')).router, computer: new FakeComputer(), now: () => DUE }, taskId));
    expect((await texts(userId)).at(-1)).toMatch(/^올해 한도를 다 썼어요\. .+ 뒤에 다시 쓸 수 있어요\.$/);
    vi.unstubAllEnvs();
  });
});
