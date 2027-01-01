import { setTimeout as sleep } from 'node:timers/promises';
import { and, asc, desc, eq, gte, inArray, isNull, lt, max, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { LockBusy, UserLock } from '@pickle/core/base/userLock.js';
import { appendEvent, calls, cards, diaries, improvementSamples, messages, notRewound, pendingActions, phoneCalls, tasks, type DbExecutor } from '@pickle/db';
import { ACTIVE_STATUSES, publishEnvelope, type Envelope } from '@pickle/events';
import { DEFAULT_PREFIX } from '@pickle/queues';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNFINISHED = '끝나지 않은 일이 있어요';
/** 도는 채팅 차례를 기다리는 시간과 다시 보는 간격. */
const WAIT_MS = 15_000;
const RETRY_MS = 100;
/** 끝나지 않은 전화. `scheduled` 는 예약이라 되돌려도 남는다. */
const ONGOING_PHONE = ['queued', 'calling', 'dialing', 'active', 'waiting_owner'] as const;
/** 채팅 차례·확인 job 이 낸 답의 `clientId`. */
const TURN_REPLY = /^(?:turn|lead|confirm|autonomy):/;

/** `fromSeq` 부터 뒤에 답할 카드, 진행 중인 작업·전화가 있는가. */
async function unfinished(db: DbExecutor, userId: string, fromSeq: number): Promise<boolean> {
  const after = and(eq(messages.userId, userId), gte(messages.seq, fromSeq));
  const [card] = await db
    .select({ id: cards.id })
    .from(cards)
    .innerJoin(messages, eq(messages.id, cards.messageId))
    .leftJoin(pendingActions, eq(pendingActions.id, cards.actionId))
    .leftJoin(tasks, eq(tasks.id, cards.taskId))
    .where(and(notRewound, after, or(sql`${cards.state} ->> 'status' = 'open'`, inArray(pendingActions.state, ['open', 'approved']), inArray(tasks.status, [...ACTIVE_STATUSES]))))
    .limit(1);
  if (card) return true;
  // 작업을 시킨 말이 뒤에 있다(카드가 아직 안 떴다).
  const [task] = await db.select({ id: tasks.id }).from(tasks).innerJoin(messages, eq(messages.id, tasks.messageId)).where(and(notRewound, after, inArray(tasks.status, [...ACTIVE_STATUSES]))).limit(1);
  if (task) return true;
  // 전화에는 시킨 말이 적히지 않아 진행 중이면 모두 막는다.
  const [phone] = await db.select({ id: phoneCalls.id }).from(phoneCalls).where(and(eq(phoneCalls.userId, userId), inArray(phoneCalls.status, [...ONGOING_PHONE]))).limit(1);
  if (phone) return true;
  const [call] = await db.select({ id: calls.id }).from(calls).where(and(eq(calls.userId, userId), inArray(calls.status, ['starting', 'active']))).limit(1);
  return !!call;
}

/** 지운 말의 사본을 함께 지운다. */
async function forgetCopies(tx: DbExecutor, userId: string, fromSeq: number, ids: string[]): Promise<void> {
  // 아직 쓰지 않은 개선용 표본.
  if (ids.length) await tx.delete(improvementSamples).where(and(inArray(improvementSamples.messageId, ids), isNull(improvementSamples.usedAt)));
  // 지운 말이 든 일기는 지워 남은 말로 다시 쓰게 한다. 직접 고친 것과 지운 자리는 남긴다.
  const later = and(eq(diaries.userId, userId), gte(diaries.endSeq, fromSeq));
  const [first] = await tx.select({ editedAt: diaries.editedAt, deletedAt: diaries.deletedAt }).from(diaries).where(later).orderBy(asc(diaries.endSeq)).limit(1);
  if (!first) return;
  await tx.delete(diaries).where(and(later, isNull(diaries.editedAt), isNull(diaries.deletedAt)));
  // 남긴 일기가 뒤에 있으면, 지운 첫 일기의 남은 말이 다시 일기가 되도록 쓴 자리를 앞으로 당긴다.
  if (!first.editedAt && !first.deletedAt) {
    const [before] = await tx.select({ seq: max(diaries.endSeq) }).from(diaries).where(and(eq(diaries.userId, userId), lt(diaries.endSeq, fromSeq)));
    await tx.update(diaries).set({ endSeq: before?.seq ?? 0 }).where(later);
  }
}

/** `POST /v1/messages/{id}/rewind`(명세 18 §5). */
export function registerRewindRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;
  // 채팅 차례와 같은 사용자 잠금이다.
  const lock = new UserLock(redis, { prefix: DEFAULT_PREFIX, queue: false });

  async function rewind(userId: string, id: string): Promise<'ok' | 'gone' | 'unfinished'> {
    const done = await db.transaction(async (tx) => {
      const [from] = await tx.select({ seq: messages.seq }).from(messages).where(and(notRewound, eq(messages.id, id), eq(messages.userId, userId), eq(messages.role, 'user')));
      if (from?.seq == null) return 'gone' as const;
      if (await unfinished(tx, userId, from.seq)) return 'unfinished' as const;
      // 번호를 먼저 잡는다: 사용자 행이 잠겨 그 사이에 보낸 말은 더 뒤 번호를 받고 남는다.
      const ev = await appendEvent(tx, userId, 'messages.rewound', { fromSeq: from.seq });
      const gone = await tx
        .update(messages)
        .set({ rewoundAt: new Date(now()) })
        .where(and(eq(messages.userId, userId), isNull(messages.rewoundAt), gte(messages.seq, from.seq), lt(messages.seq, ev.seq)))
        .returning({ id: messages.id, role: messages.role, clientId: messages.clientId });
      await forgetCopies(tx, userId, from.seq, gone.map((m) => m.id));
      // 감춘 답이 앞의 말에 한 것이었으면, 남은 말에 다음 차례가 다시 답하지 않게 한다.
      if (gone.some((m) => m.role === 'pickle' && TURN_REPLY.test(m.clientId ?? ''))) {
        const [last] = await tx.select({ id: messages.id }).from(messages).where(and(notRewound, eq(messages.userId, userId), eq(messages.role, 'user'), lt(messages.seq, from.seq))).orderBy(desc(messages.seq)).limit(1);
        if (last) await tx.update(messages).set({ body: sql`${messages.body} || '{"answered":{"settings":true}}'::jsonb` }).where(and(eq(messages.id, last.id), sql`not ${messages.body} ? 'answered'`));
      }
      return { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } as Envelope;
    });
    if (typeof done === 'string') return done;
    await publishEnvelope(redis, userId, done);
    return 'ok';
  }

  app.post('/v1/messages/:id/rewind', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const userId = req.auth!.userId;
    const gone = () => sendError(reply, new ApiError(404, 'not_found', '지워진 대화예요.'));
    const busy = () => sendError(reply, new ApiError(409, 'unfinished', UNFINISHED));
    if (!UUID.test(id)) return gone();
    const until = Date.now() + WAIT_MS;
    for (;;) {
      try {
        const out = await lock.run(userId, () => rewind(userId, id));
        if (out === 'gone') return gone();
        if (out === 'unfinished') return busy();
        return reply.code(204).send();
      } catch (e) {
        if (!(e instanceof LockBusy)) throw e;
        // 잠금이 풀리는 것을 알리는 사건은 없다.
        if (Date.now() >= until) return busy();
        await sleep(RETRY_MS);
      }
    }
  });
}
