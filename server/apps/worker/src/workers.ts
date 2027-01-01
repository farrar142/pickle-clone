import { DelayedError, Queue, QueueEvents, Worker, type Job } from 'bullmq';
import type { FileExtractor } from '@pickle/core/base/fileExtractor.js';
import type { Redis } from 'ioredis';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { cards, peerErrands, permissionRequests, tasks, type Db } from '@pickle/db';
import type { ObjectStore } from '@pickle/storage';
import type { LoginStateStore, SecretVault } from '@pickle/vault';
import type { ResumeQueue } from '@pickle/core/task/interrupt.js';
import { isSuspended, ensureUsage, isGone, matchPhonebook, NO_PEER_TASKS, PC_ONLINE_CHANNEL, subscriberConnection, patchCard, preemptChannel, type PeerDeps, type PcOnline, type Speaker, type TaskCardState } from '@pickle/events';
import { errorKind, LlmNotConfiguredError, withModelPurpose, withoutUsage, type ModelRouter } from '@pickle/agent';
import { createPeerQueues, DEFAULT_PREFIX, QUEUE_CHAT, QUEUE_COMPUTER, QUEUE_PC, QUEUE_PEER, QUEUE_NOTICE, QUEUE_PEER_NOTIFY, QUEUE_SETUP, QUEUE_CONNECT, QUEUE_READ, QUEUE_PHONE, QUEUE_PHONEBOOK, QUEUE_SCHEDULE, QUEUE_SYNC, QUEUE_AUTOMATIONS, type AutomationJob, type ConnectJob, type ReadJob, type PhoneJob, type PhonebookMatchJob, type ScheduleJob, type SyncJob, type ChatJob, type ComputerJob, type PeerJob, type NoticeJob, type PeerNotifyJob, type SetupJob } from '@pickle/queues';
import { runPhoneJob } from '@pickle/core/phone/feature.js';
import { unavailableComputer, type ComputerProvider } from './computer/computer.js';
import type { PushSender } from '@pickle/core/notify/push.js';
import { runNoticeJob, sweepBirthdays } from './notify/notice.js';
import type { PaymentWallet } from '@pickle/core/purchase/wallet.js';
import { resumeTask, runTask, type NoSlot } from './run/task.js';
import { isResumable, isYielded, type PermissionLimits } from '@pickle/core/task/permission.js';
import { handleChatJob, type ChatDeps } from '@pickle/core/chat/chat.js';
import { billUsage } from '@pickle/core/base/usage.js';
import { runSetup, type SetupDeps } from './setup.js';
import { scheduleSeat, SLOT_QUEUED_LABEL, slotKeeper, type SlotWaiting } from './run/slots.js';
import { followRun, missIfLate, scheduledTaskIds } from '@pickle/core/schedule/taskRun.js';
import { runWatchJob } from './watch/computerCheck.js';
import { TAKEOVER_QUEUED_LABEL, type LiveDeps } from './task/takeover.js';
import { LockBusy, UserLock } from '@pickle/core/base/userLock.js';
import { reclaimStalledTask } from './run/recovery.js';
import { ReadDeferred } from './run/loop/base.js';
import { wakePcWaits, sweepPcCommands, type PcDeps } from './pc/pc.js';
import { runPeerTurn, sweepPeer } from './peer/engine.js';
import { syncPeerCards, type PeerNotifyDeps } from './peer/cards.js';
import { reportErrand } from './peer/report.js';
import { runConnectJob, runAutomationJob, runScheduleJob, sweepFeatures, type Features } from '@pickle/core/base/feature.js';
import { noopWorkspace, type WorkspaceProvisioner } from './computer/workspace.js';
import { computerUserLock, taskRunLock, userRunSlots } from './run/userLocks.js';

export interface WorkersOptions {
  db: Db;
  redis: Redis;
  workspace?: WorkspaceProvisioner;
  prefix?: string;
  chatConcurrency?: number;
  /** 같은 사용자의 작업이 돌고 있을 때 다시 시도하기까지(ms). */
  busyRetryMs?: number;
  runTurn?: ChatDeps['runTurn'];
  /** 컴퓨터 칸이 다 찬 작업을 처음 미룬 뒤 실패로 닫기까지(ms, 기본 [SLOT_WAIT_MS]). */
  slotWaitMs?: number;
  /** 죽은 worker 의 job 을 찾는 간격(ms, BullMQ 기본 30초). 시험에서 당긴다. */
  stalledIntervalMs?: number;
  /** 컴퓨터 작업이 쓰는 모델·컴퓨터. 없으면 작업은 각각 모델 없음·컴퓨터 없음으로 닫힌다. */
  router?: ModelRouter;
  computer?: ComputerProvider;
  /** 결과 md 를 보관할 객체 저장소. */
  store?: ObjectStore;
  /** 첨부(PDF·문서·zip)를 여는 곳(명세 15 §3.4). */
  extractor?: FileExtractor;
  /** 컴퓨터 칸 수(동시에 도는 작업). 명세 §8: 2. 쥔 대기의 상한도 여기서 나온다(`permission.slots` 를 덮는다). */
  computerConcurrency?: number;
  /** 칸 없이 도는 작업 몫(기본 [SLOTLESS_CONCURRENCY]). 컴퓨터 큐는 칸 수에 이만큼을 더해 함께 돌린다. */
  slotlessConcurrency?: number;
  /** 작업의 모델 호출·도구 실행 하나가 이 시간 안에 안 끝나면 멈춘 것(ms, 기본 5분). */
  stallMs?: number;
  loginStateSaveMs?: number;
  maxSteps?: number;
  permission?: Partial<PermissionLimits>;
  /** 비밀 보관(작업에서 비밀 도구를 쓴다). 대화 차례의 것은 `createTurnRunner` 의 `vault` 다. */
  /** 외부 간편결제(`WALLET_PROVIDER`). */
  wallet?: PaymentWallet;
  vault?: SecretVault;
  vaultRetryMs?: number;
  /** 저장한 로그인 상태. 없으면 되살리지 않는다. */
  loginStates?: LoginStateStore;
  /** 작업이 스스로 만든 답(인증번호 만료)의 재개를 바로 줄 세운다. 없으면 1분 정리가 넣는다. */
  resumeQueue?: ResumeQueue;
  /** 브라우저 직접 조작. 없으면 도구를 모델에 보이지 않는다. */
  live?: LiveDeps;
  /** 내 PC 작업. 있으면 `pc-task` 큐를 돌리고 PC 가 켜지는 것을 듣는다. */
  pc?: PcDeps;
  /** 서버 작업을 `pc-task` 큐로 옮기는 쪽. */
  pcQueue?: { enqueue(taskId: string, userId: string): Promise<void> };
  /** 작업 끝 푸시 발송기. 없으면 보내지 않는다. */
  push?: PushSender;
  /** 피클끼리 대화의 말하는 쪽. 없으면 `peer` 큐를 돌리지 않는다(차례는 줄에 남는다). */
  speaker?: Speaker;
  /** 승인한 부탁을 작업으로 만드는 쪽. 없으면 말하는 쪽에 부탁 도구를 주지 않는다. */
  peerTasks?: PeerDeps['tasks'];
  /** 용건의 시계(시험에서 당긴다). */
  now?: () => Date;
  /** 여섯째 조각의 기능. 없으면(설정이 꺼짐) 그 큐를 돌리지 않는다. */
  features?: Features;
  /** 번호 인증을 켠 배포의 `PHONEBOOK_KEY`. 주소록의 번호를 맞춘다(명세 17 §5). */
  phoneIdentityKey?: string;
  /** 시험에서 작업 처리 앞뒤를 보려고 끼운다. */
  onComputerJob?: (job: ComputerJob, phase: 'start' | 'end') => void;
  /** 시험에서 작업 처리 앞뒤를 보려고 끼운다. */
  onChatJob?: (job: ChatJob, phase: 'start' | 'end') => void;
}

export interface Workers {
  setup: Worker<SetupJob>;
  chat: Worker<ChatJob>;
  computer: Worker<ComputerJob>;
  /** 말하는 쪽이 없으면 null. */
  peer: Worker<PeerJob> | null;
  peerNotify: Worker<PeerNotifyJob>;
  /** api 가 맡긴 알림. */
  notice: Worker<NoticeJob>;
  /** 용건 서비스를 부를 때 넘긴다. */
  peerDeps: PeerDeps;
  /** 용건의 1분 정리. */
  sweepPeer(): Promise<void>;
  /** 켜진 PC 의 기다림을 잇고, 하루가 지난 것은 만료하고, 오래된 명령 기록을 지운다. */
  sweepPc(): Promise<void>;
  /** 친구 생일 알림. */
  sweepBirthdays(): Promise<void>;
  /** 여섯째 조각 기능의 30초 정리. */
  sweepFeatures(): Promise<void>;
  /** 새 작업을 더 받지 않고, 돌고 있는 것이 끝나면 닫는다(SIGTERM). */
  close(): Promise<void>;
  /** 지금 처리 중인 job 수. */
  active(): number;
}

/** 칸을 기다리는 끝. 죽은 작업을 거두는 `STALE_TASK_MS`(10분)와 정리 간격보다 길어야 그 칸이 비는 것을 본다. */
export const SLOT_WAIT_MS = 15 * 60_000;
export const SLOTLESS_CONCURRENCY = 4;
export { computerUserLock };
/** 읽기 오류로 미룬 job 을 다시 하는 간격의 상한. */
const READ_RETRY_MAX_MS = 60_000;

/** 같은 사용자의 컴퓨터 일은 하나씩 돈다: 뒤의 일 카드에 적는 까닭. */
export const BEHIND_QUEUED_LABEL = '앞 일이 끝나면 시작해요';

export function startWorkers(o: WorkersOptions): Workers {
  const prefix = o.prefix ?? DEFAULT_PREFIX;
  const setupDeps: SetupDeps = { db: o.db, redis: o.redis, workspace: o.workspace ?? noopWorkspace };
  const chatDeps: ChatDeps = { db: o.db, redis: o.redis, runTurn: o.runTurn };
  const lock = new UserLock(o.redis, { prefix });
  const busyRetryMs = o.busyRetryMs ?? 250;
  let active = 0;
  const counted =
    <A extends unknown[]>(process: (...args: A) => Promise<void>) =>
    async (...args: A): Promise<void> => {
      active++;
      try {
        // 지우는 중이거나 지웠거나 정지한 사용자의 job 은 시작하지 않는다(명세 16 §7, 21 §16.22).
        const { data, queueName } = args[0] as { data?: { userId?: string }; queueName?: string };
        const userId = data?.userId;
        // 정지한 사용자의 작업 job 은 돌려서 다음 단계에서 닫는다. 버리면 도는 중으로 남는다.
        // 세팅은 돌린다: 버리면 풀어도 worker 를 다시 켤 때까지 멈춰 있다. 지켜보기의 확인은 새로 시작하는 일이라 버린다.
        if (userId && (await isGone(o.db, userId)) && !((queueName === QUEUE_SETUP || ((queueName === QUEUE_COMPUTER || queueName === QUEUE_PC) && (data as ComputerJob).kind !== 'watch')) && (await isSuspended(o.db, userId)))) return;
        // job 의 모델 호출은 그 사용자의 사용량에서 깎는다. 깎지 않는 것은 부르는 자리가 `withoutUsage` 로 적는다(명세 21 §3).
        await (userId ? billUsage({ db: o.db, redis: o.redis, ...(o.now ? { now: o.now } : {}) }, userId, () => process(...args)) : process(...args));
      } finally {
        active--;
      }
    };

  const setup = new Worker<SetupJob>(QUEUE_SETUP, counted(async (job: Job<SetupJob>) => runSetup(setupDeps, job.data.userId)), {
    connection: o.redis.duplicate(),
    prefix,
    concurrency: 2,
  });

  const chat = new Worker<ChatJob>(
    QUEUE_CHAT,
    counted(async (job: Job<ChatJob>, token?: string) => {
      try {
        await lock.run(job.data.userId, async () => {
          o.onChatJob?.(job.data, 'start');
          try {
            await withModelPurpose('chat', () => handleChatJob(chatDeps, job.data));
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
    }),
    { connection: o.redis.duplicate(), prefix, concurrency: o.chatConcurrency ?? 4 },
  );

  // 컴퓨터 큐: 칸은 동시 2 이고, 칸과 사용자의 컴퓨터는 처음 쓸 때 잡는다. 한 사용자는 `TASKS_PER_USER` 개까지 함께 돈다(못 잡으면 queued 인 채로 잠깐 미룬다). 재시도는 없다.
  const computerLock = computerUserLock(o.redis, prefix);
  const taskLock = taskRunLock(o.redis, prefix);
  const takeRunSlot = userRunSlots(o.redis, prefix);
  const router: ModelRouter = o.router ?? {
    model: () => {
      throw new LlmNotConfiguredError('router');
    },
  };
  const slots = o.computerConcurrency ?? 2;
  const queueRedis = o.redis.duplicate();
  const eventsRedis = o.redis.duplicate();
  const queue = new Queue<ComputerJob>(QUEUE_COMPUTER, { connection: queueRedis, prefix });
  /** 아직 시작 전인 작업 카드에 기다리는 까닭을 적는다. `from` 을 주면 그 까닭이 적혀 있을 때만 바꾼다. */
  const tellWaiting = async ({ userId, taskId }: ComputerJob, label: string | null, from?: string): Promise<void> => {
    const [card] = await o.db.select({ id: cards.id, state: cards.state }).from(cards).where(and(eq(cards.taskId, taskId), isNull(cards.requestId))).limit(1);
    const state = card?.state as TaskCardState | undefined;
    if (!card || (state!.status !== 'queued' && state!.status !== 'provisioning') || state!.currentLabel === label || (from !== undefined && state!.currentLabel !== from)) return;
    await patchCard(o.db, o.redis, { userId, cardId: card.id, ops: [{ op: 'replace', path: '/currentLabel', value: label }] });
  };
  /** 같은 사용자의 화면을 넘긴 동안인가. */
  const behindTakeover = async ({ userId, taskId }: ComputerJob): Promise<boolean> => {
    const [open] = await o.db
      .select({ id: permissionRequests.id })
      .from(permissionRequests)
      .where(and(eq(permissionRequests.userId, userId), eq(permissionRequests.kind, 'takeover'), eq(permissionRequests.status, 'open'), ne(permissionRequests.taskId, taskId)))
      .limit(1);
    return open !== undefined;
  };
  const onFull = async (waiting: ComputerJob[]): Promise<void> => {
    for (const data of waiting) {
      if (data.kind !== 'resume') await tellWaiting(data, (await behindTakeover(data)) ? TAKEOVER_QUEUED_LABEL : SLOT_QUEUED_LABEL);
    }
  };
  const seat = scheduleSeat(o.redis, prefix);
  const keeper = slotKeeper({ db: o.db, redis: o.redis, queue, slots, seat, onFull });
  // 칸이 다 차면 새 job 은 뽑히지 않는다: 줄에 선 것을 큐 이벤트로 안다.
  const events = new QueueEvents(QUEUE_COMPUTER, { connection: eventsRedis, prefix });
  events.on('waiting', () => keeper.check());
  events.on('error', (err) => console.error('[worker]', err));
  // SIGTERM(close) 에서 허락을 기다리는 job 을 깨워 내린다.
  const stopping = new AbortController();
  const taskDeps = { stop: stopping.signal, db: o.db, redis: o.redis, router, computer: o.computer ?? unavailableComputer, ...(o.store ? { store: o.store } : {}), ...(o.extractor ? { extractor: o.extractor } : {}), stallMs: o.stallMs, loginStateSaveMs: o.loginStateSaveMs, maxSteps: o.maxSteps, permission: { ...o.permission, slots }, onHeld: keeper.check, ...(o.push ? { push: o.push } : {}), ...(o.vault ? { vault: o.vault, vaultRetryMs: o.vaultRetryMs } : {}), ...(o.wallet ? { wallet: o.wallet } : {}), ...(o.loginStates ? { loginStates: o.loginStates } : {}), ...(o.resumeQueue ? { resumeQueue: o.resumeQueue } : {}), ...(o.live ? { live: o.live } : {}), ...(o.features ? { features: o.features } : {}), ...(o.pc ? { pc: o.pc } : {}), ...(o.pcQueue ? { pcQueue: o.pcQueue } : {}) };
  // 같은 사용자의 둘째 작업이 250ms 마다 되돌아오지 않게 미룰수록 간격을 두 배씩 늘린다(상한 5초).
  const busyCount = new Map<string, number>();
  /** 같은 사용자의 새 일이나 답을 받은 다른 재개가 줄에 있다: 비킨 작업은 그 뒤에 잇는다. */
  const othersPending = async ({ userId, taskId }: ComputerJob): Promise<boolean> => {
    const jobs = await queue.getJobs(['active', 'waiting', 'delayed'], 0, -1, true);
    // 예약 작업은 자리를 기다릴 수 있다: 사용자의 재개가 그 뒤에 서지 않는다.
    const scheduled = await scheduledTaskIds(o.db, jobs.map((j) => j.data.taskId));
    for (const { data } of jobs) {
      if (data.kind === 'watch' || data.userId !== userId || data.taskId === taskId || scheduled.has(data.taskId)) continue;
      if (data.kind !== 'resume') return true;
      if ((await isResumable(o.db, data.taskId, data.requestId!)) && !(await isYielded(o.db, data.requestId!))) return true;
    }
    return false;
  };
  // 컴퓨터 칸이 다 찼을 때 다시 두드리는 간격(기본 2초).
  const slotRetryMs = Math.min(busyRetryMs * 8, 5_000);
  const slotWaitMs = o.slotWaitMs ?? SLOT_WAIT_MS;
  const readRetries = new Map<string, number>();
  /** 읽지 못해 시작하지 못한 job 을 점점 늦춰 다시 한다. 상태를 옮기지 않았고, 같은 id 로 남아 있어 겹쳐 쌓이지 않는다. */
  const deferRead = async (job: Job<ComputerJob>, token?: string): Promise<never> => {
    const n = readRetries.get(job.data.taskId) ?? 0;
    readRetries.set(job.data.taskId, n + 1);
    await job.moveToDelayed(Date.now() + Math.min(busyRetryMs * 2 ** n, READ_RETRY_MAX_MS), token);
    throw new DelayedError();
  };
  const computer = new Worker<SlotWaiting>(
    QUEUE_COMPUTER,
    counted(async (job: Job<SlotWaiting>, token?: string) => {
      const { taskId, requestId } = job.data;
      // 지켜보기의 확인: 작업이 아니라 칸 비키기의 셈에 넣지 않고, 기다리지 않는다.
      if (job.data.kind === 'watch') {
        if (!o.features) return;
        const features = o.features;
        const free = keeper.reserve();
        if (!free) {
          await job.moveToDelayed(Date.now() + slotRetryMs, token);
          throw new DelayedError();
        }
        return withModelPurpose('automations', () => runWatchJob(features, {
          computer: taskDeps.computer,
          ...(o.loginStates ? { loginStates: o.loginStates } : {}),
          seat,
          lock: computerLock,
          userBusy: async () => (await queue.getJobs(['waiting', 'delayed'], 0, 49, true)).some((j) => j.data.kind !== 'watch'),
          job: { automationId: taskId, userId: job.data.userId },
        })).finally(free);
      }
      const postpone = async (): Promise<never> => {
        const n = busyCount.get(job.data.taskId) ?? 0;
        busyCount.set(job.data.taskId, n + 1);
        await job.moveToDelayed(Date.now() + Math.min(busyRetryMs * 2 ** n, Math.max(busyRetryMs, 5_000)), token);
        throw new DelayedError();
      };
      // 돌리던 worker 가 죽어 돌아온 job.
      const stalled = job.stalledCounter > 0;
      const { slotBusySince: since, seatWaitSince } = job.data;
      // 예약에서 온 job: 자리 하나를 잡아야 돌고, 칸 대기는 15분이 아니라 「놓침」 기준이다.
      const scheduled = (await scheduledTaskIds(o.db, [taskId])).has(taskId);
      const flags = { waiting: since !== undefined || seatWaitSince !== undefined, giveUp: !scheduled && since !== undefined && Date.now() - since >= slotWaitMs };
      let release: (() => Promise<void>) | null = null;
      if (scheduled) {
        if (job.data.kind === 'resume') {
          if (!stalled && !(await isResumable(o.db, taskId, requestId!))) return;
        } else if (o.features && (await missIfLate(o.features.deps, taskId))) return;
        const [t] = await o.db.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, taskId));
        if (!t || t.status === 'succeeded' || t.status === 'failed') return;
        release = await seat.take(taskId);
        if (!release) {
          if (job.data.kind !== 'resume') await tellWaiting(job.data, SLOT_QUEUED_LABEL).catch((te) => console.error('[worker] 대기 안내 실패', { taskId }, te));
          await postpone();
        }
      }
      const seated = keeper.enter(job.data);
      const held: { computer: (() => Promise<void>) | null } = { computer: null };
      // 컴퓨터는 사용자당 하나다: 사용자의 잠금을 먼저 잡고 칸을 잡는다.
      const take = async (): Promise<'mine' | 'full' | null> => {
        held.computer ??= await computerLock.tryAcquire(job.data.userId);
        if (!held.computer) return 'mine';
        return seated.take() ? null : 'full';
      };
      const slot = { ...flags, take };
      let noSlot: NoSlot | undefined;
      try {
        // 이미 이어 갔거나 끝난 재개는 락을 다투지 않고 끝낸다.
        if (!stalled && job.data.kind === 'resume' && !(await isResumable(o.db, taskId, requestId!))) return;
        // 비킨 작업의 재개는 사용자의 다른 일이 컴퓨터를 놓은 뒤에 잇는다(그 일을 비키게 하지 않는다).
        const yielded = job.data.kind === 'resume' && (await isYielded(o.db, requestId!));
        if (yielded && (await othersPending(job.data))) await postpone();
        let unlockTask: (() => Promise<void>) | null = null;
        let unlockRun: (() => Promise<void>) | null = null;
        try {
          unlockTask = await taskLock.tryAcquire(taskId);
          unlockRun = unlockTask && (await takeRunSlot(job.data.userId));
          if (!unlockRun) throw new LockBusy(job.data.userId);
          o.onComputerJob?.(job.data, 'start');
          try {
            busyCount.delete(job.data.taskId);
            // 컴퓨터를 기다리는 작업은 적힌 까닭을 그대로 둔다.
            if (!job.data.mineWaiting) await tellWaiting(job.data, null, BEHIND_QUEUED_LABEL);
            if (stalled) await reclaimStalledTask(taskDeps, taskId);
            noSlot = (await withModelPurpose('task', () => (job.data.kind === 'resume' ? resumeTask(taskDeps, taskId, requestId!, slot) : runTask(taskDeps, taskId, slot)))) ?? undefined;
            readRetries.delete(job.data.taskId);
          } finally {
            o.onComputerJob?.(job.data, 'end');
          }
        } finally {
          await held.computer?.();
          await unlockRun?.();
          await unlockTask?.();
        }
        if (noSlot) {
          // 도중에 내려놓은 작업은 `queued` 다: 재개 job 도 처음 시작하는 job 으로 바꾼다.
          const [t] = await o.db.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, taskId));
          const base: SlotWaiting = { ...job.data };
          if (t?.status === 'queued') {
            delete base.kind;
            delete base.requestId;
          }
          const mark =
            noSlot === 'full' ? { seatWaitSince: base.seatWaitSince ?? Date.now() } : noSlot === 'busy' ? { slotBusySince: base.slotBusySince ?? Date.now() } : { mineWaiting: true };
          // 사용자의 컴퓨터를 기다리는 것은 칸 대기가 아니다: 남의 대기를 비키게 하지 않는다.
          if (noSlot === 'mine') delete base.seatWaitSince;
          await job.updateData({ ...base, ...mark });
          const label = (await behindTakeover(base)) ? TAKEOVER_QUEUED_LABEL : noSlot === 'mine' ? BEHIND_QUEUED_LABEL : SLOT_QUEUED_LABEL;
          if (base.kind !== 'resume') await tellWaiting(base, label).catch((te) => console.error('[worker] 대기 안내 실패', { taskId }, te));
          // 사용자의 컴퓨터를 달라고 했다: 쥔 job 이 허락 대기 중이면 비켜 준다. 구독 전에 쏜 신호는 사라지므로 미룰 때마다 다시 알린다.
          // 예약 job 과 비켰던 작업의 재개는 남의 대기를 내리지 않는다.
          if (noSlot === 'mine' && !yielded && !scheduled) await o.redis.publish(preemptChannel(job.data.userId), taskId).catch((pe) => console.error('[worker] 비켜 달라는 신호 실패', { taskId }, pe));
          await job.moveToDelayed(Date.now() + (noSlot === 'mine' ? Math.min(busyRetryMs * 4, slotRetryMs) : slotRetryMs), token);
          // 칸이 다 차 있으면 쥔 대기가 비켜야 할 수 있다.
          keeper.check();
          throw new DelayedError();
        }
      } catch (e) {
        if (e instanceof ReadDeferred) await deferRead(job, token);
        if (!(e instanceof LockBusy)) throw e;
        // 같은 작업을 쥔 job 이 있거나 사용자의 도는 자리가 다 찼다. 컴퓨터를 달라는 것이 아니라 아무도 비키게 하지 않는다.
        if (job.data.kind !== 'resume') {
          await (async () => tellWaiting(job.data, (await behindTakeover(job.data)) ? TAKEOVER_QUEUED_LABEL : BEHIND_QUEUED_LABEL))().catch((te) => console.error('[worker] 대기 안내 실패', { taskId }, te));
        }
        await postpone();
      } finally {
        seated.leave();
        await release?.();
        if (scheduled && o.features) await followRun(o.features.deps, taskId).catch((e) => console.error('[worker] 예약 실행 맞추기 실패', { taskId }, e));
      }
    }),
    { connection: o.redis.duplicate(), prefix, concurrency: slots + (o.slotlessConcurrency ?? SLOTLESS_CONCURRENCY), ...(o.stalledIntervalMs ? { stalledInterval: o.stalledIntervalMs } : {}) },
  );

  // 피클끼리 대화: 동시 2, 한 사용자는 하나씩. 대화의 잠금과 컴퓨터 칸은 쓰지 않는다(명세 05 §9).
  const peerQueueRedis = o.redis.duplicate();
  const peerQueues = createPeerQueues(peerQueueRedis, { prefix });
  const now = o.now ?? (() => new Date());
  const peerDeps: PeerDeps = { db: o.db, redis: o.redis, now, transport: peerQueues.peerTransport, tasks: o.peerTasks ?? NO_PEER_TASKS, changed: peerQueues.peerChanged };
  const notifyDeps: PeerNotifyDeps = { db: o.db, redis: o.redis, now, ...(o.push ? { push: o.push } : {}) };
  const peerLock = new UserLock(o.redis, { prefix, name: 'peer-lock', queue: false });
  const speaker = o.speaker;
  const peer = speaker
    ? new Worker<PeerJob>(
        QUEUE_PEER,
        counted(async (job: Job<PeerJob>, token?: string) => {
          if (job.data.report) {
            const reader = o.features ? { router: o.features.deps.router, personalDataProviders: o.features.deps.connect.personalDataProviders } : {};
            await withModelPurpose('read', () => reportErrand({ db: o.db, redis: o.redis, now, ...reader }, job.data.errandId));
            return;
          }
          const [e] = await o.db.select({ turn: peerErrands.turnUserId, requester: peerErrands.requesterId }).from(peerErrands).where(eq(peerErrands.id, job.data.errandId));
          if (!e || (await isGone(o.db, e.turn))) return;
          // 소진이면 내 쪽 말하기가 멈춘다. 용건은 기존 만료를 따른다(명세 21 §3).
          if (e.turn === e.requester && !(await ensureUsage(o.db, o.redis, e.turn, now()))) return;
          try {
            const talk = () => withModelPurpose('peer', () => runPeerTurn(peerDeps, speaker, job.data.errandId, e.turn));
            // 내가 시작한 용건의 내 쪽 말하기만 깎는다. 남이 시작한 용건에 답하는 것은 아니다.
            await peerLock.run(e.turn, () => (e.turn === e.requester ? billUsage(peerDeps, e.turn, talk) : withoutUsage('peer_incoming', talk)));
          } catch (err) {
            if (!(err instanceof LockBusy)) throw err;
            await job.moveToDelayed(Date.now() + busyRetryMs, token);
            throw new DelayedError();
          }
        }),
        { connection: o.redis.duplicate(), prefix, concurrency: 2 },
      )
    : null;
  // 카드는 차례대로 맞춘다.
  const peerNotify = new Worker<PeerNotifyJob>(QUEUE_PEER_NOTIFY, counted(async (job: Job<PeerNotifyJob>) => {
    await syncPeerCards(notifyDeps, job.data);
    // 끝난 용건의 답은 읽는 모델이 만든다: 카드를 맞추는 줄을 막지 않게 `peer` 큐에서 한다.
    if (job.data.kind === 'closed') await peerQueues.peer.add('report', { errandId: job.data.errandId, report: true }, { jobId: `peer-report-${job.data.errandId}` });
  }), {
    connection: o.redis.duplicate(),
    prefix,
    concurrency: 1,
  });

  // api 가 맡긴 알림.
  const notice = new Worker<NoticeJob>(QUEUE_NOTICE, counted(async (job: Job<NoticeJob>) => runNoticeJob({ db: o.db, redis: o.redis, ...(o.push ? { push: o.push } : {}) }, job.data)), { connection: o.redis.duplicate(), prefix, concurrency: 1 });
  notice.on('error', (err) => console.error('[worker]', err));
  notice.on('failed', (job, err) => {
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) console.error('[worker] 알림 실패', job.data.kind, err.name);
  });

  const features = o.features;
  const featureWorker = <J>(name: string, concurrency: number, process: (data: J) => Promise<void>): Worker<J> => {
    const w = new Worker<J>(name, counted(async (job: Job<J>) => withModelPurpose(name, () => process(job.data))), { connection: o.redis.duplicate(), prefix, concurrency });
    w.on('error', (err) => console.error('[worker]', err));
    w.on('failed', (job, err) => console.error('[worker] 작업 실패', { queue: name, data: job?.data }, name === QUEUE_PHONE ? errorKind(err) : err));
    return w;
  };
  const featureWorkers = features
    ? [
        featureWorker<ConnectJob>(QUEUE_CONNECT, 2, (job) => runConnectJob(features, job)),
        featureWorker<ReadJob>(QUEUE_READ, 2, async (job) => void (await features.list.find((m) => m.readJob)?.readJob!(features.deps, job))),
        featureWorker<SyncJob>(QUEUE_SYNC, 1, async (job) => void (await features.list.find((m) => m.syncJob)?.syncJob!(features.deps, job))),
        featureWorker<ScheduleJob>(QUEUE_SCHEDULE, 2, (job) => runScheduleJob(features, job)),
        featureWorker<PhoneJob>(QUEUE_PHONE, 1, (job) => runPhoneJob(features, job)),
        featureWorker<AutomationJob>(QUEUE_AUTOMATIONS, 2, (job) => runAutomationJob(features, job)),
      ]
    : [];

  const phoneKey = o.phoneIdentityKey;
  const phonebook = phoneKey ? featureWorker<PhonebookMatchJob>(QUEUE_PHONEBOOK, 1, (job) => matchPhonebook({ ...peerDeps, secret: phoneKey }, job)) : null;

  for (const w of [peer, peerNotify]) w?.on('error', (err) => console.error('[worker]', err));
  peer?.on('failed', (job, err) => console.error('[worker] 대화 차례 실패', job?.data, err));
  peerNotify.on('failed', (job, err) => console.error('[worker] 용건 카드 맞추기 실패', job?.data, err));

  // 내 PC 작업: 서버 컴퓨터 칸을 쓰지 않는다. 한 사용자의 PC 일은 하나씩 한다.
  const pcLock = new UserLock(o.redis, { prefix, name: 'pc-lock', ttlMs: 60_000, queue: false });
  const pcWorker = o.pc
    ? new Worker<ComputerJob>(
        QUEUE_PC,
        counted(async (job: Job<ComputerJob>, token?: string) => {
          const { taskId, userId, requestId } = job.data;
          try {
            await pcLock.run(userId, async () => {
              if (job.stalledCounter > 0) await reclaimStalledTask(taskDeps, taskId);
              await withModelPurpose('task', () => (job.data.kind === 'resume' ? resumeTask(taskDeps, taskId, requestId!) : runTask(taskDeps, taskId)));
              readRetries.delete(taskId);
            });
          } catch (e) {
            if (e instanceof ReadDeferred) await deferRead(job, token);
            if (!(e instanceof LockBusy)) throw e;
            await job.moveToDelayed(Date.now() + Math.min(busyRetryMs * 4, 5_000), token);
            throw new DelayedError();
          }
        }),
        { connection: o.redis.duplicate(), prefix, concurrency: 4, ...(o.stalledIntervalMs ? { stalledInterval: o.stalledIntervalMs } : {}) },
      )
    : null;
  pcWorker?.on('error', (err) => console.error('[worker]', err));
  pcWorker?.on('failed', (job, err) => console.error('[worker] PC 작업 실패', job?.data, err));
  const wake = async (userId?: string): Promise<void> => {
    if (o.pc && o.resumeQueue) await wakePcWaits({ db: o.db, redis: o.redis, queue: o.resumeQueue, now }, userId);
  };
  const online = o.pc ? subscriberConnection(o.redis) : null;
  online?.on('message', (_channel: string, raw: string) => void wake((JSON.parse(raw) as PcOnline).userId).catch((e) => console.error('[worker] PC 기다림 잇기 실패', e)));
  void online?.subscribe(PC_ONLINE_CHANNEL);

  for (const w of [setup, chat, computer]) w.on('error', (err) => console.error('[worker]', err));
  setup.on('failed', (job, err) => console.error('[worker] 세팅 실패', job?.data, err));
  chat.on('failed', (job, err) => console.error('[worker] 대화 작업 실패', job?.data, err));
  computer.on('failed', (job, err) => console.error('[worker] 컴퓨터 작업 실패', job?.data, err));

  return {
    setup,
    chat,
    computer,
    peer,
    peerNotify,
    notice,
    peerDeps,
    sweepPeer: () => sweepPeer(peerDeps, { notify: notifyDeps, ...(speaker ? { queue: peerQueues.peer } : {}) }),
    sweepPc: async () => {
      await wake();
      await sweepPcCommands(o.db, now());
    },
    sweepBirthdays: () => sweepBirthdays({ db: o.db, redis: o.redis, ...(o.push ? { push: o.push } : {}) }, new Date(now())),
    sweepFeatures: async () => void (features && (await sweepFeatures(features))),
    active: () => active,
    close: async () => {
      stopping.abort();
      await Promise.all([setup.close(), chat.close(), computer.close(), pcWorker?.close(), events.close(), peer?.close(), peerNotify.close(), notice.close(), phonebook?.close(), ...featureWorkers.map((w) => w.close())]);
      await keeper.settled();
      await queue.close();
      await peerQueues.close();
      peerQueueRedis.disconnect();
      queueRedis.disconnect();
      eventsRedis.disconnect();
      online?.disconnect();
    },
  };
}
