// 부탁 작업(명세 05 §8): 승인한 부탁을 주인의 컴퓨터 작업으로 만들고, 그만두고, 요청자에게 고정 문구만 알린다.
import { and, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { cards, contacts, peerErrands, peerProposals, permissionRequests, tasks, type Db, type DbExecutor } from '@pickle/db';
import { PEER_CARD_REF, PEER_RESULT_CARD_REF, TASK_CARD_REF, type PeerRow } from '@pickle/protocol';
import { publishEnvelope, type Envelope } from '../bus.js';
import { insertCard, patchCardTx, type TaskCardState } from '../cards.js';
import { postMessageTx } from '../messages.js';
import { announcePermissionAnswer, applyPermissionAnswerTx } from '../permissionAnswer.js';
import { isConnected } from './errands.js';
import type { PeerTasks, PeerWork } from './ports.js';

export const peerTaskTitle = (alias: string): string => `${alias}님 부탁`;
export const peerTaskStartText = (alias: string): string => `${alias}님 부탁을 시작할게요`;
export const peerTaskStoppedText = (title: string): string => `${title}은 그만뒀어요`;
/** 요청자에게 가는 끝의 글. 결과·화면·파일은 가지 않는다. */
export const PEER_TASK_DONE_TEXT = '부탁한 일을 마쳤어요';
export const PEER_TASK_NOT_DONE_TEXT = '부탁한 일을 하지 못했어요';

export interface PeerTaskQueue {
  enqueue(taskId: string, userId: string): Promise<void>;
}

/** 승인한 줄이 작업의 첫 사용자 말이다. 용건의 말은 넣지 않는다. */
const handoffText = (rows: PeerRow[]): string => rows.map((r) => `${r.label}: ${r.value}`).join('\n');

async function create(queue: PeerTaskQueue, w: PeerWork, proposalId: string): Promise<void> {
  const [found] = await w.tx
    .select({ rows: peerProposals.rows, errandId: peerErrands.id, requesterId: peerErrands.requesterId, responderId: peerErrands.responderId })
    .from(peerProposals)
    .innerJoin(peerErrands, eq(peerErrands.id, peerProposals.errandId))
    .where(eq(peerProposals.id, proposalId));
  if (!found) throw new Error(`부탁 확인이 없다: ${proposalId}`);
  const userId = found.responderId;
  // 승인은 서로 연결돼 있을 때만 받으므로 연락처 줄은 있다.
  const [contact] = await w.tx.select({ alias: contacts.alias }).from(contacts).where(and(eq(contacts.userId, userId), eq(contacts.peerUserId, found.requesterId)));
  const title = peerTaskTitle(contact!.alias);
  const start = await postMessageTx(w.tx, { userId, role: 'pickle', kind: 'text', body: { text: peerTaskStartText(contact!.alias) }, clientId: `peer-start:${proposalId}` });
  const [task] = await w.tx
    .insert(tasks)
    .values({
      userId,
      messageId: start.message.id,
      title,
      status: 'queued',
      peerErrandId: found.errandId,
      // 공급자는 worker 가 첫 실행 때 주인의 모델 길로 정해 적는다.
      handoff: { peer: true, messages: [{ role: 'user', content: handoffText(found.rows as PeerRow[]) }], calls: [], truncated: false },
    })
    .returning({ id: tasks.id });
  const state: TaskCardState = { title, status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
  const card = await insertCard(w.tx, { userId, taskId: task!.id, bundleRef: TASK_CARD_REF, state });
  const envs = [...(start.env ? [start.env] : []), ...card.envs];
  w.after(async () => {
    for (const env of envs) await publishEnvelope(w.deps.redis, userId, env);
    await queue.enqueue(task!.id, userId);
  });
}

interface Stopping {
  envs: Envelope[];
  answered?: { taskId: string; requestId: string };
}

/** 도는 job 이 없는 작업은 닫고, 도는 작업에는 그만두라고 전한다. */
async function stopTx(tx: DbExecutor, userId: string, taskId: string, now: Date): Promise<Stopping> {
  // 잠금 순서는 답을 확정하는 쪽과 같다(요청 → 카드 → 작업).
  const [open] = await tx.select({ id: permissionRequests.id }).from(permissionRequests).where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'open'))).for('update');
  const envs: Envelope[] = [];
  if (open) envs.push(...(await applyPermissionAnswerTx(tx, { userId, requestId: open.id, taskId, optionId: null, answerText: PEER_TASK_NOT_DONE_TEXT, answeredBy: 'chat', declined: true, at: now }, async () => null)));
  const [card] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, taskId), isNull(cards.requestId))).for('update');
  const [task] = await tx.select({ status: tasks.status, title: tasks.title, interrupt: tasks.interrupt }).from(tasks).where(eq(tasks.id, taskId)).for('no key update');
  const answered = open ? { taskId, requestId: open.id } : undefined;
  if (!task || task.status === 'succeeded' || task.status === 'failed' || task.interrupt?.kind === 'sealed') return { envs, answered };
  if (task.status === 'running' || task.status === 'provisioning') {
    await tx.update(tasks).set({ interrupt: { kind: 'cancel', texts: [] } }).where(eq(tasks.id, taskId));
    return { envs, answered };
  }
  await tx.update(tasks).set({ status: 'succeeded', finishedAt: now, handoff: null, resume: null, interrupt: null }).where(eq(tasks.id, taskId));
  if (card) {
    const patched = await patchCardTx(tx, {
      userId,
      cardId: card.id,
      ops: [
        { op: 'add', path: '/declined', value: true },
        { op: 'replace', path: '/status', value: 'succeeded' },
        { op: 'replace', path: '/finishedAt', value: now.toISOString() },
      ],
    });
    envs.push(patched.env);
  }
  const notice = await postMessageTx(tx, { userId, role: 'pickle', kind: 'text', body: { text: peerTaskStoppedText(task.title ?? '부탁') }, clientId: `task-final:${taskId}` });
  if (notice.env) envs.push(notice.env);
  return { envs, answered };
}

async function cancel(w: PeerWork, userId: string, peerId: string): Promise<void> {
  const rows = await w.tx
    .select({ id: tasks.id })
    .from(tasks)
    .innerJoin(peerErrands, eq(peerErrands.id, tasks.peerErrandId))
    .where(
      and(
        eq(tasks.userId, userId),
        inArray(tasks.status, ['queued', 'provisioning', 'running', 'awaiting_permission']),
        or(eq(peerErrands.requesterId, peerId), eq(peerErrands.responderId, peerId)),
        ne(peerErrands.requesterId, userId),
      ),
    )
    .orderBy(tasks.id);
  for (const { id } of rows) {
    const out = await stopTx(w.tx, userId, id, w.now);
    w.after(async () => {
      if (out.answered) await announcePermissionAnswer(w.deps.redis, { userId, ...out.answered, envs: out.envs });
      else for (const env of out.envs) await publishEnvelope(w.deps.redis, userId, env);
    });
  }
}

export const createPeerTasks = (o: { computerQueue: PeerTaskQueue }): PeerTasks => ({
  create: (w, { proposalId }) => create(o.computerQueue, w, proposalId),
  cancel: (w, { userId, peerId }) => cancel(w, userId, peerId),
});

/**
 * 끝난 부탁 작업이면 요청자의 결과 카드(용건 카드가 결과를 겸했으면 그 카드)를 「마쳤어요」·「하지 못했어요」로 고친다. 여러 번 불러도 같다.
 * 연결이 끊긴 사이면 아무것도 내지 않는다(삭제·차단은 요청자에게 드러나지 않는다).
 */
export async function reportPeerTask(deps: { db: Db; redis: Redis }, taskId: string): Promise<void> {
  const [found] = await deps.db
    .select({ status: tasks.status, state: cards.state, errandId: peerErrands.id, requesterId: peerErrands.requesterId, responderId: peerErrands.responderId })
    .from(tasks)
    .innerJoin(peerErrands, eq(peerErrands.id, tasks.peerErrandId))
    .leftJoin(cards, and(eq(cards.taskId, tasks.id), isNull(cards.requestId)))
    .where(eq(tasks.id, taskId));
  if (!found || (found.status !== 'succeeded' && found.status !== 'failed')) return;
  if (!(await isConnected(deps.db, found.requesterId, found.responderId))) return;
  const done = found.status === 'succeeded' && (found.state as TaskCardState | null)?.declined !== true;
  const outcome = done ? PEER_TASK_DONE_TEXT : PEER_TASK_NOT_DONE_TEXT;
  const env = await deps.db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: cards.id, bundleRef: cards.bundleRef, state: cards.state })
      .from(cards)
      .where(and(eq(cards.peerErrandId, found.errandId), eq(cards.userId, found.requesterId)))
      .for('update');
    const result = rows.find((c) => c.bundleRef === PEER_RESULT_CARD_REF);
    const card = result ?? rows.find((c) => c.bundleRef === PEER_CARD_REF);
    const key = result ? 'outcome' : 'statusText';
    if (!card || (card.state as Record<string, unknown>)[key] === outcome) return null;
    return (await patchCardTx(tx, { userId: found.requesterId, cardId: card.id, ops: [{ op: 'add', path: `/${key}`, value: outcome }] })).env;
  });
  if (env) await publishEnvelope(deps.redis, found.requesterId, env);
}
