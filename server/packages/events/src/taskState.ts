import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { tasks, type DbExecutor } from '@pickle/db';

export type TaskStatus = 'queued' | 'provisioning' | 'running' | 'awaiting_permission' | 'succeeded' | 'failed';

/** 작업 상태 기계(명세 §8): queued → provisioning → running → succeeded|failed. 대기·준비 중에도 실패로, 그만두라는 말에는 `succeeded` 로 닫는다. */
const NEXT: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  queued: ['provisioning', 'failed', 'succeeded'],
  // `queued`·`awaiting_permission` 으로 돌아가는 것은 도구를 하나도 실행하기 전에 물러난 때뿐이다(칸이 다 참·worker 죽음).
  provisioning: ['running', 'failed', 'succeeded', 'queued', 'awaiting_permission'],
  running: ['succeeded', 'failed', 'awaiting_permission', 'queued'],
  // `running` → `queued` 는 내 PC 로 옮겨 `pc-task` 큐에 다시 설 때뿐이다(명세 08 §7).
  // 허락 대기는 답이 올 때까지 남는다. 실패로 가는 것은 직접 조작을 기다리던 화면이 닫힌 때뿐이다(넷째 조각 명세 §6).
  // `succeeded` 는 새 부탁이 대신해 닫는 길이다(명세 §6 「채팅으로 한 답」).
  awaiting_permission: ['running', 'provisioning', 'succeeded', 'failed'],
  succeeded: [],
  failed: [],
};

export const ACTIVE_STATUSES: readonly TaskStatus[] = ['queued', 'provisioning', 'running', 'awaiting_permission'];

export const isTerminal = (s: TaskStatus): boolean => NEXT[s].length === 0;
export const canTransition = (from: TaskStatus, to: TaskStatus): boolean => NEXT[from].includes(to);

export interface TransitionExtra {
  errorCode?: string;
  startedAt?: Date;
  finishedAt?: Date;
  /** 취소·변경 말이 와 있으면 바꾸지 않는다(허락 카드를 띄우는 전이). */
  unlessInterrupted?: boolean;
  /** 엔진이 비어 있을 때만 적는다. */
  engine?: string;
}

/** 사용자가 취소를 요청했다고 적는다. 처음 요청한 때를 남긴다. */
export const cancelRequested = (at: Date) => sql`coalesce(${tasks.cancelRequestedAt}, ${at.toISOString()}::timestamptz)`;

/**
 * 조건부로 상태를 바꾼다(`WHERE status IN (…가능한 이전 상태)`). 이미 다른 상태면 false — 같은 전이를 두 번 하거나
 * 끝난 작업을 되살리지 못한다. 끝난 작업의 이력(handoff·resume)은 지운다. 트랜잭션(`tx`)을 주면 그 안에서 바꾼다.
 */
export async function transitionTask(db: DbExecutor, taskId: string, to: TaskStatus, extra: TransitionExtra = {}): Promise<boolean> {
  const from = (Object.keys(NEXT) as TaskStatus[]).filter((f) => canTransition(f, to));
  const rows = await db
    .update(tasks)
    .set({
      status: to,
      ...(extra.errorCode !== undefined ? { errorCode: extra.errorCode } : {}),
      ...(extra.startedAt ? { startedAt: extra.startedAt } : {}),
      ...(extra.finishedAt ? { finishedAt: extra.finishedAt } : {}),
      ...(extra.engine ? { engine: extra.engine } : {}),
      heartbeatAt: new Date(),
      // 사용자가 취소를 요청한 작업이 닫히면 취소로 닫은 것이다(명세 16 §5). 요청 없는 시스템의 정리는 남기지 않는다.
      ...(isTerminal(to) ? { handoff: null, resume: null, interrupt: null, cancelledAt: sql`case when ${tasks.cancelRequestedAt} is not null then ${(extra.finishedAt ?? new Date()).toISOString()}::timestamptz end` } : {}),
    })
    .where(and(eq(tasks.id, taskId), inArray(tasks.status, from), extra.unlessInterrupted ? isNull(tasks.interrupt) : undefined))
    .returning({ id: tasks.id });
  return rows.length > 0;
}
