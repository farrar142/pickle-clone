import { Worker } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, messages, tasks } from '@pickle/db';
import { Subscriber } from '@pickle/events';
import { QUEUE_COMPUTER } from '@pickle/queues';
import { SLOT_QUEUED_LABEL } from '../../src/run/slots.js';
import { startWorkers, type WorkersOptions } from '../../src/workers.js';
import { deferred, FakeComputer, scriptedRouter, seedTask, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let subscriber: Subscriber;
beforeAll(async () => {
  e = await createEnv();
  subscriber = new Subscriber(e.redis.duplicate());
});
afterAll(async () => {
  await subscriber.close();
  await e.close();
});

const labelOf = async (taskId: string) => ((await e.t.db.select().from(cards).where(eq(cards.taskId, taskId)))[0]!.state as { currentLabel: string | null }).currentLabel;
const row = async (taskId: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]!;

/** 시험마다 줄이 섞이지 않게 접두사를 새로 쓴다. `until` 은 컴퓨터·job 사건(과 `untilQueuedLabel` 은 카드 사건)이 날 때마다 다시 본다. */
function harness(name: string, options: Partial<WorkersOptions> = {}) {
  const computer = new FakeComputer();
  let waiters: Array<() => void> = [];
  const wake = () => {
    const w = waiters;
    waiters = [];
    for (const f of w) f();
  };
  computer.onChange = wake;
  const prefix = `${e.prefix}-${name}`;
  const start = () =>
    startWorkers({ db: e.t.db, redis: e.redis, prefix, router: scriptedRouter(() => textReply('끝')).router, computer, busyRetryMs: 5, onComputerJob: wake, ...options });
  const until = async (check: () => Promise<boolean>) => {
    for (;;) {
      const next = new Promise<void>((r) => waiters.push(r));
      if (await check()) return;
      await next;
    }
  };
  const queue = async () => {
    const { Queue } = await import('bullmq');
    return new Queue(QUEUE_COMPUTER, { connection: e.redis, prefix });
  };
  const enqueue = async (taskId: string, userId: string) => {
    const q = await queue();
    await q.add('task', { taskId, userId }, { jobId: `task-${taskId}` });
    await q.close();
  };
  /** 대기 까닭은 큐 이벤트를 받은 뒤에 적혀 컴퓨터·job 사건이 더는 없을 수 있다: 사용자의 카드 사건에도 깨운다. */
  const untilQueuedLabel = async (taskId: string, userId: string) => {
    const off = await subscriber.subscribe(userId, wake);
    await until(async () => (await labelOf(taskId)) === SLOT_QUEUED_LABEL);
    await off();
  };
  return { computer, prefix, start, until, untilQueuedLabel, enqueue };
}

describe('컴퓨터 칸이 다 참', () => {
  it('실패하지 않고 queued 로 기다리며 자리를 쥐지 않고, 자리가 나면 돈다', async () => {
    const h = harness('wait', { computerConcurrency: 1 });
    const [a, b] = [await newSettingUser(e), await newSettingUser(e)];
    const first = await seedTask(e, a);
    const second = await seedTask(e, b);
    h.computer.full.add(first.taskId);
    const workers = h.start();
    await h.enqueue(first.taskId, a);
    await h.enqueue(second.taskId, b);
    await h.until(async () => (await row(second.taskId)).status === 'succeeded');
    expect(await row(first.taskId)).toMatchObject({ errorCode: null });
    expect((await row(first.taskId)).status).not.toBe('failed');
    await h.untilQueuedLabel(first.taskId, a);
    h.computer.full.delete(first.taskId);
    await h.until(async () => (await row(first.taskId)).status === 'succeeded');
    await workers.close();
  });

  it('칸이 다 차 줄에 선 작업의 카드에 까닭을 적는다', async () => {
    const gate = deferred();
    const router = scriptedRouter(async () => {
      await gate.promise;
      return textReply('끝');
    }).router;
    const h = harness('full', { computerConcurrency: 1, router });
    const [a, b] = [await newSettingUser(e), await newSettingUser(e)];
    const first = await seedTask(e, a);
    const second = await seedTask(e, b);
    const workers = h.start();
    await h.enqueue(first.taskId, a);
    // 둘을 함께 넣으면 어느 쪽이 칸을 잡을지 정해지지 않는다.
    await h.until(async () => h.computer.opened.includes(first.taskId));
    await h.enqueue(second.taskId, b);
    await h.untilQueuedLabel(second.taskId, b);
    expect(await row(second.taskId)).toMatchObject({ status: 'queued' });
    gate.resolve();
    await h.until(async () => (await row(second.taskId)).status === 'succeeded');
    await workers.close();
  });

  it('한없이 기다리지 않는다: 한도를 넘기면 computer_unavailable 로 닫는다', async () => {
    const h = harness('giveup', { slotWaitMs: 1 });
    const userId = await newSettingUser(e);
    const t = await seedTask(e, userId);
    h.computer.full.add(t.taskId);
    const workers = h.start();
    await h.enqueue(t.taskId, userId);
    await h.until(async () => (await row(t.taskId)).status === 'failed');
    expect(await row(t.taskId)).toMatchObject({ errorCode: 'computer_unavailable' });
    const [card] = await e.t.db.select().from(cards).where(eq(cards.taskId, t.taskId));
    expect(card!.state).toMatchObject({ status: 'failed' });
    await workers.close();
  });
});

describe('죽은 worker 의 job', () => {
  /** job 을 뽑고 작업을 [status] 로 바꾼 채 죽는 worker. */
  async function dieHolding(prefix: string, status: 'provisioning' | 'running', taskId: string) {
    const picked = deferred();
    const dead = new Worker(
      QUEUE_COMPUTER,
      async () => {
        await e.t.db.update(tasks).set({ status, heartbeatAt: new Date() }).where(eq(tasks.id, taskId));
        picked.resolve();
        await new Promise(() => {});
      },
      { connection: e.redis.duplicate(), prefix, lockDuration: 50, skipStalledCheck: true },
    );
    return { picked: picked.promise, die: () => dead.close(true) };
  }

  it.each([
    ['provisioning', 'succeeded', null],
    ['running', 'failed', 'interrupted'],
  ] as const)('%s 에서 죽었으면 10분을 기다리지 않고 거둔다 → %s', async (at, end, errorCode) => {
    const h = harness(`stall-${at}`, { stalledIntervalMs: 50 });
    const userId = await newSettingUser(e);
    const t = await seedTask(e, userId);
    const dead = await dieHolding(h.prefix, at, t.taskId);
    await h.enqueue(t.taskId, userId);
    await dead.picked;
    await dead.die();
    const workers = h.start();
    const notice = () => e.t.db.select().from(messages).where(eq(messages.clientId, `task-failed:${t.taskId}`));
    // 안내 말풍선은 상태를 바꾼 뒤에 남는다. 실패로 끝나는 쪽은 그것까지 기다린다.
    await h.until(async () => (await row(t.taskId)).status === end && (!errorCode || (await notice()).length > 0));
    expect(await row(t.taskId)).toMatchObject({ errorCode });
    expect(h.computer.cleaned).toContain(t.taskId);
    // 누르기·입력이 나갔을 수 있는 작업은 다시 하지 않는다.
    expect(h.computer.opened).toHaveLength(at === 'running' ? 0 : 1);
    if (errorCode) expect(await notice()).toHaveLength(1);
    await workers.close();
  });
});
