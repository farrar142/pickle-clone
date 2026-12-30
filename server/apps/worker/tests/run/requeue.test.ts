import { eq } from 'drizzle-orm';
import { Queue, Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, tasks } from '@pickle/db';
import { handleChatJob, requeueTurns, TURN_REQUEUE_AFTER_MS } from '@pickle/core/chat/chat.js';
import { postMessage } from '@pickle/events';
import { QUEUE_CHAT, QUEUE_COMPUTER } from '@pickle/queues';
import { requeueQueuedTasks, TASK_REQUEUE_MS } from '../../src/run/recovery.js';
import { seedTask } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

describe('대기 중인 작업 다시 넣기', () => {
  let e: Env;
  let queue: Queue;
  beforeAll(async () => {
    e = await createEnv();
    queue = new Queue(QUEUE_COMPUTER, { connection: e.redis, prefix: e.prefix });
  });
  afterAll(async () => {
    await queue.close();
    await e.close();
  });

  const later = () => new Date(Date.now() + TASK_REQUEUE_MS + 1000);
  const sweep = (now = later()) => requeueQueuedTasks({ db: e.t.db, queue: e.queues.computerQueue, now: () => now });
  const jobs = async (taskId: string) => (await queue.getJobs(['waiting', 'delayed', 'active', 'failed'])).filter((j) => j.data.taskId === taskId);

  it('한동안 대기 중인 작업만 넣고, 줄 서 있으면 겹치지 않는다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId);
    const running = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, running.taskId));

    expect(await sweep(new Date())).toEqual([]);
    const now = later();
    expect(await sweep(now)).toEqual([taskId]);
    // 넣은 직후에는 다시 보지 않는다.
    expect(await sweep(now)).toEqual([]);
    await sweep(new Date(now.getTime() + TASK_REQUEUE_MS + 1000));
    expect(await jobs(taskId)).toHaveLength(1);
    expect(await jobs(running.taskId)).toHaveLength(0);
  });

  it('실패한 job 이 남아 있어도 다시 줄 선다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId);
    await queue.add('task', { taskId, userId }, { jobId: `task-${taskId}` });
    const failing = new Worker(QUEUE_COMPUTER, async (job) => {
      if (job.data.taskId === taskId) throw new Error('끊김');
    }, { connection: e.redis.duplicate(), prefix: e.prefix });
    await new Promise<void>((resolve) => failing.on('failed', () => resolve()));
    await failing.close();

    await e.queues.computerQueue.enqueue(taskId, userId);
    expect(await Promise.all((await jobs(taskId)).map((j) => j.getState()))).toEqual(['waiting']);
  });
});

describe('저장한 말의 차례 다시 넣기', () => {
  let e: Env;
  let chat: Queue;
  beforeAll(async () => {
    e = await createEnv();
    chat = new Queue(QUEUE_CHAT, { connection: e.redis, prefix: e.prefix });
  });
  afterAll(async () => {
    await chat.close();
    await e.close();
  });

  it('차례를 시작한 적 없는 말만 한 번 넣는다', async () => {
    const say = async (userId: string, role: 'user' | 'pickle' = 'user') => (await postMessage(e.t.db, e.redis, { userId, role, kind: 'text', body: { text: '안녕' }, clientId: crypto.randomUUID() })).message.id;
    const lost = await say(await newSettingUser(e));
    const answered = await newSettingUser(e);
    await say(answered);
    await say(answered, 'pickle');
    const started = await newSettingUser(e);
    await handleChatJob({ db: e.t.db, redis: e.redis }, { kind: 'turn', userId: started, messageId: await say(started) });

    const sweep = (after: number) => requeueTurns({ db: e.t.db, redis: e.redis, queue: e.queues.chatQueue, now: () => new Date(Date.now() + after) });
    expect(await sweep(0)).toEqual([]);
    expect(await sweep(TURN_REQUEUE_AFTER_MS + 1000)).toEqual([lost]);
    await sweep(TURN_REQUEUE_AFTER_MS + 2000);
    expect((await chat.getJobs(['waiting'])).map((j) => j.data.messageId)).toEqual([lost]);
    expect(await e.t.db.select().from(messages)).toHaveLength(4);
  });
});
