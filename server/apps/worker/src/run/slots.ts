/**
 * 컴퓨터 칸 지키기(02-autonomy §8 「칸」). 칸은 job 이 컴퓨터를 처음 쓸 때 잡는다. 컨테이너를 쥔 대기는 job 이 끝나지 않아 칸을 차지한다.
 * 칸이 다 찼는데 줄에 선 일이 있으면 쥔 허락·입력 대기 하나를 비키게 한다. 직접 조작을 마친 화면은 같은 사용자의 일에만 비킨다. 인증번호 대기는 화면을 잃으면 번호를 못 쓰니, 직접 조작은 이어 갈 수 없으니 비키지 않는다.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Queue } from 'bullmq';
import { permissionRequests, type Db } from '@pickle/db';
import { permissionChannel } from '@pickle/events';
import type { ComputerJob } from '@pickle/queues';
import { drivenTasks, isResumable, isYielded, releaseContainer } from '@pickle/core/task/permission.js';
import { scheduledTaskIds } from '@pickle/core/schedule/taskRun.js';

const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;
const RENEW = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;

/**
 * 예약 작업의 자리 하나(명세 06 §5): 서버 전체에서 예약에서 온 job 은 이것을 쥐어야 돈다.
 * 다른 컴퓨터는 사용자가 지금 맡기는 일의 몫이다. 쥔 worker 가 죽으면 수명이 지나 풀린다.
 */
export interface ScheduleSeat {
  /** 잡았으면 놓는 함수, 남이 쥐고 있으면 null. */
  take(taskId: string): Promise<(() => Promise<void>) | null>;
  /** 쥔 작업 id. */
  holder(): Promise<string | null>;
}

export function scheduleSeat(redis: Redis, prefix: string, ttlMs = 60_000): ScheduleSeat {
  const key = `${prefix}:schedule-seat`;
  return {
    async take(taskId) {
      const token = `${taskId}:${randomUUID()}`;
      if ((await redis.set(key, token, 'PX', ttlMs, 'NX')) !== 'OK') return null;
      const renew = setInterval(() => void redis.eval(RENEW, 1, key, token, String(ttlMs)).catch(() => {}), ttlMs / 2);
      return async () => {
        clearInterval(renew);
        await redis.eval(RELEASE, 1, key, token).catch(() => {});
      };
    },
    holder: async () => (await redis.get(key))?.split(':')[0] ?? null,
  };
}

export interface Seat {
  /** 칸을 잡는다(이미 쥐었으면 참). 다 찼으면 거짓. */
  take(): boolean;
  /** job 이 끝났다: 쥔 칸을 놓는다. */
  leave(): void;
}

/** 칸이 나기를 기다리는 job 에 남긴 표시. */
export type SlotWaiting = ComputerJob & {
  /** launcher 칸이 차 처음 미룬 때. 기다림의 끝(15분)을 센다. */
  slotBusySince?: number;
  /** 이 worker 의 칸이 차 처음 미룬 때. 끝이 없고, 칸이 나면 이 순서로 깨운다. */
  seatWaitSince?: number; mineWaiting?: boolean;
};

export const slotWaitingSince = (j: SlotWaiting): number | undefined => j.seatWaitSince ?? j.slotBusySince;

export interface SlotKeeper {
  /** 컴퓨터 큐의 job 하나가 돌기 시작했다. 칸은 아직 쥐지 않는다. */
  enter(job: ComputerJob): Seat;
  /** 지켜보기의 확인이 칸 하나를 잡는다. 다 찼으면 null, 아니면 놓는 함수. 작업이 아니라 비키기의 사용자 셈에 들지 않는다. */
  reserve(): (() => void) | null;
  /** 줄이나 쥔 대기가 바뀌었다: 비킬 것이 있는지 본다. */
  check(): void;
  /** 돌고 있는 확인이 끝나기를 기다린다. */
  settled(): Promise<void>;
}

export const SLOT_QUEUED_LABEL = '컴퓨터 자리가 나면 시작해요';

export function slotKeeper(o: {
  db: Db;
  redis: Redis;
  queue: Queue<ComputerJob>;
  slots: number;
  /** 예약 작업의 자리. 잡지 못할 예약 job 은 대기로 세지 않는다. */
  seat?: ScheduleSeat;
  /** 칸이 다 찼고 비킬 것도 없어 줄에 그대로 남는 job 들. */
  onFull?: (waiting: ComputerJob[]) => Promise<void>;
}): SlotKeeper {
  /** 도는 job 과 그 가운데 칸을 쥔 job. */
  const running = new Set<ComputerJob>();
  const holders = new Set<ComputerJob | { kind: 'watch'; taskId?: undefined; userId?: undefined }>();
  /** 비키라고 한 작업. 그 job 이 칸을 놓기 전에는 더 비키게 하지 않는다. */
  let yielding: string | null = null;
  let chain: Promise<void> = Promise.resolve();

  const yieldOne = async (): Promise<void> => {
    if (holders.size < o.slots) return;
    const working = [...running];
    const holding = [...holders];
    if (yielding && holding.some((j) => j.taskId === yielding)) return;
    // 지켜보기의 확인 때문에는 남의 대기를 내리지 않는다(명세 11 §9).
    // 칸을 달라고 한 job 만 센다: 줄의 다른 job 은 칸 없이 돌 수 있다.
    const queued = (await o.queue.getJobs(['waiting', 'delayed'], 0, -1, true)).filter((j) => j.data.kind !== 'watch' && slotWaitingSince(j.data) !== undefined);
    const scheduled = await scheduledTaskIds(o.db, queued.map((j) => j.data.taskId));
    const holder = scheduled.size > 0 ? await o.seat?.holder() : null;
    // 자리를 못 얻는 예약 job 때문에는 남의 대기를 내리지 않는다. 같은 사용자의 것도 예약 job 은 비키게 하지 않는다.
    const waiting = queued.filter(({ data }) => !scheduled.has(data.taskId) || ((!holder || holder === data.taskId) && !working.some((j) => j.userId === data.userId)));
    if (waiting.length === 0) return;
    const now = new Date();
    const open = await o.db
      .select({ requestId: permissionRequests.id, taskId: permissionRequests.taskId, userId: permissionRequests.userId })
      .from(permissionRequests)
      .where(and(eq(permissionRequests.status, 'open'), isNull(permissionRequests.containerReleasedAt), gt(permissionRequests.holdUntil, now), ne(permissionRequests.kind, 'takeover'), sql`coalesce(${permissionRequests.vault}->>'form', '') <> 'code'`))
      .orderBy(asc(permissionRequests.createdAt));
    const held = open.filter((h) => holding.some((j) => j.taskId === h.taskId));
    const stay = async (): Promise<void> => o.onFull?.(waiting.map((j) => j.data));
    if (held.length === 0) return stay();
    // 직접 조작을 마친 화면은 다른 사용자의 줄 선 일에 내주지 않는다: 그 일은 쥘 시간이 끝날 때까지 줄에서 기다린다.
    const driven = await drivenTasks(o.db, held.map((h) => h.taskId));
    for (const { data } of waiting) {
      // 할 일이 없는 재개 job 때문에는 비키지 않는다.
      if (data.kind === 'resume' && !(await isResumable(o.db, data.taskId, data.requestId!))) continue;
      // 같은 사용자의 것이 먼저다. 그 사용자가 일하는 중이면 칸이 나도 못 돌아 비킬 까닭이 없다.
      // 비킨 작업의 재개는 같은 사용자의 일을 비키게 하지 않는다.
      const yielded = data.kind === 'resume' && (await isYielded(o.db, data.requestId!));
      const mine = yielded ? undefined : held.find((h) => h.userId === data.userId && h.taskId !== data.taskId);
      const victim = mine ?? (working.some((j) => j.userId === data.userId) ? undefined : held.find((h) => !driven.has(h.taskId)));
      if (!victim) continue;
      // 그 사이에 답이 왔으면 아무것도 내리지 않는다(그 job 은 일을 이어 간다).
      if (!(await releaseContainer(o.db, victim.requestId, now))) continue;
      yielding = victim.taskId;
      await o.redis.publish(permissionChannel(victim.taskId), victim.requestId);
      return;
    }
    await stay();
  };

  const check = (): void => {
    chain = chain.then(yieldOne).catch((e) => console.error('[worker] 칸 비키기 실패', (e as Error).message));
  };

  /** 칸이 났다: 가장 오래 기다린 job 을 다시 두드릴 때를 기다리지 않고 깨운다. */
  const wakeOne = async (): Promise<void> => {
    const since = (j: { data: ComputerJob }) => slotWaitingSince(j.data);
    const waiting = (await o.queue.getJobs(['delayed'], 0, -1, true)).filter((j) => since(j) !== undefined).sort((a, b) => since(a)! - since(b)!);
    // 그 사이에 스스로 깨어난 job 은 그대로 둔다.
    await waiting[0]?.promote().catch(() => {});
  };

  const free = (seatOf: Parameters<typeof holders.delete>[0]): void => {
    if (holders.delete(seatOf)) chain = chain.then(wakeOne).catch((e) => console.error('[worker] 기다리는 작업 깨우기 실패', (e as Error).message));
  };

  return {
    reserve() {
      if (holders.size >= o.slots) return null;
      const watch = { kind: 'watch' as const };
      holders.add(watch);
      return () => free(watch);
    },
    enter(job) {
      running.add(job);
      return {
        take() {
          if (holders.has(job)) return true;
          if (holders.size >= o.slots) return false;
          holders.add(job);
          if (holders.size >= o.slots) check();
          return true;
        },
        leave() {
          running.delete(job);
          free(job);
        },
      };
    },
    check,
    settled: () => chain,
  };
}
