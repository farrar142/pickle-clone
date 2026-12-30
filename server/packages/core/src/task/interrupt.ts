/**
 * 도는 작업에 채팅 말(취소·변경)을 전하고 읽는다(둘째 조각 명세 §4 「도는 작업의 취소·변경」).
 * 쓰는 쪽은 작업 행을 잠그고 상태를 본 뒤 정하고, 읽는 쪽(작업 job)은 정해진 지점에서만 `tasks.interrupt` 를 본다.
 */
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { saidText } from '@pickle/protocol';
import { logFailure, type RunningTask } from '@pickle/agent';
import { cards, messages, permissionRequests, tasks, type Db, notRewound } from '@pickle/db';
import { interruptTask as interrupt, type InterruptDeps, type InterruptInput, type InterruptKind, type TaskCardState } from '@pickle/events';

export { ACTION_TOOLS, actionsDone, everApproved, type InterruptInput, type InterruptKind, type ResumeQueue, type Stopped } from '@pickle/events';

/** 말을 작업에 전한다. 끝났거나 마지막 답을 내는 중이라 닿지 않으면 false. */
export const interruptTask = (deps: Omit<InterruptDeps, 'log'>, o: InterruptInput): Promise<boolean> => interrupt({ ...deps, log: logFailure }, o);

const notSealed = sql`coalesce(${tasks.interrupt}->>'kind', '') <> 'sealed'`;

/** 말이 닿을 수 있는, 열린 허락 요청이 없는 작업. */
export async function runningTasks(db: Db, userId: string): Promise<RunningTask[]> {
  const rows = await db
    .select({ taskId: tasks.id, title: tasks.title, peerErrandId: tasks.peerErrandId, state: cards.state, body: messages.body })
    .from(tasks)
    .leftJoin(cards, and(eq(cards.taskId, tasks.id), isNull(cards.requestId)))
    .leftJoin(messages, and(eq(messages.id, tasks.messageId), notRewound))
    .where(
      and(
        eq(tasks.userId, userId),
        inArray(tasks.status, ['queued', 'provisioning', 'running', 'awaiting_permission']),
        notSealed,
        sql`not exists (select 1 from ${permissionRequests} where ${permissionRequests.taskId} = ${tasks.id} and ${permissionRequests.status} = 'open')`,
      ),
    )
    .orderBy(asc(tasks.queuedAt));
  return rows.map((r) => ({
    taskId: r.taskId,
    title: r.title ?? '작업',
    // 부탁 작업의 시작 말·단계 줄은 주 대화에 싣지 않는다.
    asked: r.peerErrandId ? '' : saidText(r.body),
    step: r.peerErrandId ? null : ((r.state as TaskCardState | null)?.currentLabel ?? null),
  }));
}

/** 그만두라는 말이 와 있으면 가져가며 봉인한다: 그 뒤의 말은 새 대화가 받는다. */
export async function takeCancel(db: Db, taskId: string): Promise<boolean> {
  const rows = await db
    .update(tasks)
    .set({ interrupt: { kind: 'sealed' } })
    .where(and(eq(tasks.id, taskId), sql`${tasks.interrupt}->>'kind' = 'cancel'`))
    .returning({ id: tasks.id });
  return rows.length > 0;
}

export async function pendingInterrupt(db: Db, taskId: string): Promise<InterruptKind | null> {
  const [t] = await db.select({ interrupt: tasks.interrupt }).from(tasks).where(eq(tasks.id, taskId)).limit(1);
  const kind = t?.interrupt?.kind;
  return kind === 'cancel' || kind === 'change' ? kind : null;
}

/** 모델을 부르기 직전에 읽는다. `change` 는 가져가며 비우고, `cancel` 은 가져가며 봉인한다. */
export async function takeInterrupt(db: Db, taskId: string): Promise<{ kind: 'cancel' } | { kind: 'change'; texts: string[] } | null> {
  return db.transaction(async (tx) => {
    const [t] = await tx.select({ interrupt: tasks.interrupt }).from(tasks).where(eq(tasks.id, taskId)).for('no key update').limit(1);
    const i = t?.interrupt;
    if (i?.kind === 'cancel') {
      await tx.update(tasks).set({ interrupt: { kind: 'sealed' } }).where(eq(tasks.id, taskId));
      return { kind: 'cancel' as const };
    }
    if (i?.kind !== 'change') return null;
    await tx.update(tasks).set({ interrupt: null }).where(eq(tasks.id, taskId));
    return { kind: 'change' as const, texts: i.texts };
  });
}

/** 마지막 답을 내기 직전의 봉인. 그사이 말이 왔으면 false. */
export async function sealTask(db: Db, taskId: string): Promise<boolean> {
  const rows = await db
    .update(tasks)
    .set({ interrupt: { kind: 'sealed' } })
    .where(and(eq(tasks.id, taskId), eq(tasks.status, 'running'), isNull(tasks.interrupt)))
    .returning({ id: tasks.id });
  return rows.length > 0;
}
