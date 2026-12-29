import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorkers, type Workers } from '../../src/workers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';
import type { ChatJob } from '@pickle/queues';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

/** 풀어 주기 전까지 끝나지 않는 일. */
const gate = () => {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
};

describe('chat 큐', () => {
  it('한 사용자의 작업은 워커가 둘이어도 동시에 둘 돌지 않고, 다른 사용자는 동시에 돈다', async () => {
    const a = await newSettingUser(e);
    const b = await newSettingUser(e);
    const running = new Map<string, number>();
    let maxA = 0;
    let bothAtOnce = false;
    let notify: () => void = () => {};
    let started = 0;
    const g = gate();
    const onJob = (j: ChatJob, phase: 'start' | 'end') => {
      const n = (running.get(j.userId) ?? 0) + (phase === 'start' ? 1 : -1);
      running.set(j.userId, n);
      if (j.userId === a) maxA = Math.max(maxA, n);
      if ((running.get(a) ?? 0) > 0 && (running.get(b) ?? 0) > 0) bothAtOnce = true;
      if (phase === 'start') started += 1;
      notify();
    };
    // 두 워커 프로세스(같은 Redis)를 흉내 낸다. 모든 일은 풀어 줄 때까지 멈춰 있다.
    const runTurn = async () => g.p;
    const w1 = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, busyRetryMs: 20, runTurn, onChatJob: onJob });
    const w2 = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, busyRetryMs: 20, runTurn, onChatJob: onJob });
    try {
      for (const id of ['m1', 'm2', 'm3']) await e.queues.chatQueue.enqueueTurn(a, id);
      await e.queues.chatQueue.enqueueTurn(b, 'm4');
      // a 의 첫 작업과 b 의 작업이 돌기 시작할 때까지
      while (!(running.get(a) === 1 && running.get(b) === 1)) await new Promise<void>((r) => (notify = r));
      expect(bothAtOnce).toBe(true);
      g.open();
      // 네 작업이 모두 끝날 때까지
      while (started < 4 || (running.get(a) ?? 0) > 0 || (running.get(b) ?? 0) > 0) await new Promise<void>((r) => (notify = r));
      expect(maxA).toBe(1);
    } finally {
      g.open();
      await Promise.all([w1.close(), w2.close()]);
    }
  });

  it('close 는 돌던 작업이 끝나길 기다렸다 닫히고, 닫힌 뒤 들어온 작업은 줄에 남는다', async () => {
    const a = await newSettingUser(e);
    const g = gate();
    let startedFirst: () => void = () => {};
    const first = new Promise<void>((r) => (startedFirst = r));
    const seen: string[] = [];
    const w: Workers = startWorkers({
      db: e.t.db,
      redis: e.redis,
      prefix: e.prefix,
      runTurn: async (_d, _u, messageId) => {
        seen.push(messageId);
        startedFirst();
        await g.p;
      },
    });
    await e.queues.chatQueue.enqueueTurn(a, 'first');
    await first;
    let closed = false;
    const closing = w.close().then(() => (closed = true));
    await e.queues.chatQueue.enqueueTurn(a, 'during');
    expect(closed).toBe(false); // 돌던 작업이 아직 안 끝났다
    g.open();
    await closing;
    expect(w.chat.isRunning()).toBe(false);
    // 닫힌 뒤에는 아무도 가져가지 않는다
    const before = seen.length;
    await e.queues.chatQueue.enqueueTurn(a, 'after-close');
    expect((await e.queues.chat.getJobCounts('waiting')).waiting).toBeGreaterThanOrEqual(1);
    expect(seen).toHaveLength(before);
    expect(seen).not.toContain('after-close');
  });
});
