/**
 * 컴퓨터 칸 지키기(02-autonomy §8 「칸」). 컨테이너를 쥔 대기는 job 이 끝나지 않아 칸을 차지한다.
 * 칸이 다 찼는데 줄에 선 일이 있으면 쥔 허락·입력 대기 하나를 비키게 한다. 인증번호 대기는 화면을 잃으면 번호를 못 쓰니, 직접 조작은 이어 갈 수 없으니 비키지 않는다.
 */
import { and, asc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Queue } from 'bullmq';
import { permissionRequests, type Db } from '@pickle/db';
import { permissionChannel } from '@pickle/events';
import type { ComputerJob } from '@pickle/queues';
import { isResumable, isYielded, releaseContainer } from './permission.js';

export interface SlotKeeper {
  /** 컴퓨터 job 하나가 칸을 얻었다. 돌려받은 함수로 놓는다. */
  enter(job: ComputerJob): () => void;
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
  /** 칸이 다 찼고 비킬 것도 없어 줄에 그대로 남는 job 들. */
  onFull?: (waiting: ComputerJob[]) => Promise<void>;
}): SlotKeeper {
  const active = new Set<ComputerJob>();
  /** 비키라고 한 작업. 그 job 이 칸을 놓기 전에는 더 비키게 하지 않는다. */
  let yielding: string | null = null;
  let chain: Promise<void> = Promise.resolve();

  const yieldOne = async (): Promise<void> => {
    if (active.size < o.slots) return;
    const running = [...active];
    if (yielding && running.some((j) => j.taskId === yielding)) return;
    const waiting = await o.queue.getJobs(['waiting', 'delayed'], 0, 49, true);
    if (waiting.length === 0) return;
    const now = new Date();
    const open = await o.db
      .select({ requestId: permissionRequests.id, taskId: permissionRequests.taskId, userId: permissionRequests.userId })
      .from(permissionRequests)
      .where(and(eq(permissionRequests.status, 'open'), isNull(permissionRequests.containerReleasedAt), gt(permissionRequests.holdUntil, now), ne(permissionRequests.kind, 'takeover'), sql`coalesce(${permissionRequests.vault}->>'form', '') <> 'code'`))
      .orderBy(asc(permissionRequests.createdAt));
    const held = open.filter((h) => running.some((j) => j.taskId === h.taskId));
    const stay = async (): Promise<void> => o.onFull?.(waiting.map((j) => j.data));
    if (held.length === 0) return stay();
    for (const { data } of waiting) {
      // 할 일이 없는 재개 job 때문에는 비키지 않는다.
      if (data.kind === 'resume' && !(await isResumable(o.db, data.taskId, data.requestId!))) continue;
      // 같은 사용자의 것이 먼저다. 그 사용자가 일하는 중이면 칸이 나도 못 돌아 비킬 까닭이 없다.
      // 비킨 작업의 재개는 같은 사용자의 일을 비키게 하지 않는다.
      const yielded = data.kind === 'resume' && (await isYielded(o.db, data.requestId!));
      const mine = yielded ? undefined : held.find((h) => h.userId === data.userId && h.taskId !== data.taskId);
      const victim = mine ?? (running.some((j) => j.userId === data.userId) ? undefined : held[0]);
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

  return {
    enter(job) {
      active.add(job);
      if (active.size >= o.slots) check();
      return () => void active.delete(job);
    },
    check,
    settled: () => chain,
  };
}
