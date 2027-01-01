// 용건 서비스(명세 05 §5). `peer_errands` 의 상태는 여기서만 바꾼다. 모든 길은 용건 행 잠금으로 줄 선다.
import { and, asc, count, eq, gte, inArray, lte, max, ne, or, sql } from 'drizzle-orm';
import { appendEvent, blocks, contacts, peerErrands, peerMessages, peerProposals, peerQuestions, users, type DbExecutor } from '@pickle/db';
import {
  asksForSecret,
  MEMO_MAX,
  parsePlace,
  parseStartsAt,
  ROW_LABEL_MAX,
  ROW_VALUE_MAX,
  ROWS_MAX,
  SAY_MAX,
  type ClosedReason,
} from '@pickle/protocol';
import { publishEnvelope, type Envelope } from '../bus.js';
import type { PeerChange, PeerDeps, PeerWork, SpeakerAction, TurnToken } from './ports.js';
import { isGone } from '../accountDeletion.js';
import { settleFriendRequest, withdrawFriendRequest } from '../friendRequests.js';
import { grantFriendTickets } from '../tickets.js';
import { publishUsage } from '../usage.js';
import { allowedActions, ASKING_OWNER_TEXT, closeAfterReply, kstDayStart, openRefusal, PEER_LIMITS, type OpenRefusal } from './rules.js';

type Errand = typeof peerErrands.$inferSelect;

/** 한 트랜잭션으로 하고, 이벤트 발행·큐 넣기·카드 맞추기는 커밋 뒤에 한다. */
export async function runPeer<T>(deps: PeerDeps, fn: (w: PeerWork) => Promise<T>): Promise<T> {
  const later: Array<() => Promise<unknown>> = [];
  const changes: PeerChange[] = [];
  const envs: Array<{ userId: string; env: Envelope }> = [];
  const out = await deps.db.transaction(async (tx) => {
    const w: PeerWork = { tx, now: deps.now(), deps, after: (f) => void later.push(f), changed: (c) => void changes.push(c) };
    const result = await fn(w);
    // 사용자 행 잠금 순서가 엇갈리지 않게 끝에서 사용자 순으로 쓴다.
    const seen = new Set<string>();
    const pairs = changes
      .flatMap((c) => c.userIds.map((userId) => ({ userId, errandId: c.errandId })))
      .filter((p) => !seen.has(p.userId + p.errandId) && seen.add(p.userId + p.errandId))
      .sort((a, b) => a.userId.localeCompare(b.userId));
    for (const p of pairs) {
      const ev = await appendEvent(tx, p.userId, 'peer.changed', { errandId: p.errandId });
      envs.push({ userId: p.userId, env: { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } });
    }
    return result;
  });
  for (const { userId, env } of envs) await publishEnvelope(deps.redis, userId, env);
  for (const change of changes) await deps.changed?.(change);
  for (const f of later) await f();
  return out;
}

/** 둘이 서로 추가했으면 연결이다. */
export async function isConnected(db: DbExecutor, a: string, b: string): Promise<boolean> {
  const [r] = await db
    .select({ n: count() })
    .from(contacts)
    .where(or(and(eq(contacts.userId, a), eq(contacts.peerUserId, b)), and(eq(contacts.userId, b), eq(contacts.peerUserId, a))));
  return r!.n === 2;
}

/** 두 사람의 연결을 바꾸거나 읽고 쓰는 길은 줄 선다. 트랜잭션이 끝날 때 풀린다. */
export async function lockPeerPair(tx: DbExecutor, a: string, b: string): Promise<void> {
  const key = `contact-pair:${[a, b].sort().join(':')}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
}

/** 말하는 쪽에 들어가는 것이 바뀌었다. 만들던 말은 버려진다. */
export async function bumpShareVersion(tx: DbExecutor, userId: string): Promise<void> {
  await tx.update(users).set({ shareVersion: sql`${users.shareVersion} + 1` }).where(eq(users.id, userId));
}

const otherOf = (e: Errand, userId: string): string => (e.requesterId === userId ? e.responderId : e.requesterId);
/** 이 용건을 화면에 낼 수 있는 사람. 전하지 않는 용건은 요청자만 안다. */
const audience = (e: Errand): string[] => (e.noRedeliver ? [e.requesterId] : [e.requesterId, e.responderId]);
/** 이 사람이 이 용건의 참여자인지. */
const sees = (e: Errand, userId: string): boolean => audience(e).includes(userId);

async function lock(tx: DbExecutor, errandId: string): Promise<Errand | undefined> {
  const [e] = await tx.select().from(peerErrands).where(eq(peerErrands.id, errandId)).for('update');
  return e;
}

async function update(tx: DbExecutor, errandId: string, set: Partial<typeof peerErrands.$inferInsert>): Promise<void> {
  await tx.update(peerErrands).set(set).where(eq(peerErrands.id, errandId));
}

/** 차례인 쪽의 일을 넣는다. */
async function enqueue(w: PeerWork, errandId: string): Promise<void> {
  const [r] = await w.tx.update(peerErrands).set({ step: sql`${peerErrands.step} + 1` }).where(eq(peerErrands.id, errandId)).returning({ step: peerErrands.step });
  w.after(() => w.deps.transport.deliver(errandId, r!.step));
}

/** 열린 질문·확인을 닫는다. */
async function voidOpen(tx: DbExecutor, errandId: string, status: 'void' | 'expired'): Promise<void> {
  await tx.update(peerQuestions).set({ status }).where(and(eq(peerQuestions.errandId, errandId), eq(peerQuestions.status, 'open')));
  await tx.update(peerProposals).set({ status }).where(and(eq(peerProposals.errandId, errandId), eq(peerProposals.status, 'open')));
}

async function close(w: PeerWork, e: Errand, reason: ClosedReason): Promise<void> {
  await voidOpen(w.tx, e.id, reason === 'expired' ? 'expired' : 'void');
  await update(w.tx, e.id, { state: 'closed', closedReason: reason, closedAt: w.now, waitUntil: null, retryAt: null });
  w.changed({ errandId: e.id, userIds: audience(e), kind: 'closed' });
}

/** 지금 차례를 시작할 수 있는가. 연결을 기다리는 용건은 요청자의 첫 말만 만든다. */
const speakable = (e: Errand): boolean => e.state === 'active' || (e.state === 'held' && e.n === 0 && e.turnUserId === e.requesterId);

export type OpenResult = { ok: true; errandId: string } | { ok: false; reason: OpenRefusal | 'not_contact' };

export async function openErrand(deps: PeerDeps, o: { requesterId: string; responderId: string; quote: string; followsErrandId?: string }): Promise<OpenResult> {
  return runPeer(deps, async (w): Promise<OpenResult> => {
    const { tx, now } = w;
    // 한도를 세는 동안 같은 사람의 다른 새 용건은 기다린다.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'peer-open:' + o.requesterId}))`);
    // 상대가 나를 추가·삭제하는 것과 겹쳐도 커밋된 연결을 읽는다.
    await lockPeerPair(tx, o.requesterId, o.responderId);
    if (await isGone(tx, o.requesterId)) return { ok: false, reason: 'not_contact' };
    const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, o.requesterId), eq(contacts.peerUserId, o.responderId)));
    if (!contact) return { ok: false, reason: 'not_contact' };
    // 상대가 나를 차단했거나 지우는 중·탈퇴했으면 보낼 수 없다. 어느 쪽인지는 알리지 않는다.
    const [blocked] = await tx.select({ id: blocks.id }).from(blocks).where(and(eq(blocks.userId, o.responderId), eq(blocks.peerUserId, o.requesterId)));
    if (blocked || (await isGone(tx, o.responderId))) return { ok: false, reason: 'unavailable' };

    const mine = eq(peerErrands.requesterId, o.requesterId);
    const withPeer = eq(peerErrands.responderId, o.responderId);
    const today = gte(peerErrands.createdAt, kstDayStart(now));
    const n = async (where: ReturnType<typeof and>) => (await tx.select({ n: count() }).from(peerErrands).where(where))[0]!.n;
    const [user] = await tx.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, o.requesterId));
    const refusal = openRefusal({
      openWithPeer: await n(and(mine, withPeer, ne(peerErrands.state, 'closed'))),
      todayWithPeer: await n(and(mine, withPeer, today)),
      todayTotal: await n(and(mine, today)),
      accountAgeMs: now.getTime() - user!.createdAt.getTime(),
    });
    if (refusal) return { ok: false, reason: refusal };

    const connected = await isConnected(tx, o.requesterId, o.responderId);
    const [e] = await tx
      .insert(peerErrands)
      .values({ requesterId: o.requesterId, responderId: o.responderId, quote: o.quote, state: connected ? 'active' : 'held', turnUserId: o.requesterId, createdAt: now, followsErrandId: o.followsErrandId ?? null })
      .returning();
    await enqueue(w, e!.id);
    w.changed({ errandId: e!.id, userIds: [o.requesterId], kind: 'opened' });
    return { ok: true, errandId: e!.id };
  });
}

async function shareVersions(tx: DbExecutor, a: string, b: string): Promise<[number, number]> {
  const rows = await tx.select({ id: users.id, v: users.shareVersion }).from(users).where(inArray(users.id, [a, b]));
  const of = (id: string) => rows.find((r) => r.id === id)!.v;
  return [of(a), of(b)];
}

async function counts(tx: DbExecutor, errandId: string, userId: string): Promise<{ asks: number; proposals: number }> {
  const [q] = await tx.select({ n: count() }).from(peerQuestions).where(and(eq(peerQuestions.errandId, errandId), eq(peerQuestions.userId, userId)));
  const [p] = await tx.select({ n: count() }).from(peerProposals).where(eq(peerProposals.errandId, errandId));
  return { asks: q!.n, proposals: p!.n };
}

/** 말을 만들기 전에 부른다. 지금 말할 차례가 없으면 null. */
export async function beginTurn(deps: PeerDeps, errandId: string): Promise<TurnToken | null> {
  return deps.db.transaction(async (tx) => {
    const e = await lock(tx, errandId);
    if (!e || !speakable(e) || (e.retryAt && e.retryAt > deps.now())) return null;
    const userId = e.turnUserId;
    const peerId = otherOf(e, userId);
    const side = userId === e.requesterId ? 'requester' : 'responder';
    const [shareVersion, peerShareVersion] = await shareVersions(tx, userId, peerId);
    const allowed = allowedActions({ side, n: e.n, ...(await counts(tx, e.id, userId)) });
    return { errandId: e.id, userId, peerId, side, n: e.n, shareVersion, peerShareVersion, allowed };
  });
}

export type CommitResult =
  | { result: 'ok' }
  /** 그 사이에 바뀌었다. 만든 것을 버린다. */
  | { result: 'stale' }
  /** 값이 규칙에 맞지 않다. `reason` 을 도구 결과로 돌려 다시 만든다. */
  | { result: 'rejected'; reason: 'not_allowed' | 'length' | 'secret' | 'starts_at' | 'place' | 'rows' };

type Rejected = Extract<CommitResult, { result: 'rejected' }>;
const rejected = (reason: Rejected['reason']): Rejected => ({ result: 'rejected', reason });

/** 만든 말을 쓴다. 차례를 시작할 때와 용건·두 사람의 공유 판이 같을 때만 쓴다. */
export async function commitTurn(deps: PeerDeps, turn: TurnToken, action: SpeakerAction): Promise<CommitResult> {
  return runPeer(deps, async (w): Promise<CommitResult> => {
    const { tx, now } = w;
    const e = await lock(tx, turn.errandId);
    if (!e || !speakable(e) || e.turnUserId !== turn.userId || e.n !== turn.n) return { result: 'stale' };
    const [v, pv] = await shareVersions(tx, turn.userId, turn.peerId);
    if (v !== turn.shareVersion || pv !== turn.peerShareVersion) {
      await enqueue(w, e.id);
      return { result: 'stale' };
    }
    if (e.state === 'active' && !(await isConnected(tx, e.requesterId, e.responderId))) {
      await update(tx, e.id, { state: 'held' });
      return { result: 'stale' };
    }

    if (action.kind === 'failed') {
      const failures = e.failures + 1;
      if (failures >= PEER_LIMITS.failures) await close(w, e, 'failed');
      else await update(tx, e.id, { failures, retryAt: new Date(now.getTime() + PEER_LIMITS.retryMs) });
      return { result: 'ok' };
    }

    const mine = await counts(tx, e.id, turn.userId);
    if (!allowedActions({ side: turn.side, n: e.n, ...mine }).includes(action.kind)) return rejected('not_allowed');
    const first = e.n === 0;
    const reset = { failures: 0, retryAt: null };
    const waitUntil = new Date(now.getTime() + PEER_LIMITS.ownerWaitMs);
    const say = (kind: 'model' | 'fixed', text: string) => tx.insert(peerMessages).values({ errandId: e.id, n: e.n + 1, senderId: turn.userId, kind, text, createdAt: now });

    if (action.kind === 'reply') {
      const text = action.text.trim();
      if (!text || text.length > SAY_MAX) return rejected('length');
      const modelMessages = e.modelMessages + 1;
      await say('model', text);
      await update(tx, e.id, { ...reset, n: e.n + 1, modelMessages, turnUserId: turn.peerId });
      const reason = closeAfterReply({ first, close: action.close === true, modelMessages });
      if (reason) await close(w, e, reason);
      else {
        // 연결을 기다리는 용건은 응답자의 모델을 부르지 않는다.
        if (e.state === 'active') await enqueue(w, e.id);
        // `started` 는 상대에게 닿는 첫 말이다(상대에게 대화 시작을 알린다).
        w.changed({ errandId: e.id, userIds: audience(e), kind: first && e.state === 'active' ? 'started' : 'message' });
      }
      return { result: 'ok' };
    }

    if (action.kind === 'ask_owner') {
      const question = action.question.trim();
      if (!question || question.length > SAY_MAX) return rejected('length');
      if (asksForSecret(question)) return rejected('secret');
      await tx.insert(peerQuestions).values({ errandId: e.id, userId: turn.userId, question, createdAt: now, expiresAt: waitUntil });
      // 첫 차례에는 답할 말이 아직 없다.
      if (!first) await say('fixed', ASKING_OWNER_TEXT);
      await update(tx, e.id, { ...reset, n: first ? e.n : e.n + 1, state: 'waiting_owner', waitUntil });
      w.changed({ errandId: e.id, userIds: first ? [turn.userId] : audience(e), kind: 'question' });
      return { result: 'ok' };
    }

    const base = { errandId: e.id, createdAt: now, expiresAt: waitUntil };
    let values: typeof peerProposals.$inferInsert;
    if (action.kind === 'propose') {
      const startsAt = parseStartsAt(action.startsAt, now);
      if (!startsAt) return rejected('starts_at');
      const place = action.place?.trim() ? parsePlace(action.place) : undefined;
      if (place === null) return rejected('place');
      const memo = action.memo?.trim() || null;
      if (memo && memo.length > MEMO_MAX) return rejected('length');
      if (memo && asksForSecret(memo)) return rejected('secret');
      values = { ...base, version: 0, kind: 'appointment', startsAt, place: place ?? null, memo };
    } else {
      const rows = action.rows.map((r) => ({ label: r.label.trim(), value: r.value.trim() }));
      if (rows.length < 1 || rows.length > ROWS_MAX || rows.some((r) => !r.label || !r.value || r.label.length > ROW_LABEL_MAX || r.value.length > ROW_VALUE_MAX)) return rejected('rows');
      if (rows.some((r) => asksForSecret(r.label) || asksForSecret(r.value))) return rejected('secret');
      values = { ...base, version: 0, kind: 'action', rows, targetUserId: e.responderId };
    }
    const [last] = await tx.select({ v: max(peerProposals.version) }).from(peerProposals).where(eq(peerProposals.errandId, e.id));
    await voidOpen(tx, e.id, 'void');
    await tx.insert(peerProposals).values({ ...values, version: (last!.v ?? 0) + 1 });
    await update(tx, e.id, { ...reset, state: 'waiting_owner', waitUntil });
    w.changed({ errandId: e.id, userIds: audience(e), kind: 'proposal' });
    return { result: 'ok' };
  });
}

export type OwnerResult = { result: 'ok' } | { result: 'not_found' } | { result: 'conflict' };

/** 주인의 답을 받은 뒤 다시 움직인다. 연결이 없으면 기다린다. */
async function resume(w: PeerWork, e: Errand, turnUserId: string): Promise<void> {
  const state = (await isConnected(w.tx, e.requesterId, e.responderId)) ? 'active' : 'held';
  await update(w.tx, e.id, { state, turnUserId, waitUntil: null });
  if (speakable({ ...e, state, turnUserId })) await enqueue(w, e.id);
  w.changed({ errandId: e.id, userIds: audience(e), kind: state === 'active' ? 'resumed' : 'held' });
}

/** 질문의 답. `text: null` 은 「답하지 않기」. */
export async function answerQuestion(deps: PeerDeps, userId: string, questionId: string, text: string | null): Promise<OwnerResult> {
  return runPeer(deps, async (w): Promise<OwnerResult> => {
    const [found] = await w.tx.select().from(peerQuestions).where(and(eq(peerQuestions.id, questionId), eq(peerQuestions.userId, userId)));
    if (!found) return { result: 'not_found' };
    const e = await lock(w.tx, found.errandId);
    const [q] = await w.tx.select().from(peerQuestions).where(eq(peerQuestions.id, questionId));
    if (!e || e.state !== 'waiting_owner' || q!.status !== 'open' || q!.expiresAt <= w.now) return { result: 'conflict' };
    const answer = text?.trim().slice(0, SAY_MAX) || null;
    await w.tx.update(peerQuestions).set({ status: answer ? 'answered' : 'declined', answer }).where(eq(peerQuestions.id, questionId));
    await resume(w, e, userId);
    return { result: 'ok' };
  });
}

/** 확인 카드의 답. 약속은 둘 다, 부탁은 해 줄 사람 하나가 승인한다. */
export async function answerProposal(deps: PeerDeps, userId: string, proposalId: string, o: { version: number; approve: boolean; text?: string }): Promise<OwnerResult> {
  return runPeer(deps, async (w): Promise<OwnerResult> => {
    const [found] = await w.tx.select().from(peerProposals).where(eq(peerProposals.id, proposalId));
    if (!found) return { result: 'not_found' };
    const e = await lock(w.tx, found.errandId);
    if (!e || !sees(e, userId) || (found.kind === 'action' && found.targetUserId !== userId)) return { result: 'not_found' };
    const [p] = await w.tx.select().from(peerProposals).where(eq(peerProposals.id, proposalId));
    const mine = userId === e.requesterId ? 'requesterAnswer' : 'responderAnswer';
    const theirs = mine === 'requesterAnswer' ? p!.responderAnswer : p!.requesterAnswer;
    if (e.state !== 'waiting_owner' || p!.status !== 'open' || p!.version !== o.version || p![mine] !== null || p!.expiresAt <= w.now) return { result: 'conflict' };
    if (o.approve && p!.startsAt && p!.startsAt <= w.now) return { result: 'conflict' };
    if (!(await isConnected(w.tx, e.requesterId, e.responderId))) return { result: 'conflict' };

    const set = (values: Partial<typeof peerProposals.$inferInsert>) => w.tx.update(peerProposals).set(values).where(eq(peerProposals.id, proposalId));
    if (!o.approve) {
      await set({ [mine]: 'reject', status: 'rejected', rejectText: o.text?.trim().slice(0, SAY_MAX) || null });
      if (p!.kind === 'action') await close(w, e, 'declined');
      else await resume(w, e, userId);
    } else if (p!.kind === 'appointment' && theirs !== 'approve') {
      await set({ [mine]: 'approve' });
      w.changed({ errandId: e.id, userIds: audience(e), kind: 'proposal' });
    } else {
      await set({ [mine]: 'approve', status: 'agreed' });
      await close(w, e, 'agreed');
      if (p!.kind === 'action') await w.deps.tasks.create(w, { proposalId });
    }
    return { result: 'ok' };
  });
}

/** 「그만두기」. 요청자면 `cancelled`, 응답자면 `declined`. */
export async function cancelErrand(deps: PeerDeps, userId: string, errandId: string): Promise<OwnerResult> {
  return runPeer(deps, async (w): Promise<OwnerResult> => {
    const e = await lock(w.tx, errandId);
    if (!e || !sees(e, userId)) return { result: 'not_found' };
    if (e.state === 'closed') return { result: 'conflict' };
    await close(w, e, userId === e.requesterId ? 'cancelled' : 'declined');
    return { result: 'ok' };
  });
}

/**
 * 확정한 약속을 혼자 취소한다. 상대가 나를 삭제·차단했으면 같은 성공이지만 상대에게는 아무것도 내지 않는다.
 */
export async function cancelAppointment(deps: PeerDeps, userId: string, proposalId: string): Promise<OwnerResult> {
  return runPeer(deps, async (w): Promise<OwnerResult> => {
    const [found] = await w.tx.select().from(peerProposals).where(eq(peerProposals.id, proposalId));
    if (!found || found.kind !== 'appointment') return { result: 'not_found' };
    const e = await lock(w.tx, found.errandId);
    if (!e || (userId !== e.requesterId && userId !== e.responderId)) return { result: 'not_found' };
    const [p] = await w.tx.select().from(peerProposals).where(eq(peerProposals.id, proposalId));
    const [myHidden, theirHidden] = userId === e.requesterId ? [p!.requesterHiddenAt, p!.responderHiddenAt] : [p!.responderHiddenAt, p!.requesterHiddenAt];
    if (myHidden) return { result: 'conflict' };
    if (p!.status === 'cancelled') return { result: 'ok' };
    if (p!.status !== 'agreed') return { result: 'conflict' };
    await w.tx.update(peerProposals).set({ status: 'cancelled', cancelledAt: w.now, cancelledBy: userId }).where(eq(peerProposals.id, proposalId));
    w.changed({ errandId: e.id, userIds: theirHidden ? [userId] : [userId, otherOf(e, userId)], kind: 'appointment_cancelled' });
    return { result: 'ok' };
  });
}

const between = (a: string, b: string) =>
  or(and(eq(peerErrands.requesterId, a), eq(peerErrands.responderId, b)), and(eq(peerErrands.requesterId, b), eq(peerErrands.responderId, a)));

/** 연락처를 더한 트랜잭션 안에서 부른다. 서로 연결됐으면 기다리던 용건을 잇는다. */
export async function onConnected(w: PeerWork, a: string, b: string): Promise<void> {
  if (!(await isConnected(w.tx, a, b))) return;
  await settleFriendRequest(w.tx, a, b);
  const granted = await grantFriendTickets(w.tx, [a, b]);
  // 자동 사용으로 막혀 있던 앱이 새 티켓을 바로 안다.
  if (granted.length > 0) w.after(async () => void (await Promise.all(granted.map((id) => publishUsage(w.deps.db, w.deps.redis, id, w.deps.now())))));
  const held = await w.tx.select().from(peerErrands).where(and(between(a, b), eq(peerErrands.state, 'held'), eq(peerErrands.noRedeliver, false))).orderBy(asc(peerErrands.id)).for('update');
  for (const e of held) {
    await update(w.tx, e.id, { state: 'active' });
    await enqueue(w, e.id);
    w.changed({ errandId: e.id, userIds: audience(e), kind: 'resumed' });
  }
}

/**
 * `by` 가 `other` 를 삭제·차단한 트랜잭션 안에서 부른다. 내가 연 용건은 그만두고, 상대가 연 용건은 연결을 기다린다.
 * 확정한 약속은 내 쪽에서만 빠지고, 내가 맡은 부탁 작업은 그만둔다.
 */
export async function onDisconnected(w: PeerWork, by: string, other: string, o: { blocked: boolean }): Promise<void> {
  const rows = await w.tx.select().from(peerErrands).where(between(by, other)).orderBy(asc(peerErrands.id)).for('update');
  for (const e of rows) {
    const mine = e.requesterId === by;
    await w.tx
      .update(peerProposals)
      .set(mine ? { requesterHiddenAt: w.now } : { responderHiddenAt: w.now })
      .where(and(eq(peerProposals.errandId, e.id), eq(peerProposals.status, 'agreed')));
    if (e.state === 'closed') continue;
    if (mine) await close(w, e, 'cancelled');
    else {
      const noRedeliver = e.noRedeliver || o.blocked;
      await voidOpen(w.tx, e.id, 'void');
      await update(w.tx, e.id, { state: 'held', noRedeliver, waitUntil: null, retryAt: null });
      w.changed({ errandId: e.id, userIds: noRedeliver ? [e.requesterId] : audience(e), kind: 'held' });
    }
  }
  await withdrawFriendRequest(w.tx, by, other);
  // 차례를 쓰는 쪽(용건 → 사용자)과 같은 순서로 잠근다.
  await bumpShareVersion(w.tx, by);
  await w.deps.tasks.cancel(w, { userId: by, peerId: other });
}

/** 기다림이 끝난 용건을 닫는다(worker 의 1분 정리). */
export async function expireDue(deps: PeerDeps): Promise<number> {
  const now = deps.now();
  // 상대가 나를 추가하기를 기다리는 용건(`held`)은 끝내지 않는다(명세 21 §4).
  const due = and(eq(peerErrands.state, 'waiting_owner'), lte(peerErrands.waitUntil, now));
  const rows = await deps.db.select({ id: peerErrands.id }).from(peerErrands).where(due);
  let closed = 0;
  for (const { id } of rows) {
    await runPeer(deps, async (w) => {
      // 고른 뒤에 바뀌었을 수 있어 잠그고 다시 본다.
      const [e] = await w.tx.select().from(peerErrands).where(and(eq(peerErrands.id, id), due)).for('update');
      if (!e) return;
      await close(w, e, 'expired');
      closed++;
    });
  }
  return closed;
}

/** 일이 사라진 용건을 다시 넣는다(worker 의 1분 정리가 job 이 없는 것을 골라 부른다). */
export async function requeueErrand(deps: PeerDeps, errandId: string): Promise<boolean> {
  return runPeer(deps, async (w) => {
    const e = await lock(w.tx, errandId);
    if (!e || !speakable(e) || (e.retryAt && e.retryAt > w.now)) return false;
    await enqueue(w, e.id);
    return true;
  });
}

/** 모델을 부를 수 없는 동안(상대별 하루 한도) 차례를 미룬다. 상태와 차례는 그대로다. */
export async function deferTurn(deps: PeerDeps, errandId: string, until: Date): Promise<void> {
  await runPeer(deps, async (w) => {
    const e = await lock(w.tx, errandId);
    if (!e || !speakable(e)) return;
    await update(w.tx, e.id, { retryAt: until });
    // 요청자의 카드가 「답을 기다리는 중」이 된다.
    w.changed({ errandId: e.id, userIds: [e.requesterId], kind: 'message' });
  });
}

/** 24시간 무답 알림은 용건마다 한 번이다. 이번에 표시했으면 true. */
export async function markReminded(deps: PeerDeps, errandId: string): Promise<boolean> {
  return runPeer(deps, async (w) => {
    const e = await lock(w.tx, errandId);
    if (!e || e.state === 'closed' || e.remindedAt) return false;
    await update(w.tx, e.id, { remindedAt: w.now });
    w.changed({ errandId: e.id, userIds: [e.requesterId], kind: 'message' });
    return true;
  });
}
