import { Queue, type ConnectionOptions } from 'bullmq';
import type { Redis } from 'ioredis';

export const QUEUE_SETUP = 'setup';
export const QUEUE_CHAT = 'chat';

/** BullMQ 키 접두사. 시험은 실행마다 다른 값을 쓴다. */
export const DEFAULT_PREFIX = 'pickle';

export interface SetupJob {
  userId: string;
}

export type ChatJob =
  /** 사용자가 말을 보냈다 → 대화 차례 */
  | { kind: 'turn'; userId: string; messageId: string }
  /** 자율 수준 3택을 골랐다 → 확인 말풍선 */
  | { kind: 'choice-confirm'; userId: string; messageId: string; choiceId: string };

export interface QueueOptions {
  prefix?: string;
}

export interface Queues {
  setup: Queue<SetupJob>;
  chat: Queue<ChatJob>;
  /** api 가 쓰는 꼴(`SetupQueue`·`ChatQueue`)로 감싼 생산자. */
  setupQueue: { enqueue(userId: string): Promise<void> };
  chatQueue: {
    enqueueTurn(userId: string, messageId: string): Promise<void>;
    enqueueChoiceConfirm(userId: string, messageId: string, choiceId: string): Promise<void>;
  };
  close(): Promise<void>;
}

const conn = (redis: Redis): ConnectionOptions => redis;

/** 큐 생산자. 연결은 부르는 쪽이 준다(BullMQ 가 필요하면 복제해 쓴다). */
export function createQueues(redis: Redis, opts: QueueOptions = {}): Queues {
  const prefix = opts.prefix ?? DEFAULT_PREFIX;
  const setup = new Queue<SetupJob>(QUEUE_SETUP, {
    connection: conn(redis),
    prefix,
    defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: true, removeOnFail: 100 },
  });
  // 대화는 재시도하지 않는다(말풍선이 두 번 나가면 안 된다).
  const chat = new Queue<ChatJob>(QUEUE_CHAT, {
    connection: conn(redis),
    prefix,
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
  });
  return {
    setup,
    chat,
    setupQueue: {
      // 같은 사용자의 세팅은 하나만 줄 선다(시작 때 다시 넣어도 겹치지 않는다).
      enqueue: async (userId) => void (await setup.add('setup', { userId }, { jobId: `setup-${userId}` })),
    },
    chatQueue: {
      enqueueTurn: async (userId, messageId) => void (await chat.add('turn', { kind: 'turn', userId, messageId }, { jobId: `turn-${messageId}` })),
      enqueueChoiceConfirm: async (userId, messageId, choiceId) =>
        void (await chat.add('choice-confirm', { kind: 'choice-confirm', userId, messageId, choiceId }, { jobId: `confirm-${messageId}` })),
    },
    close: async () => {
      await Promise.all([setup.close(), chat.close()]);
    },
  };
}
