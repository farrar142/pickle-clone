import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { tasks, users, taskSteps } from '@pickle/db';
import { startWorkers, type Workers } from '../../src/workers.js';
import { deferred, FakeComputer, scriptedRouter, seedTask, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let workers: Workers;
const computer = new FakeComputer();
const started: Array<{ taskId: string; userId: string }> = [];
const activeByUser = new Map<string, number>();
let waiters: Array<() => void> = [];
const wake = () => {
  const w = waiters;
  waiters = [];
  for (const f of w) f();
};
const until = async (check: () => boolean) => {
  while (!check()) await new Promise<void>((r) => waiters.push(r));
};

beforeAll(async () => {
  e = await createEnv();
  computer.onChange = wake;
  const { router } = scriptedRouter(() => textReply('끝'));
  workers = startWorkers({
    db: e.t.db,
    redis: e.redis,
    prefix: e.prefix,
    router,
    computer,
    busyRetryMs: 20,
    onComputerJob: (job, phase) => {
      if (phase === 'start') {
        started.push(job);
        activeByUser.set(job.userId, (activeByUser.get(job.userId) ?? 0) + 1);
      } else {
        activeByUser.set(job.userId, (activeByUser.get(job.userId) ?? 1) - 1);
      }
      wake();
    },
  });
});
// 두 시험이 가짜 컴퓨터를 함께 쓴다: 앞 시험의 기록이 남으면 뒤 시험이 칸이 차기 전에 지나간다.
beforeEach(() => {
  computer.opened = [];
  computer.closed = [];
  computer.maxRunning = 0;
  started.length = 0;
  activeByUser.clear();
});
afterAll(async () => {
  await workers.close();
  await e.close();
});

const status = async (taskId: string) => (await e.t.db.select({ s: tasks.status }).from(tasks).where(eq(tasks.id, taskId)))[0]!.s;

describe('컴퓨터 칸', () => {
  it('정지된 계정의 작업은 컴퓨터를 띄우지 않고 닫는다', async () => {
    const userId = await newSettingUser(e);
    const t = await seedTask(e, userId);
    await e.t.db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, userId));
    await e.queues.computerQueue.enqueue(t.taskId, userId);
    await until(() => started.some((j) => j.taskId === t.taskId) && activeByUser.get(userId) === 0);
    expect(await status(t.taskId)).toBe('failed');
    expect(computer.opened).toEqual([]);
    expect(await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, t.taskId))).toEqual([]);
  });

  it('동시에 2개만 돌고 나머지는 queued 로 기다리며, 같은 사용자의 컴퓨터는 하나씩 열린다', async () => {
    const [a, b, c] = [await newSettingUser(e), await newSettingUser(e), await newSettingUser(e)];
    // 같은 사용자(a)의 작업이 줄 앞에 둘 붙어 있다: 사용자당 컴퓨터 제한이 없다면 둘째가 칸을 차지한다.
    const a1 = await seedTask(e, a);
    const a2 = await seedTask(e, a);
    const b1 = await seedTask(e, b);
    const c1 = await seedTask(e, c);
    const all = [a1, a2, b1, c1];
    const userOf = new Map([[a1.taskId, a], [a2.taskId, a], [b1.taskId, b], [c1.taskId, c]]);
    for (const t of all) computer.gates.set(t.taskId, deferred());
    for (const t of all) await e.queues.computerQueue.enqueue(t.taskId, userOf.get(t.taskId)!);

    // 네 job 은 함께 시작해 칸 둘을 다툰다: 누가 잡을지는 정해지지 않는다. 못 잡은 둘의 job 은 줄로 돌아가며 끝난다.
    const waiting = () => all.filter((t) => !computer.opened.includes(t.taskId));
    const returned = (taskId: string) => started.some((s) => s.taskId === taskId) && !computer.opened.includes(taskId);
    await until(() => computer.opened.length >= 2 && waiting().every((t) => returned(t.taskId)));
    expect(computer.opened).toHaveLength(2);
    expect(new Set(computer.opened.map((id) => userOf.get(id))).size).toBe(2);
    for (const t of waiting()) expect(await status(t.taskId)).toBe('queued');
    expect(computer.maxRunning).toBe(2);

    // 하나씩 풀어 준다. 풀 때마다 칸이 나서 다음 작업이 들어온다.
    let maxPerUser = 0;
    computer.onChange = () => {
      const open = computer.opened.filter((id) => !computer.closed.includes(id)).map((id) => userOf.get(id));
      for (const u of open) maxPerUser = Math.max(maxPerUser, open.filter((o) => o === u).length);
      wake();
    };
    computer.onChange();
    for (const t of all) computer.gates.get(t.taskId)!.resolve();
    await until(() => computer.closed.length >= 4 && [...activeByUser.values()].every((n) => n === 0));
    expect(computer.maxRunning).toBeLessThanOrEqual(2);
    expect(maxPerUser).toBe(1);
    for (const t of all) expect(await status(t.taskId)).toBe('succeeded');
    expect(new Set(computer.closed).size).toBe(4); // 컴퓨터는 작업마다 내려갔다
  });
});
