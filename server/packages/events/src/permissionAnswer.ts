import { and, eq, isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { cards, permissionRequests, type DbExecutor } from '@pickle/db';
import { permissionChannel, publishEnvelope, type Envelope } from './bus.js';
import { patchCardTx } from './cards.js';

export const ANSWERED_LABEL = '답을 받았어요';

/** 요청 행의 선택지 가운데 `optionId` 가 「하지 않는 쪽」인가. */
export const declinesOption = (options: unknown, optionId: string | null): boolean =>
  (options as Array<{ id: string; declines?: boolean }>).some((o) => o.id === optionId && o.declines === true);

export interface PermissionAnswer {
  userId: string;
  requestId: string;
  taskId: string;
  /** 채팅 답이 어느 선택지와도 뜻이 같지 않으면 null. */
  optionId: string | null;
  answerText: string;
  answeredBy: 'button' | 'chat';
  /** 내용을 바꾸거나 대신하는 말로 닫았다: 카드가 승인처럼 보이지 않는다. */
  superseded?: boolean;
  /** 거절로 닫았다: 카드가 승인과 다르게 보인다. */
  declined?: boolean;
  at: Date;
}

/**
 * 허락 답을 확정하는 쓰기(버튼·채팅 공통): 요청 → `answered`, 허락 카드 닫기, 작업 카드 문구.
 * 요청 행을 잠그고 `open` 인 것을 확인한 트랜잭션에서 부른다. `write` 는 카드를 잠근 뒤(카드 → 사용자 순서)에 사용자의 말을 남기는 자리다.
 */
export async function applyPermissionAnswerTx(tx: DbExecutor, a: PermissionAnswer, write: () => Promise<Envelope | null>): Promise<Envelope[]> {
  // 입력 대기(`kind='vault'`)를 채팅 말로 닫으면 저장 없이 닫힌 것이다(셋째 조각 명세 §8).
  const [request] = await tx.select({ kind: permissionRequests.kind, vault: permissionRequests.vault }).from(permissionRequests).where(eq(permissionRequests.id, a.requestId));
  const input = request?.kind === 'vault';
  await tx
    .update(permissionRequests)
    .set({ status: 'answered', optionId: a.optionId, answerText: a.answerText, answeredBy: a.answeredBy, answeredAt: a.at, ...(input ? { vault: { ...(request.vault as object), result: 'dismissed' } } : {}) })
    .where(eq(permissionRequests.id, a.requestId));
  const [permissionCard] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.requestId, a.requestId)).for('update');
  const [taskCard] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, a.taskId), isNull(cards.requestId))).for('update');
  const written = await write();
  const envs: Envelope[] = written ? [written] : [];
  const answered = await patchCardTx(tx, {
    userId: a.userId,
    cardId: permissionCard!.id,
    ops: input ? [{ op: 'replace', path: '/status', value: 'closed' }] : [
      { op: 'replace', path: '/status', value: 'answered' },
      { op: 'replace', path: '/answerText', value: a.answerText },
      { op: 'replace', path: '/answeredBy', value: a.answeredBy },
      ...(a.superseded ? [{ op: 'add' as const, path: '/superseded', value: true }] : []),
      ...(a.declined ? [{ op: 'add' as const, path: '/declined', value: true }] : []),
    ],
  });
  envs.push(answered.env);
  if (taskCard) envs.push((await patchCardTx(tx, { userId: a.userId, cardId: taskCard.id, ops: [{ op: 'replace', path: '/currentLabel', value: ANSWERED_LABEL }] })).env);
  return envs;
}

/** 커밋 뒤: 이벤트를 발행하고 답을 기다리는 job 을 깨운다. */
export async function announcePermissionAnswer(redis: Redis, o: { userId: string; taskId: string; requestId: string; envs: Envelope[] }): Promise<void> {
  for (const env of o.envs) await publishEnvelope(redis, o.userId, env);
  await redis.publish(permissionChannel(o.taskId), o.requestId);
}
