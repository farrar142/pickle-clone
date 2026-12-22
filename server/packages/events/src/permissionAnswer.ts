import { and, eq, isNotNull, isNull, lt } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { cards, permissionRequests, tasks, type Db, type DbExecutor } from '@pickle/db';
import { permissionChannel, publishEnvelope, type Envelope } from './bus.js';
import { patchCardTx } from './cards.js';
import { postMessageTx } from './messages.js';

export const ANSWERED_LABEL = '답을 받았어요';

export interface PermissionAnswer {
  userId: string;
  requestId: string;
  taskId: string;
  /** 채팅 답이 어느 선택지와도 뜻이 같지 않으면 null. */
  optionId: string | null;
  answerText: string;
  answeredBy: 'button' | 'chat';
  at: Date;
  /** 승인·거절이 아니라 바꾸는 말(`changed`)이나 새 부탁(`dropped`)에 닫힌 카드. */
  closed?: 'changed' | 'dropped';
}

/**
 * 허락 답을 확정하는 쓰기(버튼·채팅 공통): 요청 → `answered`, 허락 카드 닫기, 작업 카드 문구.
 * 요청 행을 잠그고 `open` 인 것을 확인한 트랜잭션에서 부른다. `write` 는 카드를 잠근 뒤(카드 → 사용자 순서)에 사용자의 말을 남기는 자리다.
 */
export async function applyPermissionAnswerTx(tx: DbExecutor, a: PermissionAnswer, write: () => Promise<Envelope | null>): Promise<Envelope[]> {
  await tx
    .update(permissionRequests)
    .set({ status: 'answered', optionId: a.optionId, answerText: a.answerText, answeredBy: a.answeredBy, answeredAt: a.at })
    .where(eq(permissionRequests.id, a.requestId));
  const [permissionCard] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.requestId, a.requestId)).for('update');
  const [taskCard] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, a.taskId), isNull(cards.requestId))).for('update');
  const written = await write();
  const envs: Envelope[] = written ? [written] : [];
  const answered = await patchCardTx(tx, {
    userId: a.userId,
    cardId: permissionCard!.id,
    ops: [
      { op: 'replace', path: '/status', value: 'answered' },
      { op: 'replace', path: '/answerText', value: a.answerText },
      { op: 'replace', path: '/answeredBy', value: a.answeredBy },
      ...(a.closed ? [{ op: 'add' as const, path: '/closed', value: a.closed }] : []),
    ],
  });
  envs.push(answered.env);
  if (taskCard) envs.push((await patchCardTx(tx, { userId: a.userId, cardId: taskCard.id, ops: [{ op: 'replace', path: '/currentLabel', value: ANSWERED_LABEL }] })).env);
  return envs;
}

/** 버튼 답 확정: 내 말풍선(버튼 문구)과 함께 [applyPermissionAnswerTx]. 요청 행을 잠그고 부른다. */
export function applyButtonAnswerTx(tx: DbExecutor, o: { userId: string; requestId: string; taskId: string; option: { id: string; label: string }; at: Date }): Promise<Envelope[]> {
  const { userId, requestId, taskId, option } = o;
  return applyPermissionAnswerTx(tx, { userId, requestId, taskId, optionId: option.id, answerText: option.label, answeredBy: 'button', at: o.at }, async () =>
    (await postMessageTx(tx, { userId, role: 'user', kind: 'text', body: { text: option.label, permission: { requestId, optionId: option.id } }, clientId: `perm:${requestId}` })).env,
  );
}

/** 새 채팅 말이 판정되기 전까지 열린 요청의 버튼 답을 맡아 두게 표시한다. */
export async function markJudging(db: DbExecutor, userId: string, messageId: string): Promise<void> {
  await db.update(permissionRequests).set({ judgingMessageId: messageId }).where(and(eq(permissionRequests.userId, userId), eq(permissionRequests.status, 'open')));
}

export interface ReleasedAnswer {
  userId: string;
  requestId: string;
  taskId: string;
}

/**
 * 판정이 끝났는데 열려 있는 요청의 표시를 풀고, 맡아 둔 버튼 답이 있으면 확정한다.
 * `messageId`: 그 말의 판정이 끝났다(더 나중 말이 있으면 그 말의 판정이 푼다). `heldBefore`: 판정 job 을 잃었을 때의 안전망.
 */
export async function releaseHeldAnswers(db: Db, redis: Redis, o: { userId: string; messageId: string } | { heldBefore: Date }): Promise<ReleasedAnswer[]> {
  const match =
    'heldBefore' in o
      ? and(eq(permissionRequests.status, 'open'), isNotNull(permissionRequests.heldOptionId), lt(permissionRequests.heldAt, o.heldBefore))
      : and(eq(permissionRequests.status, 'open'), eq(permissionRequests.userId, o.userId), eq(permissionRequests.judgingMessageId, o.messageId));
  const released: ReleasedAnswer[] = [];
  for (const { id } of await db.select({ id: permissionRequests.id }).from(permissionRequests).where(match)) {
    const out = await db.transaction(async (tx) => {
      const [r] = await tx.select().from(permissionRequests).where(and(eq(permissionRequests.id, id), match)).for('update').limit(1);
      if (!r) return null;
      await tx.update(permissionRequests).set({ judgingMessageId: null, heldOptionId: null, heldAt: null }).where(eq(permissionRequests.id, id));
      const option = (r.options as Array<{ id: string; label: string }>).find((x) => x.id === r.heldOptionId);
      if (!option) return null;
      const [task] = await tx.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, r.taskId)).limit(1);
      if (task?.status !== 'awaiting_permission') return null;
      const who = { userId: r.userId, requestId: id, taskId: r.taskId };
      return { ...who, envs: await applyButtonAnswerTx(tx, { ...who, option, at: new Date() }) };
    });
    if (!out) continue;
    await announcePermissionAnswer(redis, out);
    released.push({ userId: out.userId, requestId: out.requestId, taskId: out.taskId });
  }
  return released;
}

/** 커밋 뒤: 이벤트를 발행하고 답을 기다리는 job 을 깨운다. */
export async function announcePermissionAnswer(redis: Redis, o: { userId: string; taskId: string; requestId: string; envs: Envelope[] }): Promise<void> {
  for (const env of o.envs) await publishEnvelope(redis, o.userId, env);
  await redis.publish(permissionChannel(o.taskId), o.requestId);
}
