// 통화의 상태 전이와 시한(명세 07 §5). 통화를 여는 api 와 음성 에이전트가 함께 쓴다.
import { and, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { calls, phoneCalls, phoneUsage, type DbExecutor } from '@pickle/db';
import { CALL_LIMITS, type CallEndReason, type CallKind, type CallStatus } from '@pickle/protocol';
import { publishEnvelope, publishEvent, type Envelope } from './bus.js';
import { postMessageTx } from './messages.js';
import { closePhoneAnswerWindow, expirePhoneQuestions } from './phone.js';

/** 통화 자리를 세고 만드는 트랜잭션은 모두 이것을 먼저 부른다(READ COMMITTED 에서는 트랜잭션만으로 막히지 않는다). */
export async function lockCallSlots(tx: DbExecutor): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('pickle:call-slots'))`);
}

/** 끝나지 않은 통화. `line` 은 회선을 쓰는 실제 전화(사용 장부가 있다: 건 것·걸어 온 것)다. */
export async function openCalls(db: DbExecutor): Promise<Array<{ userId: string | null; kind: CallKind; line: boolean }>> {
  const rows = await db
    .select({ userId: calls.userId, kind: calls.kind, usage: phoneUsage.callId })
    .from(calls)
    .leftJoin(phoneUsage, eq(phoneUsage.callId, calls.id))
    .where(ne(calls.status, 'ended'));
  return rows.map((r) => ({ userId: r.userId, kind: r.kind, line: r.usage !== null }));
}

export interface CallDeps {
  db: DbExecutor;
  redis: Redis;
  /** 닫은 통화의 방을 지운다. 없으면 지우지 않는다. */
  rooms?: { deleteRoom(room: string): Promise<void> } | null;
}

export interface CallClock {
  kind: CallKind;
  status: CallStatus;
  createdAt: Date;
  heartbeatAt: Date | null;
  /** 실제 전화 대행(`phone_calls.practice = false`)의 통화. */
  realPhone?: boolean;
}

/** 에이전트가 보지 못하는 통화를 api 청소 일이 닫는 까닭. 아직 살아 있으면 null. */
export function staleCall(call: CallClock, now: number): CallEndReason | null {
  // 실제 전화의 울림은 voice 만 판정한다(명세 14 §7). 에이전트가 살아 있으면 닫지 않는다.
  if (call.status === 'starting' && call.realPhone && call.heartbeatAt) {
    return now - call.heartbeatAt.getTime() > CALL_LIMITS.heartbeatStaleMs ? 'agent_lost' : null;
  }
  if (call.status === 'starting') {
    const limit = call.kind === 'user' ? CALL_LIMITS.staleStartingUserMs : CALL_LIMITS.staleStartingPhoneMs;
    return now - call.createdAt.getTime() > limit ? 'not_joined' : null;
  }
  if (call.status === 'active') {
    return now - (call.heartbeatAt ?? call.createdAt).getTime() > CALL_LIMITS.heartbeatStaleMs ? 'agent_lost' : null;
  }
  return null;
}

/**
 * 음성 에이전트의 시한. `starting` 은 40초 안에 양쪽이 들어와야 하고(`kind=phone` 에는 걸지 않는다),
 * `active` 는 상대가 끊긴 채 15초를 넘으면 닫는다.
 */
export function agentCallTimeout(call: { kind: CallKind; status: CallStatus; createdAt: number; disconnectedAt: number | null }, now: number): CallEndReason | null {
  if (call.status === 'starting') return call.kind === 'user' && now - call.createdAt >= CALL_LIMITS.joinMs ? 'not_joined' : null;
  if (call.status === 'active') return call.disconnectedAt !== null && now - call.disconnectedAt >= CALL_LIMITS.reconnectMs ? 'lost' : null;
  return null;
}

/** 양쪽이 방에 들어왔다: `starting` → `active`. 이미 끝났거나 지난 전이면 false. */
export async function activateCall({ db, redis }: CallDeps, callId: string, now: number): Promise<boolean> {
  const [row] = await db
    .update(calls)
    .set({ status: 'active', activeAt: new Date(now), heartbeatAt: new Date(now) })
    .where(and(eq(calls.id, callId), eq(calls.status, 'starting')))
    .returning({ userId: calls.userId });
  if (!row) return false;
  // 누구에게 온 것인지 모르는 걸어 온 전화는 알릴 사람이 없다.
  if (row.userId) await publishEvent(db, redis, row.userId, 'call.changed', { callId, status: 'active', endReason: null });
  return true;
}

/** 에이전트가 10초마다 부른다. false 면 다른 곳에서 닫힌 통화라 방에서 나간다. */
export async function heartbeatCall(db: DbExecutor, callId: string, now: number): Promise<boolean> {
  const rows = await db
    .update(calls)
    .set({ heartbeatAt: new Date(now) })
    .where(and(eq(calls.id, callId), ne(calls.status, 'ended')))
    .returning({ id: calls.id });
  return rows.length > 0;
}

/** 통화 중이던 대행 전화까지 「연결 실패」로 닫는 까닭. 나머지는 「통화 종료」(`cut`)다. */
const BROKEN: ReadonlySet<CallEndReason> = new Set(['agent_lost', 'restart', 'voice_unavailable', 'not_joined']);

/**
 * 통화를 닫는 모든 길. 그 통화의 대행 전화도 닫고(받기 전이면 「연결 실패」, 통화 중이면 `cut`) 방을 지운다.
 * 연결됐던 사용자 통화(앱이 `not_joined` 로 닫은 것은 뺀다: 방에는 들어왔어도 소리를 잇지 못했다)는 채팅에 `callSeconds` 줄을 남긴다. 글(`text`)이 없어 모델 이력에 말로 실리지 않는다.
 * 여러 번 불러도 같다: 이번에 닫았을 때만 true.
 */
export async function closeCall({ db, redis, rooms }: CallDeps, callId: string, reason: CallEndReason, now: number): Promise<boolean> {
  const at = new Date(now);
  const closed = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ userId: calls.userId, kind: calls.kind, status: calls.status, createdAt: calls.createdAt, activeAt: calls.activeAt })
      .from(calls)
      .where(and(eq(calls.id, callId), ne(calls.status, 'ended')))
      .for('update');
    if (!row) return null;
    await tx.update(calls).set({ status: 'ended', endReason: reason, endedAt: at }).where(eq(calls.id, callId));
    const line =
      row.userId && row.kind === 'user' && row.status === 'active' && reason !== 'not_joined'
        ? await postMessageTx(tx, {
            userId: row.userId,
            role: 'pickle',
            kind: 'text',
            body: { voice: { callId }, callSeconds: Math.max(0, Math.round((now - (row.activeAt ?? row.createdAt).getTime()) / 1000)) },
            clientId: `call:${callId}:end`,
          })
        : null;
    const userId = row.userId;
    const open = await tx
      .select({ id: phoneCalls.id, status: phoneCalls.status, practice: phoneCalls.practice })
      .from(phoneCalls)
      .where(and(eq(phoneCalls.callId, callId), inArray(phoneCalls.status, ['queued', 'calling', 'dialing', 'active', 'waiting_owner'])))
      .for('update');
    const phones: Array<{ id: string; status: 'completed' | 'failed' }> = [];
    const cards: Envelope[] = [];
    // 대행 전화는 사용자가 있는 통화에만 있다.
    for (const phone of userId ? open : []) {
      // 받기만 한 전화는 대행 전화가 `active` 여도 통화가 이어진 적이 없으면 「연결 실패」다.
      const talking = row.status === 'active' && (phone.status === 'active' || phone.status === 'waiting_owner');
      const status = talking && !BROKEN.has(reason) ? 'completed' : 'failed';
      await tx
        .update(phoneCalls)
        .set({ status, endedAt: at, ...(status === 'completed' ? { outcome: 'cut' as const, result: { outcome: 'cut' as const, agreed: 'unclear' as const } } : {}) })
        .where(eq(phoneCalls.id, phone.id));
      // 실제 전화의 질문 카드는 통화가 끝나도 24시간 열어 둔다(명세 14 §8.5).
      if (phone.practice) cards.push(...(await expirePhoneQuestions(tx, { userId: userId!, phoneCallId: phone.id })).envs);
      phones.push({ id: phone.id, status });
    }
    // 통화 세션은 전화를 먼저 닫고 부를 수 있어 `open` 에 없는 실제 전화도 본다.
    const real = userId ? await tx.select({ id: phoneCalls.id }).from(phoneCalls).where(and(eq(phoneCalls.callId, callId), eq(phoneCalls.practice, false))) : [];
    for (const { id } of real) cards.push(...(await closePhoneAnswerWindow(tx, { userId: userId!, phoneCallId: id, now: at })));
    return { userId: row.userId, phones, line, cards };
  });
  if (!closed) return false;
  const { userId } = closed;
  if (userId) {
    if (closed.line?.env) await publishEnvelope(redis, userId, closed.line.env);
    for (const env of closed.cards) await publishEnvelope(redis, userId, env);
    await publishEvent(db, redis, userId, 'call.changed', { callId, status: 'ended', endReason: reason });
    for (const phone of closed.phones) await publishEvent(db, redis, userId, 'phone.changed', { phoneCallId: phone.id, status: phone.status });
  }
  // 방을 못 지워도 통화는 닫혔다(빈 방은 LiveKit 이 스스로 치운다).
  await rooms?.deleteRoom(callId).catch((e: unknown) => console.warn(JSON.stringify({ event: 'room_delete_failed', callId, error: e instanceof Error ? e.name : 'unknown' })));
  return true;
}

/** 어느 로그인 세션의 통화를 끊는가. `all` 은 다, `only` 는 그 세션들 것, `keep` 은 그 세션 것만 남긴다. */
export type CallCut = 'all' | { only: string[] } | { keep: string };

/**
 * 로그인이 끊긴 세션의 열린 통화를 닫는다(명세 09 §5). 붙어 있는 통화는 세션을 폐기해도 남는다.
 * 던지지 않는다: 통화를 못 닫아도 비밀번호 바꾸기·로그아웃은 된다.
 */
export async function closeSessionCalls(deps: CallDeps, userId: string, cut: CallCut, now: number): Promise<void> {
  const failed = (e: unknown) => console.error(JSON.stringify({ event: 'call_close_failed', error: e instanceof Error ? e.name : 'unknown' }));
  try {
    const whose =
      cut === 'all' ? undefined : 'only' in cut ? inArray(calls.sessionId, cut.only) : and(isNotNull(calls.sessionId), ne(calls.sessionId, cut.keep));
    if (cut !== 'all' && 'only' in cut && cut.only.length === 0) return;
    const live = await deps.db.select({ id: calls.id }).from(calls).where(and(eq(calls.userId, userId), ne(calls.status, 'ended'), whose));
    for (const c of live) await closeCall(deps, c.id, 'user', now).catch(failed);
  } catch (e) {
    failed(e);
  }
}
