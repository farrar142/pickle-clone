import { Queue, type ConnectionOptions } from 'bullmq';
import type { Redis } from 'ioredis';

export const QUEUE_SETUP = 'setup';
export const QUEUE_CHAT = 'chat';
export const QUEUE_COMPUTER = 'computer';
/** 피클끼리 대화의 차례(명세 05 §9). */
export const QUEUE_PEER = 'peer';
/** 용건이 바뀐 뒤 카드·푸시를 맞추는 일. 모델 호출 뒤에 줄 서지 않게 차례와 나눈다. */
export const QUEUE_PEER_NOTIFY = 'peer-notify';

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

/** 컴퓨터 작업 하나. 이력·대기 중인 도구 호출은 `tasks.handoff` 에 있다. */
export interface ComputerJob {
  taskId: string;
  userId: string;
  /** `resume` 이면 컨테이너를 내린 뒤 답이 온 `requestId` 를 잇는다. */
  kind?: 'resume';
  requestId?: string;
}

/** 용건 하나의 차례. 누구 차례인지는 DB 를 본다. */
export interface PeerJob {
  errandId: string;
}

export interface PeerNotifyJob {
  errandId: string;
  /** 화면을 다시 맞출 사람들. */
  userIds: string[];
  kind: string;
}

export interface PeerQueues {
  peer: Queue<PeerJob>;
  peerNotify: Queue<PeerNotifyJob>;
  /** 용건 서비스의 `PeerDeps.transport`. */
  peerTransport: { deliver(errandId: string, step: number): Promise<void> };
  /** 용건 서비스의 `PeerDeps.changed`. */
  peerChanged(change: PeerNotifyJob): Promise<void>;
}

export interface QueueOptions {
  prefix?: string;
}

export interface Queues extends PeerQueues {
  setup: Queue<SetupJob>;
  chat: Queue<ChatJob>;
  computer: Queue<ComputerJob>;
  /** worker 가 대화 차례에서 작업을 넘길 때 쓴다. */
  computerQueue: {
    enqueue(taskId: string, userId: string): Promise<void>;
    /** 허락 답 뒤 재개. 같은 요청은 하나만 줄 선다. */
    enqueueResume(taskId: string, userId: string, requestId: string): Promise<void>;
  };
  /** api 가 쓰는 꼴(`SetupQueue`·`ChatQueue`)로 감싼 생산자. */
  setupQueue: { enqueue(userId: string): Promise<void> };
  chatQueue: {
    enqueueTurn(userId: string, messageId: string): Promise<void>;
    enqueueChoiceConfirm(userId: string, messageId: string, choiceId: string): Promise<void>;
  };
  close(): Promise<void>;
}

const conn = (redis: Redis): ConnectionOptions => redis;

export function createPeerQueues(redis: Redis, opts: QueueOptions = {}): PeerQueues & { close(): Promise<void> } {
  const prefix = opts.prefix ?? DEFAULT_PREFIX;
  // 실패한 job 이 남으면 같은 jobId 가 무시되고, 차례는 1분 정리가 다시 넣으므로 남기지 않는다.
  const defaultJobOptions = { attempts: 1, removeOnComplete: true, removeOnFail: true };
  const peer = new Queue<PeerJob>(QUEUE_PEER, { connection: conn(redis), prefix, defaultJobOptions });
  const peerNotify = new Queue<PeerNotifyJob>(QUEUE_PEER_NOTIFY, {
    connection: conn(redis),
    prefix,
    defaultJobOptions: { ...defaultJobOptions, attempts: 3, backoff: { type: 'exponential', delay: 1000 } },
  });
  return {
    peer,
    peerNotify,
    peerTransport: { deliver: async (errandId, step) => void (await peer.add('turn', { errandId }, { jobId: `peer-${errandId}-${step}` })) },
    peerChanged: async ({ errandId, userIds, kind }) => void (await peerNotify.add(kind, { errandId, userIds, kind })),
    close: async () => void (await Promise.all([peer.close(), peerNotify.close()])),
  };
}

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
  // 에이전트 작업은 재시도하지 않는다(명세 §8).
  const computer = new Queue<ComputerJob>(QUEUE_COMPUTER, {
    connection: conn(redis),
    prefix,
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
  });
  const peerQueues = createPeerQueues(redis, opts);
  return {
    peer: peerQueues.peer,
    peerNotify: peerQueues.peerNotify,
    peerTransport: peerQueues.peerTransport,
    peerChanged: peerQueues.peerChanged,
    setup,
    chat,
    computer,
    computerQueue: {
      enqueue: async (taskId, userId) => void (await computer.add('task', { taskId, userId }, { jobId: `task-${taskId}` })),
      // 실패한 job 이 남으면 같은 jobId 의 다시 넣기가 무시되므로 남기지 않는다.
      enqueueResume: async (taskId, userId, requestId) => void (await computer.add('resume', { taskId, userId, kind: 'resume', requestId }, { jobId: `resume-${requestId}`, removeOnFail: true })),
    },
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
      await Promise.all([setup.close(), chat.close(), computer.close(), peerQueues.close()]);
    },
  };
}
