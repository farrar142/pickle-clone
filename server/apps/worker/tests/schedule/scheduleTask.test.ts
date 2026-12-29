import { jsonSchema } from 'ai';
import { Queue } from 'bullmq';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cards, messages, permissionRequests, scheduleRuns, schedules, taskSteps, tasks } from '@pickle/db';
import { createAutomation, createSchedule, removeSchedule, type NewSchedule, type TaskCardState } from '@pickle/events';
import { loadConnectSettings, type NoticePushData } from '@pickle/protocol';
import { QUEUE_COMPUTER } from '@pickle/queues';
import type { FeatureDeps, WorkerFeature } from '@pickle/core/base/feature.js';
import { sweepSchedules } from '../../src/schedule/engine.js';
import { scheduleSeat } from '../../src/run/slots.js';
import { sweepAutomations } from '@pickle/core/automation/engine.js';
import { runTask } from '../../src/run/task.js';
import { startWorkers } from '../../src/workers.js';
import { FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const at = (iso: string) => new Date(iso);
/** 서울 2026-12-23 08:00. */
const START = '2026-12-22T23:00:00Z';
/** 서울 09:00. */
const DUE = '2026-12-23T00:00:10Z';

const ASK = { id: 'p1', name: 'ask_permission', input: { emoji: '🛒', title: '장바구니에 담을까요?', rows: [{ label: '상품', value: '우유' }], options: [{ label: '담기' }, { label: '그만두기' }] } };

describe('예약한 작업', () => {
  let e: Env;
  let clock = at(START);
  let pushes: Array<{ userId: string } & NoticePushData>;
  let deps: FeatureDeps;
  let computer: FakeComputer;
  let queue: Queue;

  const push = { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async (userId: string, data: NoticePushData) => void pushes.push({ userId, ...data }) };
  const lookUp: WorkerFeature = {
    name: 'fake-look-up',
    taskTools: async () => ({
      tools: { look_up: { description: 'look_up', inputSchema: jsonSchema({ type: 'object', properties: {} }) } },
      run: async () => ({ ok: true, label: '확인했어요', text: '일정 없음' }),
    }),
  };

  beforeAll(async () => {
    e = await createEnv();
    queue = new Queue(QUEUE_COMPUTER, { connection: e.redis, prefix: e.prefix });
    deps = { db: e.t.db, redis: e.redis, now: () => clock, router: undefined as never, push, connect: loadConnectSettings({}), queues: e.queues };
  });
  afterAll(async () => {
    await queue.close();
    await e.close();
  });
  beforeEach(async () => {
    clock = at(START);
    pushes = [];
    computer = new FakeComputer();
    await e.t.db.delete(schedules);
    await queue.obliterate({ force: true });
  });

  const scheduled = async (userId: string, over: Partial<NewSchedule> = {}) =>
    (await createSchedule(e.t.db, e.redis, { userId, kind: 'task', madeBy: 'user', title: '우유 주문', instruction: '우유를 찾아줘', rule: { every: 'daily', time: '09:00' }, ...over }, clock)).schedule;
  /** 때가 된 예약 하나를 만들어 잡는다. */
  const claimed = async (over: Partial<NewSchedule> = {}) => {
    const userId = await newSettingUser(e);
    const schedule = await scheduled(userId, over);
    clock = at(DUE);
    await sweepSchedules(deps);
    const [run] = await runs(schedule.id);
    return { userId, schedule, runId: run!.id, taskId: run!.taskId! };
  };
  const runs = (scheduleId: string) => e.t.db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, scheduleId)).orderBy(asc(scheduleRuns.slot));
  const task = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
  const card = async (id: string) => (await e.t.db.select({ state: cards.state }).from(cards).where(and(eq(cards.taskId, id), isNull(cards.requestId))))[0]!.state as TaskCardState;
  const texts = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.kind, 'text'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
  const jobs = async () => (await queue.getJobs(['waiting', 'delayed'])).map((j) => j.id).sort();
  const run = (taskId: string, router: ReturnType<typeof scriptedRouter>['router'], features: WorkerFeature[] = []) =>
    runTask({ db: e.t.db, redis: e.redis, router, computer, now: () => clock, permission: { maxHolding: 0, slots: 2 }, features: { list: features, deps } }, taskId);

  it('때가 되면 instruction 하나만 넘긴 작업과 카드를 만들어 computer 큐에 넣는다', async () => {
    const { schedule, runId, taskId } = await claimed();
    expect(await task(taskId)).toMatchObject({ status: 'queued', title: '우유 주문', scheduleRunId: runId, messageId: null, handoff: { messages: [{ role: 'user', content: '우유를 찾아줘' }], calls: [] } });
    expect(await card(taskId)).toMatchObject({ title: '우유 주문', status: 'queued' });
    expect(await jobs()).toEqual([`task-${taskId}`]);
    await sweepSchedules(deps);
    expect(await runs(schedule.id)).toHaveLength(1);
  });

  it('컴퓨터를 안 쓰면 열지 않고, 결과 앞에 예약 이름이 붙고, look_up 은 3번까지다', async () => {
    const { userId, schedule, taskId } = await claimed();
    const { router } = scriptedRouter((_, n) => (n <= 4 ? toolReply([{ id: `l${n}`, name: 'look_up', input: {} }]) : textReply('일정이 없어요')));
    await run(taskId, router, [lookUp]);
    expect(computer.opened).toEqual([]);
    expect(await texts(userId)).toEqual(['예약한 작업 「우유 주문」\n일정이 없어요']);
    const steps = await e.t.db.select({ label: taskSteps.label }).from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq));
    expect(steps.map((s) => s.label === '확인했어요')).toEqual([true, true, true, false]);
    expect((await runs(schedule.id))[0]).toMatchObject({ status: 'succeeded' });
  });

  it('컴퓨터는 첫 컴퓨터 도구에서 열고, 오늘 5번을 다 쓴 뒤에는 열지 않는다', async () => {
    const userId = await newSettingUser(e);
    const made = [];
    for (let i = 0; i < 6; i += 1) made.push(await scheduled(userId));
    clock = at(DUE);
    await sweepSchedules(deps);
    const ids: string[] = [];
    for (const s of made) ids.push((await runs(s.id))[0]!.taskId!);
    for (const id of ids) {
      const { router } = scriptedRouter((_, n) => (n === 1 ? toolReply([SEARCH]) : textReply('끝')));
      await run(id, router);
    }
    expect(computer.opened).toEqual(ids.slice(0, 5));
    expect(await card(ids[5]!)).toMatchObject({ status: 'succeeded', declined: true, unable: true });
  });

  it('허락은 12시간이 지나면 answered_by=expired 로 닫고 작업도 도구 없이 닫는다. 직접 맡긴 작업은 그대로다', async () => {
    const { userId, schedule, taskId } = await claimed();
    const { router } = scriptedRouter(() => toolReply([ASK]));
    await run(taskId, router);
    const direct = await seedTask(e, userId, [ASK]);
    await run(direct.taskId, router);
    expect((await runs(schedule.id))[0]).toMatchObject({ status: 'waiting' });

    await e.t.db.update(permissionRequests).set({ createdAt: at(DUE) }).where(eq(permissionRequests.taskId, taskId));
    clock = at('2026-12-23T11:59:00Z');
    await sweepSchedules(deps);
    expect((await runs(schedule.id))[0]).toMatchObject({ status: 'waiting' });
    clock = at('2026-12-23T12:01:00Z');
    await sweepSchedules(deps);

    expect((await runs(schedule.id))[0]).toMatchObject({ status: 'expired' });
    const requests = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId));
    expect(requests[0]).toMatchObject({ status: 'answered', answeredBy: 'expired' });
    expect(await task(taskId)).toMatchObject({ status: 'succeeded' });
    expect(await card(taskId)).toMatchObject({ status: 'succeeded', declined: true });
    expect(await texts(userId)).toContain('예약한 작업 「우유 주문」\n시간이 지나 하지 않았어요');
    expect(await task(direct.taskId)).toMatchObject({ status: 'awaiting_permission' });
    expect(computer.opened).toEqual([]);
  });

  it('밤에 온 자동화의 허락은 8시부터 12시간 뒤에 만료한다', async () => {
    const userId = await newSettingUser(e);
    const a = await createAutomation(e.t.db, e.redis, { userId, title: '밤 일', instruction: '우유를 찾아줘', trigger: { type: 'cycle', every: 'weekdays', time: '23:30' }, action: 'task', options: { repeat: 'every', ringAtNight: false } }, clock);
    clock = at('2026-12-23T14:30:10Z');
    await sweepAutomations(deps, { enabled: true, watchers: [] });
    const own = async () => (await e.t.db.select().from(scheduleRuns).where(eq(scheduleRuns.automationId, a.id)))[0]!;
    const taskId = (await own()).taskId!;
    const { router } = scriptedRouter(() => toolReply([ASK]));
    await run(taskId, router);
    await e.t.db.update(permissionRequests).set({ createdAt: clock }).where(eq(permissionRequests.taskId, taskId));

    // 12-24 08:00(서울)부터 12시간 = 20:00.
    clock = at('2026-12-24T10:59:00Z');
    await sweepSchedules(deps);
    expect(await own()).toMatchObject({ status: 'waiting' });
    clock = at('2026-12-24T11:01:00Z');
    await sweepSchedules(deps);
    expect(await own()).toMatchObject({ status: 'expired' });
    expect(await texts(userId)).toContain('자동화 「밤 일」\n시간이 지나 하지 않았어요');
  });

  it('다음 실행 직전에 앞 실행의 대기를 만료시키고 새로 한다', async () => {
    const { schedule, taskId } = await claimed();
    const { router } = scriptedRouter(() => toolReply([ASK]));
    await run(taskId, router);
    // 12시간 안이어도 다음 때가 오면 만료한다.
    await e.t.db.update(permissionRequests).set({ createdAt: at('2026-12-23T23:00:00Z') }).where(eq(permissionRequests.taskId, taskId));
    clock = at('2026-12-24T00:00:10Z');
    await sweepSchedules(deps);
    const [old, next] = await runs(schedule.id);
    expect([old!.status, next!.status]).toEqual(['expired', 'queued']);
    expect(await task(taskId)).toMatchObject({ status: 'succeeded' });
    expect(await jobs()).toContain(`task-${next!.taskId}`);
  });

  it('시작하지 못한 채 때를 넘기면 놓침이고, 한 번짜리는 채팅에 알린다', async () => {
    const { userId, schedule, taskId } = await claimed({ rule: { every: 'once', date: '2026-12-23', time: '09:00' } });
    clock = at('2026-12-24T00:30:00Z');
    await sweepSchedules(deps);
    expect(await task(taskId)).toMatchObject({ status: 'failed', errorCode: 'missed' });
    expect((await runs(schedule.id))[0]).toMatchObject({ status: 'missed' });
    expect(await texts(userId)).toEqual(['제때 하지 못했어요: 「우유 주문」']);
    expect(pushes).toHaveLength(1);
  });

  it('전화가 목적인 예약과 자동화는 때가 돼도 작업을 만들지 않고 알린다', async () => {
    const { userId, schedule, taskId } = await claimed({ title: '치과에 전화', instruction: '치과에 전화해 줘' });
    expect(taskId).toBeNull();
    expect((await runs(schedule.id))[0]).toMatchObject({ status: 'failed' });
    await createAutomation(e.t.db, e.redis, { userId, title: '꽃집 전화', instruction: '꽃집에 전화해 줘', trigger: { type: 'cycle', every: 'weekdays', time: '09:30' }, action: 'task', options: { repeat: 'every', ringAtNight: false } }, at(START));
    clock = at('2026-12-23T00:30:10Z');
    await sweepAutomations(deps, { enabled: true, watchers: [] });
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, userId))).toEqual([]);
    expect(await texts(userId)).toEqual(['이 예약으로는 전화를 걸 수 없어요: 「치과에 전화」. 전화는 다시 부탁해 주세요', '이 예약으로는 전화를 걸 수 없어요: 「꽃집 전화」. 전화는 다시 부탁해 주세요']);
  });

  it('지우면 대기 중인 작업을 닫는다', async () => {
    const { userId, schedule, taskId } = await claimed();
    await removeSchedule(e.t.db, e.redis, { userId, id: schedule.id }, clock);
    await sweepSchedules(deps);
    expect(await task(taskId)).toMatchObject({ status: 'succeeded' });
  });

  it('자리를 다른 예약 작업이 쥐고 있으면 뒤에서 기다리고, 직접 맡긴 작업은 돈다', async () => {
    const { userId, schedule, taskId } = await claimed();
    const release = await scheduleSeat(e.redis, e.prefix).take('other');
    const direct = await seedTask(e, userId);
    await e.queues.computerQueue.enqueue(direct.taskId, userId);
    let waiters: Array<() => void> = [];
    const done: string[] = [];
    const until = async (check: () => boolean) => {
      while (!check()) await new Promise<void>((r) => waiters.push(r));
    };
    const { router } = scriptedRouter(() => textReply('끝'));
    const workers = startWorkers({
      db: e.t.db,
      redis: e.redis,
      prefix: e.prefix,
      router,
      computer,
      busyRetryMs: 20,
      features: { list: [], deps: { ...deps, router } },
      onComputerJob: (job, phase) => {
        if (phase === 'end') done.push(job.taskId);
        const w = waiters;
        waiters = [];
        for (const f of w) f();
      },
    });
    try {
      await until(() => done.includes(direct.taskId));
      expect(done).not.toContain(taskId);
      expect(await task(taskId)).toMatchObject({ status: 'queued' });
      await release!();
      await until(() => done.includes(taskId));
    } finally {
      await workers.close();
    }
    expect(await task(taskId)).toMatchObject({ status: 'succeeded' });
    expect((await runs(schedule.id))[0]).toMatchObject({ status: 'succeeded' });
  });
});
