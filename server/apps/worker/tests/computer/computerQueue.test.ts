import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tasks } from '@pickle/db';
import { startWorkers, type Workers } from '../../src/workers.js';
import { deferred, FakeComputer, scriptedRouter, seedTask, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let workers: Workers;
const computer = new FakeComputer();
const started: Array<{ taskId: string; userId: string }> = [];
const activeByUser = new Map<string, number>();
let maxPerUser = 0;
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
        const n = (activeByUser.get(job.userId) ?? 0) + 1;
        activeByUser.set(job.userId, n);
        maxPerUser = Math.max(maxPerUser, n);
      } else {
        activeByUser.set(job.userId, (activeByUser.get(job.userId) ?? 1) - 1);
      }
      wake();
    },
  });
});
afterAll(async () => {
  await workers.close();
  await e.close();
});

const status = async (taskId: string) => (await e.t.db.select({ s: tasks.status }).from(tasks).where(eq(tasks.id, taskId)))[0]!.s;

describe('컴퓨터 칸', () => {
  it('동시에 2개만 돌고 나머지는 queued 로 기다리며, 같은 사용자의 작업은 하나씩 돈다', async () => {
    const [a, b, c] = [await newSettingUser(e), await newSettingUser(e), await newSettingUser(e)];
    // 같은 사용자(a)의 작업이 줄 앞에 둘 붙어 있다: 사용자당 제한이 없다면 둘째가 칸을 차지한다.
    const a1 = await seedTask(e, a);
    const a2 = await seedTask(e, a);
    const b1 = await seedTask(e, b);
    const c1 = await seedTask(e, c);
    const all = [a1, a2, b1, c1];
    for (const t of all) computer.gates.set(t.taskId, deferred());
    for (const [t, u] of [[a1, a], [a2, a], [b1, b], [c1, c]] as const) await e.queues.computerQueue.enqueue(t.taskId, u);

    // b1·c1 의 job 은 함께 시작해 남은 칸 하나를 다툰다: 잡지 못한 쪽은 컴퓨터를 열지 못한다.
    await until(() => computer.opened.length >= 2 && [b1, c1].every((t) => started.some((s) => s.taskId === t.taskId)));
    const loser = computer.opened.includes(b1.taskId) ? c1 : b1;
    // 칸을 잡은 둘은 a1 과 b1·c1 중 하나: a2 는 a 의 작업이 끝나길, 나머지는 칸이 나길 기다린다.
    expect(computer.opened).toHaveLength(2);
    expect(computer.opened).toContain(a1.taskId);
    expect(await status(a2.taskId)).toBe('queued');
    expect(await status(loser.taskId)).toBe('queued');
    expect(computer.maxRunning).toBe(2);

    // 하나씩 풀어 준다. 풀 때마다 칸이 나서 다음 작업이 들어온다.
    for (const t of [a1, b1, c1, a2]) {
      computer.gates.get(t.taskId)!.resolve();
    }
    await until(() => computer.closed.length >= 4 && [...activeByUser.values()].every((n) => n === 0));
    expect(computer.maxRunning).toBeLessThanOrEqual(2);
    expect(maxPerUser).toBe(1);
    for (const t of all) expect(await status(t.taskId)).toBe('succeeded');
    expect(new Set(computer.closed).size).toBe(4); // 컴퓨터는 작업마다 내려갔다
  });
});
