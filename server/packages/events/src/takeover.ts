// `kind='takeover'` 행의 조건부 전이와 카드 patch. api 와 worker 가 함께 쓴다(넷째 조각 명세 §6).
// 모든 전이는 `status='open'` 조건부 UPDATE 하나라 먼저 확정한 쪽이 이긴다. 시각의 비교와 계산은 DB 시계다.
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { cards, permissionRequests, type Db, type DbExecutor, type TakeoverData, type TakeoverResult } from '@pickle/db';
import { LIVE_KILL_CHANNEL, type LiveDeadline } from '@pickle/protocol';
import { permissionChannel, publishEnvelope, type Envelope } from './bus.js';
import { createTakeoverCardTx, patchCardTx, type CreatedCard, type TakeoverCardState, ANSWERED_LABEL, CANCELLED_TEXT } from './cards.js';

const seconds = (s: number): SQL => sql`make_interval(secs => ${s}::double precision)`;
const capAt = sql`(${permissionRequests.takeover}->>'capAt')::timestamptz`;
const opened = sql`${permissionRequests.takeover}->>'openedAt' IS NOT NULL`;
const live = sql`${permissionRequests.holdUntil} > now()`;
const session = sql`(${permissionRequests.takeover}->>'session')::int`;
const deadlineColumns = {
  remainingMs: sql<number>`greatest(0, round(extract(epoch from ${permissionRequests.holdUntil} - now()) * 1000))::int`,
  capped: sql<boolean>`${permissionRequests.holdUntil} >= ${capAt}`,
};
/** 요청을 만들 때 적은 조작 시간. 적지 않은 요청은 `fallback` 이다. */
const driveOf = (fallback: number): SQL<number> => sql<number>`coalesce(${permissionRequests.takeoverDriveSeconds}, ${fallback}::int)`;
/** 마감을 늘리기만 한다(`capAt` 을 넘지 않고 줄지 않는다). */
const extended = (from: SQL, driveSeconds: number): SQL => sql`greatest(${permissionRequests.holdUntil}, least(${from} + make_interval(secs => ${driveOf(driveSeconds)}::double precision), ${capAt}))`;
const openTakeover = (requestId: string, ...more: Array<SQL | undefined>) =>
  and(eq(permissionRequests.id, requestId), eq(permissionRequests.kind, 'takeover'), eq(permissionRequests.status, 'open'), ...more);

/** 알림(명세 §7). 제목 「입력이 필요해요」는 `input` 으로 앱이 만든다. 호스트·이유·작업 내용은 싣지 않는다. */
export const TAKEOVER_PUSH_BODY = '직접 해야 하는 단계가 있어요';
export const TAKEOVER_USER_PUSH_BODY = '직접 조작할 수 있어요';
/** 넘겨받은 뒤 작업 카드의 지금 하는 일. */
export const TAKEOVER_DRIVING_LABEL = '직접 조작 중';

/**
 * 넘기기 요청과 카드를 만든다. 첫 마감은 지금 + `holdSeconds`(`capAt` 까지).
 * 작업 상태·단계 줄은 부르는 쪽(worker)이 같은 트랜잭션에서 바꾸고, `envs` 는 커밋 뒤에 발행하고 `push` 는 발송기에 넘긴다.
 */
export async function createTakeoverTx(
  tx: DbExecutor,
  o: { userId: string; taskId: string; callId: string; host: string; reason: string; capAt: Date; holdSeconds: number; driveSeconds: number; byUser?: boolean },
): Promise<{ requestId: string; holdUntil: Date; card: CreatedCard; envs: Envelope[]; push: TakeoverPush }> {
  const takeover: TakeoverData = { host: o.host, reason: o.reason, openedAt: null, capAt: o.capAt.toISOString(), session: 0, result: null };
  const [row] = await tx
    .insert(permissionRequests)
    .values({
      userId: o.userId,
      taskId: o.taskId,
      callId: o.callId,
      emoji: '🖐️',
      title: '직접 하기',
      rows: [],
      options: [],
      kind: 'takeover',
      takeover,
      takeoverDriveSeconds: o.driveSeconds,
      holdUntil: sql`least(now() + ${seconds(o.holdSeconds)}, ${takeover.capAt}::timestamptz)`,
    })
    .returning({ id: permissionRequests.id, holdUntil: permissionRequests.holdUntil });
  const state: TakeoverCardState = { requestId: row!.id, host: o.host, reason: o.reason, status: 'open', holdUntil: row!.holdUntil.toISOString(), doneText: null };
  const { card, envs } = await createTakeoverCardTx(tx, { userId: o.userId, taskId: o.taskId, requestId: row!.id, state });
  const push: TakeoverPush = { userId: o.userId, taskId: o.taskId, requestId: row!.id, cardId: card.cardId, title: o.byUser ? TAKEOVER_USER_PUSH_BODY : TAKEOVER_PUSH_BODY, input: true };
  return { requestId: row!.id, holdUntil: row!.holdUntil, card, envs, push };
}

/** worker 의 `PushSender.sendPermissionRequest` 에 그대로 넘긴다. */
export interface TakeoverPush {
  userId: string;
  taskId: string;
  requestId: string;
  cardId: string;
  title: string;
  input: true;
}

export interface TakeoverClaim extends LiveDeadline {
  taskId: string;
  session: number;
  /** `capAt` 까지 남은 시간(DB 시계). */
  capInMs: number;
  /** 이 요청의 조작 시간. */
  driveSeconds: number;
}

/**
 * 세션을 연다. 처음이면 마감을 조작 시간으로 늘리고 카드의 `holdUntil` 을 비우며(「조작 중」), 다시 붙기면 `session` 만 올린다.
 * 마감이 지났거나 닫힌 요청·남의 요청이면 `null`(`not_pending`). `driveSeconds` 는 조작 시간을 적지 않은 요청에 쓴다.
 */
export async function claimTakeover(db: Db, redis: Redis, o: { userId: string; requestId: string; driveSeconds: number }): Promise<TakeoverClaim | null> {
  const mine = eq(permissionRequests.userId, o.userId);
  const out = await db.transaction(async (tx) => {
    const capInMs = sql<number>`greatest(0, floor(extract(epoch from ((${permissionRequests.takeover}->>'capAt')::timestamptz - now())) * 1000))::int`;
    const returning = { taskId: permissionRequests.taskId, session: sql<number>`${session}`, capInMs, driveSeconds: driveOf(o.driveSeconds), ...deadlineColumns };
    const [first] = await tx
      .update(permissionRequests)
      .set({
        holdUntil: extended(sql`now()`, o.driveSeconds),
        takeover: sql`${permissionRequests.takeover} || jsonb_build_object('openedAt', now(), 'session', 1)`,
      })
      .where(openTakeover(o.requestId, mine, sql`NOT (${opened})`, live))
      .returning(returning);
    if (first) {
      const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.requestId, o.requestId)).for('update');
      const patched = await patchCardTx(tx, { userId: o.userId, cardId: card!.id, ops: [{ op: 'replace', path: '/holdUntil', value: null }] });
      const envs = [patched.env];
      const [taskCard] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, first.taskId), isNull(cards.requestId))).for('update');
      if (taskCard) {
        envs.push((await patchCardTx(tx, { userId: o.userId, cardId: taskCard.id, ops: [{ op: 'replace', path: '/currentLabel', value: TAKEOVER_DRIVING_LABEL }] })).env);
      }
      return { claim: first, envs };
    }
    const [again] = await tx
      .update(permissionRequests)
      .set({ takeover: sql`jsonb_set(${permissionRequests.takeover}, '{session}', to_jsonb(${session} + 1))` })
      .where(openTakeover(o.requestId, mine, opened, live))
      .returning(returning);
    return again ? { claim: again, envs: [] as Envelope[] } : null;
  });
  if (!out) return null;
  for (const env of out.envs) await publishEnvelope(redis, o.userId, env);
  await redis.publish(permissionChannel(out.claim.taskId), o.requestId);
  return out.claim;
}

/** 조작이 있었다: 마지막 조작(`idleMs` 전) + 조작 시간까지 늘린다. `null` 이면 live 가 세션을 끊는다. */
export async function extendTakeover(
  db: DbExecutor,
  redis: Redis,
  o: { requestId: string; session: number; idleMs: number; driveSeconds: number },
): Promise<(LiveDeadline & { taskId: string }) | null> {
  const lastInput = sql`now() - ${seconds(Math.max(0, o.idleMs) / 1000)}`;
  const [row] = await db
    .update(permissionRequests)
    .set({ holdUntil: extended(lastInput, o.driveSeconds) })
    .where(openTakeover(o.requestId, opened, live, sql`${session} = ${o.session}`))
    .returning({ taskId: permissionRequests.taskId, ...deadlineColumns });
  if (!row) return null;
  await redis.publish(permissionChannel(row.taskId), o.requestId);
  return row;
}

export interface TakeoverView extends LiveDeadline {
  status: 'open' | 'answered';
  result: TakeoverResult | null;
  session: number;
}

/** 대기 타이머가 읽는 값. 남은 시간은 DB 의 `hold_until - now()` 다. */
export async function readTakeover(db: DbExecutor, requestId: string): Promise<TakeoverView | null> {
  const [row] = await db
    .select({
      status: sql<'open' | 'answered'>`${permissionRequests.status}`,
      result: sql<TakeoverResult | null>`${permissionRequests.takeover}->>'result'`,
      session: sql<number>`${session}`,
      ...deadlineColumns,
    })
    .from(permissionRequests)
    .where(and(eq(permissionRequests.id, requestId), eq(permissionRequests.kind, 'takeover')));
  return row ?? null;
}

const CLOSED_CARD: Record<TakeoverResult, { status: TakeoverCardState['status']; doneText: string }> = {
  // 누른 사실만 적는다. 풀렸는지는 이어지는 작업이 확인해 작업 카드에 말한다.
  done: { status: 'done', doneText: '「다 했어요」를 눌렀어요' },
  dismissed: { status: 'closed', doneText: CANCELLED_TEXT },
  timeout: { status: 'expired', doneText: '시간이 지나 닫았어요' },
  cancelled: { status: 'closed', doneText: CANCELLED_TEXT },
  lost: { status: 'closed', doneText: '화면이 닫혔어요' },
};
/** `capAt` 에 닿아 닫았다. */
const CAPPED_TEXT = '컴퓨터를 더 켜 둘 수 없어 닫았어요';

export interface TakeoverClose {
  requestId: string;
  result: TakeoverResult;
  /** 사용자의 답이면 그 사람(남의 요청은 닫지 않는다). */
  userId?: string;
  answeredBy?: 'app' | 'chat';
}

export interface TakeoverClosed {
  userId: string;
  taskId: string;
  requestId: string;
  envs: Envelope[];
}

/**
 * 요청을 결과로 닫고 요청 카드(와 답이면 작업 카드)를 고친다. 이미 닫혔으면 `null`.
 * `timeout` 은 마감이 지났을 때만 이긴다(늘리기가 먼저면 `null`: 마감을 다시 읽는다). 커밋 뒤 `announceTakeoverClosed`.
 */
export async function closeTakeoverTx(tx: DbExecutor, o: TakeoverClose): Promise<TakeoverClosed | null> {
  const [row] = await tx
    .update(permissionRequests)
    .set({
      status: 'answered',
      answeredBy: o.answeredBy ?? null,
      answeredAt: sql`now()`,
      takeover: sql`${permissionRequests.takeover} || jsonb_build_object('result', ${o.result}::text)`,
    })
    .where(
      openTakeover(
        o.requestId,
        o.userId ? eq(permissionRequests.userId, o.userId) : undefined,
        o.result === 'timeout' ? sql`${permissionRequests.holdUntil} <= now()` : undefined,
      ),
    )
    .returning({ userId: permissionRequests.userId, taskId: permissionRequests.taskId, capped: deadlineColumns.capped });
  if (!row) return null;
  const [requestCard] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.requestId, o.requestId)).for('update');
  const [taskCard] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, row.taskId), isNull(cards.requestId))).for('update');
  const { status, doneText } = CLOSED_CARD[o.result];
  const closed = await patchCardTx(tx, {
    userId: row.userId,
    cardId: requestCard!.id,
    ops: [
      { op: 'replace', path: '/status', value: status },
      { op: 'replace', path: '/holdUntil', value: null },
      { op: 'replace', path: '/doneText', value: o.result === 'timeout' && row.capped ? CAPPED_TEXT : doneText },
    ],
  });
  const envs = [closed.env];
  if (taskCard && (o.result === 'done' || o.result === 'dismissed')) {
    envs.push((await patchCardTx(tx, { userId: row.userId, cardId: taskCard.id, ops: [{ op: 'replace', path: '/currentLabel', value: ANSWERED_LABEL }] })).env);
  }
  return { userId: row.userId, taskId: row.taskId, requestId: o.requestId, envs };
}

/** 커밋 뒤: 카드 이벤트를 발행하고, 대기하는 job 을 깨우고, live 의 세션을 끊는다. */
export async function announceTakeoverClosed(redis: Redis, c: TakeoverClosed): Promise<void> {
  for (const env of c.envs) await publishEnvelope(redis, c.userId, env);
  await redis.publish(permissionChannel(c.taskId), c.requestId);
  await redis.publish(LIVE_KILL_CHANNEL, c.requestId);
}

/** `closeTakeoverTx` + 알림. */
export async function closeTakeover(db: Db, redis: Redis, o: TakeoverClose): Promise<TakeoverClosed | null> {
  const closed = await db.transaction((tx) => closeTakeoverTx(tx, o));
  if (closed) await announceTakeoverClosed(redis, closed);
  return closed;
}
