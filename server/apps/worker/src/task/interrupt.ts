/**
 * 도는 작업에 채팅 말(취소·변경)을 전하고 읽는다(둘째 조각 명세 §4 「도는 작업의 취소·변경」).
 * 쓰는 쪽은 작업 행을 잠그고 상태를 본 뒤 정하고, 읽는 쪽(작업 job)은 정해진 지점에서만 `tasks.interrupt` 를 본다.
 */
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { saidText } from '@pickle/protocol';
import { logFailure, type RunningTask } from '@pickle/agent';
import { cards, messages, permissionRequests, taskSteps, tasks, type Db, type DbExecutor } from '@pickle/db';
import { announcePermissionAnswer, applyPermissionAnswerTx, declinesOption, patchCardTx, postMessageTx, publishEnvelope, reportPeerTask, type Envelope, type TaskCardState } from '@pickle/events';
import { transitionTask } from './taskState.js';
import { pcEndedText, pcStopOf } from '../pc/pc.js';
import { stoppedText } from '../base/texts.js';

export type InterruptKind = 'cancel' | 'change';

const notSealed = sql`coalesce(${tasks.interrupt}->>'kind', '') <> 'sealed'`;

/** 말이 닿을 수 있는, 열린 허락 요청이 없는 작업. */
export async function runningTasks(db: Db, userId: string): Promise<RunningTask[]> {
  const rows = await db
    .select({ taskId: tasks.id, title: tasks.title, peerErrandId: tasks.peerErrandId, state: cards.state, body: messages.body })
    .from(tasks)
    .leftJoin(cards, and(eq(cards.taskId, tasks.id), isNull(cards.requestId)))
    .leftJoin(messages, eq(messages.id, tasks.messageId))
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

/** 사이트에 무언가 나갈 수 있는 도구(`acted`·`touched` 판정과 「이미 한 것」). */
export const ACTION_TOOLS = ['browser_click', 'browser_type', 'vault_fill'];

/** 이 작업이 지금까지 누르거나 입력한 단계(실패한 것은 단계 줄이 그렇게 말한다). */
export async function actionsDone(db: DbExecutor, taskId: string): Promise<string[]> {
  const rows = await db
    .select({ label: taskSteps.label })
    .from(taskSteps)
    .where(and(eq(taskSteps.taskId, taskId), inArray(taskSteps.tool, ACTION_TOOLS)))
    .orderBy(asc(taskSteps.seq));
  return rows.map((r) => r.label);
}

/** 도는 job 이 없는 작업을 그 자리에서 「그만뒀어요」로 닫고 안내를 남긴다. 이미 다른 상태면 빈 배열. */
async function closeStoppedTx(tx: DbExecutor, o: { userId: string; taskId: string; title: string; at: Date; unsent?: boolean; collect?: Stopped[] }): Promise<Envelope[]> {
  const [of] = await tx.select({ peerErrandId: tasks.peerErrandId }).from(tasks).where(eq(tasks.id, o.taskId));
  // 모아 내는 「그만뒀어요」 말풍선은 주 대화에 실린다: 부탁 작업의 누른 것은 적지 않는다.
  const actions = o.collect && of?.peerErrandId ? [] : await actionsDone(tx, o.taskId);
  if (!(await transitionTask(tx, o.taskId, 'succeeded', { finishedAt: o.at }))) return [];
  const envs: Envelope[] = [];
  const pc = await pcStopOf(tx, o.taskId);
  const declinedText = await pcEndedText(tx, o.taskId, true, actions.length > 0);
  const [card] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, o.taskId), isNull(cards.requestId)));
  if (card) {
    const patched = await patchCardTx(tx, {
      userId: o.userId,
      cardId: card.id,
      ops: [
        { op: 'add', path: '/declined', value: true },
        ...(declinedText ? [{ op: 'add' as const, path: '/declinedText', value: declinedText }] : []),
        { op: 'replace', path: '/status', value: 'succeeded' },
        { op: 'replace', path: '/finishedAt', value: o.at.toISOString() },
      ],
    });
    envs.push(patched.env);
  }
  const stopped: Stopped = { title: o.title, actions, unsent: o.unsent === true, ...(pc ? { pc } : {}) };
  // 여러 일을 함께 닫을 때는 말풍선을 모아 하나로 낸다.
  if (o.collect) {
    o.collect.push(stopped);
    return envs;
  }
  const notice = await postMessageTx(tx, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: stoppedText(o.title, actions, false, stopped.unsent, pc) }, clientId: `task-final:${o.taskId}` });
  if (notice.env) envs.push(notice.env);
  return envs;
}

/** 이 작업에서 사용자가 승인한 적이 있다. 없이 허락 카드에서 그만두면 주문은 나가지 않았다. */
export async function everApproved(db: DbExecutor, taskId: string): Promise<boolean> {
  const rows = await db
    .select({ optionId: permissionRequests.optionId, options: permissionRequests.options })
    .from(permissionRequests)
    .where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'answered')));
  return rows.some((r) => r.optionId !== null && !declinesOption(r.options, r.optionId));
}

export interface InterruptInput {
  userId: string;
  taskId: string;
  kind: InterruptKind;
  /** 사용자가 한 말. */
  text: string;
  /** 그 말풍선. 있으면 전했다는 표식(`body.answered`)을 같은 트랜잭션에 쓴다. */
  messageId?: string;
  /** 있으면 그 자리에서 닫은 일의 안내를 내지 않고 여기 모은다. */
  collect?: Stopped[];
}

export interface Stopped {
  title: string;
  actions: string[];
  /** 승인한 적 없이 허락 카드에서 닫았다. */
  unsent: boolean;
}

export type ResumeQueue = { enqueueResume?(taskId: string, userId: string, requestId: string): Promise<void> };

const openRequest = (tx: DbExecutor, taskId: string) =>
  tx.select({ id: permissionRequests.id }).from(permissionRequests).where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'open'))).limit(1);

const markAnswered = async (tx: DbExecutor, messageId: string | undefined, taskId: string): Promise<void> => {
  if (!messageId) return;
  await tx.update(messages).set({ body: sql`${messages.body} || ${JSON.stringify({ answered: { taskId } })}::jsonb` }).where(eq(messages.id, messageId));
};

/** 말을 작업에 전한다. 끝났거나 마지막 답을 내는 중이라 닿지 않으면 false. */
export async function interruptTask(deps: { db: Db; redis: Redis; computerQueue?: ResumeQueue }, o: InterruptInput): Promise<boolean> {
  const reached = await deliverInterrupt(deps, o);
  if (reached) await reportPeerTask(deps, o.taskId).catch((e) => logFailure('peer_task_not_reported', { taskId: o.taskId }, e));
  return reached;
}

async function deliverInterrupt(deps: { db: Db; redis: Redis; computerQueue?: ResumeQueue }, o: InterruptInput): Promise<boolean> {
  const { db, redis } = deps;
  const at = new Date();
  // 카드가 그사이 뜨거나 닫히면 한 번 더 본다.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const noted = await db.transaction(async (tx) => {
      // 작업 행만 잠근다: 그사이 카드가 뜨거나(running → awaiting_permission) 큐에서 시작하지 못한다.
      const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, o.taskId), eq(tasks.userId, o.userId))).for('no key update').limit(1);
      if (!task || task.status === 'succeeded' || task.status === 'failed' || task.interrupt?.kind === 'sealed') return { done: false as const };
      const [open] = task.status === 'awaiting_permission' ? await openRequest(tx, task.id) : [];
      // 열린 요청이 있으면 확정과 같은 잠금 순서(요청 → 카드 → 작업)로 다시 잡아야 한다.
      if (open) return { open: open.id, title: task.title ?? '작업' };
      let envs: Envelope[] = [];
      if (task.status === 'queued' && o.kind === 'cancel') envs = await closeStoppedTx(tx, { userId: o.userId, taskId: task.id, title: task.title ?? '작업', at, collect: o.collect });
      else await tx.update(tasks).set({ interrupt: { kind: o.kind, texts: [...(task.interrupt?.texts ?? []), o.text] } }).where(eq(tasks.id, task.id));
      await markAnswered(tx, o.messageId, task.id);
      return { done: true as const, envs };
    });
    if (noted.done === false) return false;
    if (noted.done) {
      for (const env of noted.envs) await publishEnvelope(redis, o.userId, env);
      return true;
    }
    const closed = await db.transaction(async (tx) => {
      const [request] = await tx.select().from(permissionRequests).where(eq(permissionRequests.id, noted.open)).for('update').limit(1);
      if (request?.status !== 'open') return null;
      const envs = await applyPermissionAnswerTx(tx, { userId: o.userId, requestId: request.id, taskId: o.taskId, optionId: null, answerText: o.text, answeredBy: 'chat', superseded: o.kind === 'change', declined: o.kind === 'cancel', at }, async () => (await markAnswered(tx, o.messageId, o.taskId), null));
      if (o.kind === 'cancel') envs.push(...(await closeStoppedTx(tx, { userId: o.userId, taskId: o.taskId, title: noted.title, at, unsent: request.kind !== 'takeover' && !(await everApproved(tx, o.taskId)), collect: o.collect })));
      // 직접 조작은 재개가 없다: 기다리는 job 이 같은 컨테이너에서 새 말을 받는다.
      else if (request.kind === 'takeover') {
        const [task] = await tx.select({ interrupt: tasks.interrupt }).from(tasks).where(eq(tasks.id, o.taskId));
        await tx.update(tasks).set({ interrupt: { kind: 'change', texts: [...(task?.interrupt?.kind === 'change' ? task.interrupt.texts : []), o.text] } }).where(eq(tasks.id, o.taskId));
      }
      return { envs, resumes: request.kind !== 'takeover' };
    });
    if (!closed) continue;
    await announcePermissionAnswer(redis, { userId: o.userId, taskId: o.taskId, requestId: noted.open, envs: closed.envs });
    if (o.kind === 'change' && closed.resumes) await deps.computerQueue?.enqueueResume?.(o.taskId, o.userId, noted.open).catch((e) => logFailure('resume_enqueue_failed', { userId: o.userId, taskId: o.taskId }, e));
    return true;
  }
  return false;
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
