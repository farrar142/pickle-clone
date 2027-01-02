import { Queue, type ConnectionOptions, Worker } from 'bullmq';
import type { Redis } from 'ioredis';

export const QUEUE_SETUP = 'setup';
export const QUEUE_CHAT = 'chat';
export const QUEUE_COMPUTER = 'computer';
/** 내 PC 에서 도는 작업(명세 08 §14). 서버 컴퓨터 칸을 쓰지 않는다. job 꼴은 `computer` 와 같다. */
export const QUEUE_PC = 'pc-task';
/** 피클끼리 대화의 차례(명세 05 §9). */
export const QUEUE_PEER = 'peer';
/** 용건이 바뀐 뒤 카드·푸시를 맞추는 일. 모델 호출 뒤에 줄 서지 않게 차례와 나눈다. */
export const QUEUE_PEER_NOTIFY = 'peer-notify';
/** 연결 마무리·끊기·일정 넣기(명세 06 §9). */
export const QUEUE_CONNECT = 'connect';
/** 대화의 look_up. */
export const QUEUE_READ = 'read';
/** 첫 읽기·따라 읽기. 동시 1. */
export const QUEUE_SYNC = 'sync';
/** 브리핑·답장 확인·알림. 예약한 작업(task)은 `computer` 를 쓴다. job id 는 `run-{runId}`. */
export const QUEUE_SCHEDULE = 'schedule';
/** 자동화의 확인(명세 11 §5). 30초 훑기가 넣는다. */
export const QUEUE_AUTOMATIONS = 'automations';
/** 연습 전화 걸기·줄 서기(명세 07 §5). worker 가 받는다. */
export const QUEUE_PHONE = 'phone';
/** 방에 들어갈 통화를 음성 에이전트(`voice` 명령)에 알린다. job id 는 `call-{callId}`. */
export const QUEUE_VOICE = 'voice';
/** 주소록의 번호로 사용자를 맞춘다(명세 17 §5). */
export const QUEUE_PHONEBOOK = 'phonebook';

/** api 가 worker 에게 맡기는 알림. */
export const QUEUE_NOTICE = 'notice';
/** api 가 처리하는 알림 메일(메일 설정은 api 에만 있다). */
export const QUEUE_NOTICE_MAIL = 'notice-mail';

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
  /** `resume` 이면 컨테이너를 내린 뒤 답이 온 `requestId` 를 잇는다. `watch` 는 지켜보기의 확인이고 `taskId` 는 자동화 id 다. */
  kind?: 'resume' | 'watch';
  requestId?: string;
}

/** 용건 하나의 차례. 누구 차례인지는 DB 를 본다. */
export interface PeerJob {
  errandId: string;
  /** 끝난 용건의 답을 채팅으로 옮기는 일. */
  report?: true;
}

export interface PeerNotifyJob {
  errandId: string;
  /** 화면을 다시 맞출 사람들. */
  userIds: string[];
  kind: string;
}

export type ConnectJob =
  | { kind: 'complete'; userId: string; flowState: string }
  | { kind: 'disconnect'; userId: string; connectionId: string; deleteMemories: boolean }
  | { kind: 'calendar_add'; userId: string; actionId: string }
  | { kind: 'mail_change'; userId: string; actionId: string }
  | { kind: 'mail_send'; userId: string; actionId: string }
  | { kind: 'suggestion'; userId: string; actionId: string }
  /** 네이버 메일 설정 맡기기 작업을 만든다(명세 21 §10). */
  | { kind: 'naver_setup'; userId: string; taskId: string }
  /** 휴대폰이 잠긴 앱 비밀번호를 받지 않은 채 시간이 지났는지 본다. */
  | { kind: 'naver_setup_expire'; userId: string; taskId: string }
  /** 버리는 MCP 토큰 기록(명세 18 §9). `record` 는 봉한 암호문이다. */
  | { kind: 'mcp_release'; userId: string; serverId: string; record: object; revoke: boolean; server?: { url: string; name: string } }
  /** 노드가 토큰을 받은 MCP 연결의 도구를 읽고 마무리한다(명세 03 §11). */
  | { kind: 'mcp_probe'; userId: string; serverId: string }
  | { kind: 'finance_link'; userId: string; state: string }
  | { kind: 'finance_unlink'; userId: string; connectionId: string }
  /** 승인을 기다리는 device grant 를 한 번 묻는다(명세 19 §4). `round` 가 흐름 행과 같을 때만 한다. */
  | { kind: 'mcp_device_poll'; userId: string; flowId: string; round: number }
  /** 채팅에서 시작한 연결이 끝났다. 도구를 채팅에 말한다(명세 23 §2). */
  | { kind: 'mcp_announce'; userId: string; serverId: string; /** 허락한 직후다: 읽기 도구를 한 번 불러 보인다(명세 23 §6). */ read?: boolean }
  /** 카드에서 고른 비밀 정보를 열어 MCP 서버에 키로 확인한다(명세 23 §5). 값은 싣지 않는다. */
  | { kind: 'mcp_key_check'; userId: string; actionId: string; serverId: string; itemId: string };

export interface ReadJob {
  userId: string;
  /** 「찾아볼게요」를 낸 차례의 사용자 말. */
  messageId: string;
  /** look_up 의 인자 등. 읽기 쪽이 정한다. */
  args?: Record<string, unknown>;
}

export interface SyncJob {
  userId: string;
  syncJobId: string;
}

export interface ScheduleJob {
  kind: 'reminder' | 'briefing' | 'briefing_deliver' | 'check_reply';
  runId: string;
  userId: string;
}

/** 확인할 것 하나. 메일·일정은 연결마다(커서가 연결의 것), 지켜보기는 자동화마다. */
export type AutomationJob =
  | { kind: 'connection'; userId: string; connectionId: string; trigger: 'mail' | 'calendar' }
  | { kind: 'web'; userId: string; automationId: string }
  /** 로그인 카드의 「이어서 로그인」. */
  | { kind: 'login'; userId: string; automationId: string };

/** `owner` 는 그 계정의 주소록, `peer` 는 그 계정을 번호로 가진 주소록을 맞춘다. */
export type PhonebookMatchJob = { owner: string } | { peer: string };

export interface PhoneJob {
  phoneCallId: string;
  userId: string;
}

export interface VoiceJob {
  callId: string;
  userId: string;
}

/** 보관함 키를 가져간 뒤의 일(`push`·`record`, 하나가 실패해도 다른 것은 간다)과 친구 요청·초대 가입 알림(`friend`, `userId` 가 받는 사람), 새 기기의 로그인 요청 알림(`login`), 위치에 따른 말 걸기(`location`). */
export type NoticeJob =
  | ({ userId: string; requestId: string } & ({ kind: 'push' } | { kind: 'record'; keyId: string; model: string }))
  | { kind: 'friend'; what: 'request' | 'accept' | 'birthday' | 'invite'; userId: string; peerId: string }
  | { kind: 'login'; userId: string }
  | { kind: 'location'; userId: string; event: 'arrive' | 'leave' | 'move'; at: string }
  | { kind: 'new_login'; userId: string };

export interface NoticeMailJob {
  userId: string;
  requestId: string;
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
  /** 내 PC 로 옮긴 작업인가. 그러면 `computerQueue` 에 넣는 것도 `pc-task` 큐로 간다. */
  isPc?: (taskId: string) => Promise<boolean>;
}

export interface Queues extends PeerQueues {
  setup: Queue<SetupJob>;
  chat: Queue<ChatJob>;
  computer: Queue<ComputerJob>;
  connect: Queue<ConnectJob>;
  read: Queue<ReadJob>;
  sync: Queue<SyncJob>;
  schedule: Queue<ScheduleJob>;
  automations: Queue<AutomationJob>;
  phone: Queue<PhoneJob>;
  phonebook: Queue<PhonebookMatchJob>;
  voice: Queue<VoiceJob>;
  notice: Queue<NoticeJob>;
  noticeMail: Queue<NoticeMailJob>;
  /** worker 가 대화 차례에서 작업을 넘길 때 쓴다. */
  computerQueue: {
    enqueue(taskId: string, userId: string): Promise<void>;
    /** 허락 답 뒤 재개. 같은 요청은 하나만 줄 선다. */
    enqueueResume(taskId: string, userId: string, requestId: string): Promise<void>;
    /** 지켜보기의 컴퓨터 확인. 사용자의 일 뒤에 서고, 같은 자동화는 하나만 선다. */
    enqueueWatch(automationId: string, userId: string): Promise<void>;
  };
  pc: Queue<ComputerJob>;
  /** `pc-task` 큐에 넣는 쪽. */
  pcQueue: {
    enqueue(taskId: string, userId: string): Promise<void>;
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

type Producer = Queues['computerQueue'];
const routed = (isPc: QueueOptions['isPc'], computer: Producer, pc: Producer): Producer =>
  !isPc
    ? computer
    : {
        enqueue: async (taskId, userId) => ((await isPc(taskId)) ? pc : computer).enqueue(taskId, userId),
        enqueueResume: async (taskId, userId, requestId) => ((await isPc(taskId)) ? pc : computer).enqueueResume(taskId, userId, requestId),
        // 지켜보기는 내 PC 로 가지 않는다.
        enqueueWatch: (automationId, userId) => computer.enqueueWatch(automationId, userId),
      };

/** 알림 메일 큐의 소비자(api 프로세스). */
export function startNoticeMailWorker(redis: Redis, run: (job: NoticeMailJob) => Promise<void>, opts: QueueOptions = {}): { close(): Promise<void> } {
  const connection = redis.duplicate({ maxRetriesPerRequest: null });
  const worker = new Worker<NoticeMailJob>(QUEUE_NOTICE_MAIL, (job) => run(job.data), { connection: conn(connection), prefix: opts.prefix ?? DEFAULT_PREFIX, concurrency: 1 });
  worker.on('error', (err) => console.error('[api] 알림 메일', err.message));
  worker.on('failed', (job, err) => {
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) console.error(JSON.stringify({ event: 'transfer_notice_failed', error: err.name }));
  });
  return {
    close: async () => {
      await worker.close();
      connection.disconnect();
    },
  };
}

/** 실패한 job 은 살펴볼 만큼만 둔다(사용자 id 가 든다). */
const KEPT_FAILED = { age: 7 * 24 * 60 * 60, count: 100 };

/** 큐 생산자. 연결은 부르는 쪽이 준다(BullMQ 가 필요하면 복제해 쓴다). */
export function createQueues(redis: Redis, opts: QueueOptions = {}): Queues {
  const prefix = opts.prefix ?? DEFAULT_PREFIX;
  const setup = new Queue<SetupJob>(QUEUE_SETUP, {
    connection: conn(redis),
    prefix,
    defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: true, removeOnFail: KEPT_FAILED },
  });
  // 대화는 재시도하지 않는다(말풍선이 두 번 나가면 안 된다).
  const chat = new Queue<ChatJob>(QUEUE_CHAT, {
    connection: conn(redis),
    prefix,
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: KEPT_FAILED },
  });
  // 에이전트 작업은 재시도하지 않는다(명세 §8).
  const computer = new Queue<ComputerJob>(QUEUE_COMPUTER, {
    connection: conn(redis),
    prefix,
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: KEPT_FAILED },
  });
  const pc = new Queue<ComputerJob>(QUEUE_PC, {
    connection: conn(redis),
    prefix,
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: KEPT_FAILED },
  });
  const producer = (queue: Queue<ComputerJob>) => ({
    enqueue: async (taskId: string, userId: string) => {
      const jobId = `task-${taskId}`;
      // 예전에 실패로 남은 job 도 같은 jobId 를 막는다.
      const old = await queue.getJob(jobId);
      if (old && (await old.isFailed())) await old.remove();
      await queue.add('task', { taskId, userId }, { jobId });
    },
    // 실패한 job 이 남으면 같은 jobId 의 다시 넣기가 무시되므로 남기지 않는다.
    enqueueResume: async (taskId: string, userId: string, requestId: string) => void (await queue.add('resume', { taskId, userId, kind: 'resume', requestId }, { jobId: `resume-${requestId}`, removeOnFail: true })),
    // 우선순위를 주면 다른 job 뒤에 선다.
    enqueueWatch: async (automationId: string, userId: string) => void (await queue.add('watch', { taskId: automationId, userId, kind: 'watch' }, { jobId: `watch-${automationId}`, priority: 1, removeOnComplete: true, removeOnFail: true })),
  });
  // 다시 하기는 DB 상태를 보고 1분 정리가 넣는다(명세 06 §9).
  const once = { connection: conn(redis), prefix, defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true } };
  const connect = new Queue<ConnectJob>(QUEUE_CONNECT, once);
  const read = new Queue<ReadJob>(QUEUE_READ, once);
  const sync = new Queue<SyncJob>(QUEUE_SYNC, once);
  const schedule = new Queue<ScheduleJob>(QUEUE_SCHEDULE, once);
  const automations = new Queue<AutomationJob>(QUEUE_AUTOMATIONS, once);
  const phone = new Queue<PhoneJob>(QUEUE_PHONE, once);
  const phonebook = new Queue<PhonebookMatchJob>(QUEUE_PHONEBOOK, once);
  const voice = new Queue<VoiceJob>(QUEUE_VOICE, once);
  // 값을 꺼내기 전에 넣으므로, 꺼낼 때까지(길어야 2분) 다시 한다. 끝난 job 을 잠시 두어 같은 jobId 가 다시 들어오지 않게 한다.
  const noticeOptions = { connection: conn(redis), prefix, defaultJobOptions: { attempts: 10, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: { age: 600 }, removeOnFail: { age: 86_400 } } };
  const notice = new Queue<NoticeJob>(QUEUE_NOTICE, noticeOptions);
  const noticeMail = new Queue<NoticeMailJob>(QUEUE_NOTICE_MAIL, noticeOptions);
  const peerQueues = createPeerQueues(redis, opts);
  return {
    connect,
    read,
    sync,
    schedule,
    automations,
    phone,
    phonebook,
    voice,
    notice,
    noticeMail,
    peer: peerQueues.peer,
    peerNotify: peerQueues.peerNotify,
    peerTransport: peerQueues.peerTransport,
    peerChanged: peerQueues.peerChanged,
    setup,
    chat,
    computer,
    computerQueue: routed(opts.isPc, producer(computer), producer(pc)),
    pc,
    pcQueue: producer(pc),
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
      await Promise.all([setup.close(), chat.close(), computer.close(), pc.close(), connect.close(), read.close(), sync.close(), schedule.close(), automations.close(), phone.close(), voice.close(), notice.close(), noticeMail.close(), peerQueues.close()]);
    },
  };
}

/** `pc-task` 큐를 돌고 있는 worker 수(`deploy/check-pc.sh`). */
export async function pcWorkerCount(redis: Redis, prefix = DEFAULT_PREFIX): Promise<number> {
  const queue = new Queue(QUEUE_PC, { connection: conn(redis), prefix });
  try {
    return await queue.getWorkersCount();
  } finally {
    await queue.close();
  }
}
