import { and, eq, gt, isNull, lt, notExists, notLike, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Redis } from 'ioredis';
import { postMessage } from '@pickle/events';
import { messages, notRewound, tasks, type Db } from '@pickle/db';
import type { ChatJob } from '@pickle/queues';
import { confirmText } from '../base/texts.js';

export interface ChatDeps {
  db: Db;
  redis: Redis;
  /** 대화 차례. 모델·시스템 프롬프트는 이 뒤에서 붙는다. */
  runTurn?: (deps: ChatDeps, userId: string, messageId: string) => Promise<void>;
}

/** 차례를 시작한 말. 시작한 차례는 다시 넣지 않는다. */
const startedKey = (messageId: string) => `pickle:turn:started:${messageId}`;
/** 이보다 갓 온 말은 api 가 아직 넣는 중일 수 있다. */
export const TURN_REQUEUE_AFTER_MS = 60_000;
/** 이보다 지난 말에는 뒤늦게 답하지 않는다. */
const TURN_REQUEUE_UNTIL_MS = 30 * 60_000;
const STARTED_TTL_SECONDS = 60 * 60;

/**
 * 저장했지만 차례를 시작한 적 없는 말을 다시 줄 세운다. jobId 가 `turn-{id}` 라 줄 서 있거나 실패로 남은 것과는 겹치지 않고,
 * 뒤에 피클의 말이 있거나 작업으로 넘긴 말은 처리한 것으로 본다.
 */
export async function requeueTurns(deps: { db: Db; redis: Redis; queue: { enqueueTurn(userId: string, messageId: string): Promise<void> }; now?: () => Date }): Promise<string[]> {
  const now = (deps.now?.() ?? new Date()).getTime();
  const after = alias(messages, 'after');
  const rows = await deps.db
    .select({ id: messages.id, userId: messages.userId })
    .from(messages)
    .where(
      and(
        notRewound,
        eq(messages.role, 'user'),
        or(isNull(messages.clientId), and(notLike(messages.clientId, 'choice:%'), notLike(messages.clientId, 'perm:%'), notLike(messages.clientId, 'call:%'))),
        gt(messages.createdAt, new Date(now - TURN_REQUEUE_UNTIL_MS)),
        lt(messages.createdAt, new Date(now - TURN_REQUEUE_AFTER_MS)),
        sql`${messages.body}->'answered' is null`,
        // rewound-ok: 되돌린 답도 답한 것이다.
        notExists(deps.db.select({ id: after.id }).from(after).where(and(eq(after.userId, messages.userId), eq(after.role, 'pickle'), gt(after.seq, messages.seq)))),
        notExists(deps.db.select({ id: tasks.id }).from(tasks).where(eq(tasks.messageId, messages.id))),
      ),
    )
    .orderBy(messages.seq);
  const sent: string[] = [];
  for (const m of rows) {
    if (await deps.redis.exists(startedKey(m.id))) continue;
    await deps.queue.enqueueTurn(m.userId, m.id);
    sent.push(m.id);
  }
  return sent;
}

/** chat 큐 작업 하나를 처리한다. 사용자별 직렬화는 바깥(`UserLock`)이 맡는다. */
export async function handleChatJob(deps: ChatDeps, job: ChatJob): Promise<void> {
  if (job.kind === 'choice-confirm') {
    const text = confirmText(job.choiceId);
    if (!text) return;
    // 그 사이에 되돌린 말에는 답하지 않는다(명세 18 §5).
    const [asked] = await deps.db.select({ id: messages.id }).from(messages).where(and(notRewound, eq(messages.id, job.messageId), eq(messages.userId, job.userId)));
    if (!asked) return;
    // 고정 clientId 라 작업이 겹쳐도 말풍선은 하나.
    await postMessage(deps.db, deps.redis, { userId: job.userId, role: 'pickle', kind: 'text', body: { text }, clientId: `confirm:${job.messageId}` });
    return;
  }
  await deps.redis.set(startedKey(job.messageId), '1', 'EX', STARTED_TTL_SECONDS);
  await deps.runTurn?.(deps, job.userId, job.messageId);
}
