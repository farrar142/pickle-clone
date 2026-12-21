import { DelayedError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Db } from '@pickle/db';
import { DEFAULT_PREFIX, QUEUE_CHAT, QUEUE_SETUP, type ChatJob, type SetupJob } from '@pickle/queues';
import { handleChatJob, type ChatDeps } from './chat.js';
import { runSetup, type SetupDeps } from './setup.js';
import { LockBusy, UserLock } from './userLock.js';
import { noopWorkspace, type WorkspaceProvisioner } from './workspace.js';

export interface WorkersOptions {
  db: Db;
  redis: Redis;
  workspace?: WorkspaceProvisioner;
  prefix?: string;
  chatConcurrency?: number;
  /** 같은 사용자의 작업이 돌고 있을 때 다시 시도하기까지(ms). */
  busyRetryMs?: number;
  runTurn?: ChatDeps['runTurn'];
  /** 시험에서 작업 처리 앞뒤를 보려고 끼운다. */
  onChatJob?: (job: ChatJob, phase: 'start' | 'end') => void;
}

export interface Workers {
  setup: Worker<SetupJob>;
  chat: Worker<ChatJob>;
  /** 새 작업을 더 받지 않고, 돌고 있는 것이 끝나면 닫는다(SIGTERM). */
  close(): Promise<void>;
}

export function startWorkers(o: WorkersOptions): Workers {
  const prefix = o.prefix ?? DEFAULT_PREFIX;
  const setupDeps: SetupDeps = { db: o.db, redis: o.redis, workspace: o.workspace ?? noopWorkspace };
  const chatDeps: ChatDeps = { db: o.db, redis: o.redis, runTurn: o.runTurn };
  const lock = new UserLock(o.redis, { prefix });
  const busyRetryMs = o.busyRetryMs ?? 250;

  const setup = new Worker<SetupJob>(QUEUE_SETUP, async (job) => runSetup(setupDeps, job.data.userId), {
    connection: o.redis.duplicate(),
    prefix,
    concurrency: 2,
  });

  const chat = new Worker<ChatJob>(
    QUEUE_CHAT,
    async (job: Job<ChatJob>, token?: string) => {
      try {
        await lock.run(job.data.userId, async () => {
          o.onChatJob?.(job.data, 'start');
          try {
            await handleChatJob(chatDeps, job.data);
          } finally {
            o.onChatJob?.(job.data, 'end');
          }
        });
      } catch (e) {
        if (!(e instanceof LockBusy)) throw e;
        // 다른 곳에서 이 사용자의 작업이 돌고 있다: 잠깐 뒤로 미룬다.
        await job.moveToDelayed(Date.now() + busyRetryMs, token);
        throw new DelayedError();
      }
    },
    { connection: o.redis.duplicate(), prefix, concurrency: o.chatConcurrency ?? 4 },
  );

  for (const w of [setup, chat]) w.on('error', (err) => console.error('[worker]', err));
  setup.on('failed', (job, err) => console.error('[worker] 세팅 실패', job?.data, err));
  chat.on('failed', (job, err) => console.error('[worker] 대화 작업 실패', job?.data, err));

  return {
    setup,
    chat,
    close: async () => {
      await Promise.all([setup.close(), chat.close()]);
    },
  };
}
