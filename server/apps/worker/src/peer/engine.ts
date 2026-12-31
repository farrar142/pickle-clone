// `peer` 큐의 차례 하나와 1분 정리(명세 05 §5·§9). 모델·검사는 `Speaker` 뒤에 있고, 볼트·컴퓨터 의존은 받지 않는다.
import { and, eq, inArray, isNull, lte, ne, or, sql, like } from 'drizzle-orm';
import type { Queue } from 'bullmq';
import { cards, peerErrands, peerMessages, peerProposals, peerUsage, type Db } from '@pickle/db';
import {
  beginTurn, commitTurn, deferTurn, expireDue, kstDayStart, markReminded, NO_PEER_TASKS, peerNameOf, requeueErrand,
  type PeerDeps, type Speaker, type SpeakerAction, type TurnToken,
} from '@pickle/events';
import type { PeerJob } from '@pickle/queues';
import { postPeerBubble } from '@pickle/core/peer/outside.js';
import { kstDay, sendPeerPush, type PeerNotifyDeps } from './cards.js';

/** 상대가 건 용건으로 내 모델을 부르는 차례의 하루 한도(명세 05 §9). */
export const PEER_TURNS_PER_PEER = 20;
export const PEER_TURNS_TOTAL = 60;
const DAY = 24 * 60 * 60 * 1000;

/** 한도 안이면 차례 하나를 세고 true. 사용자별 `peer-lock` 안에서 부른다. */
async function countTurn(db: Db, turn: TurnToken, now: Date): Promise<boolean> {
  const day = kstDay(now);
  const rows = await db.select({ peer: peerUsage.peerUserId, turns: peerUsage.modelTurns }).from(peerUsage).where(and(eq(peerUsage.userId, turn.userId), eq(peerUsage.day, day)));
  const withPeer = rows.find((r) => r.peer === turn.peerId)?.turns ?? 0;
  if (withPeer >= PEER_TURNS_PER_PEER || rows.reduce((sum, r) => sum + r.turns, 0) >= PEER_TURNS_TOTAL) return false;
  await db
    .insert(peerUsage)
    .values({ userId: turn.userId, peerUserId: turn.peerId, day, modelTurns: 1 })
    .onConflictDoUpdate({ target: [peerUsage.userId, peerUsage.peerUserId, peerUsage.day], set: { modelTurns: sql`${peerUsage.modelTurns} + 1` } });
  return true;
}

export const peerFullText = (name: string): string => `${name}님 피클이 오늘은 더 받을 수 없어요. 내일 다시 전할게요.`;

/** 상대 피클이 오늘 더 받을 수 없으면 보낸 사람에게 알린다. 하루에 용건마다 한 번이다. */
async function tellSenderFull(deps: PeerDeps, turn: TurnToken, now: Date): Promise<void> {
  const name = await peerNameOf(deps.db, turn.peerId, turn.userId);
  await postPeerBubble(deps, { userId: turn.peerId, errandId: turn.errandId, clientId: `peer-full:${turn.errandId}:${kstDay(now)}`, text: peerFullText(name), external: false });
}

/** `userId` 차례의 말 하나를 만들어 쓴다. 차례가 지났으면 아무것도 하지 않는다. */
export async function runPeerTurn(deps: PeerDeps, speaker: Speaker, errandId: string, userId: string): Promise<void> {
  const begun = await beginTurn(deps, errandId);
  // 같은 용건의 다른 job 이 먼저 말했다. 새 차례의 job 은 그때 들어갔다.
  if (!begun || begun.userId !== userId) return;
  const turn = deps.tasks === NO_PEER_TASKS ? { ...begun, allowed: begun.allowed.filter((a) => a !== 'request_owner_action') } : begun;
  const now = deps.now();
  if (turn.side === 'responder' && !(await countTurn(deps.db, turn, now))) {
    await deferTurn(deps, errandId, new Date(kstDayStart(now).getTime() + DAY));
    await tellSenderFull(deps, turn, now);
    return;
  }
  let action: SpeakerAction;
  try {
    action = await speaker.speak(turn, now);
  } catch (e) {
    console.error('[worker] 말하는 쪽 실패', { errandId }, e);
    action = { kind: 'failed' };
  }
  if (action.kind !== 'failed' && !turn.allowed.includes(action.kind)) action = { kind: 'failed' };
  const result = await commitTurn(deps, turn, action);
  // 규칙에 맞지 않는 값은 말하는 쪽이 고쳐 냈어야 한다. 못 고쳤으면 실패 한 번이다.
  if (result.result === 'rejected') await commitTurn(deps, turn, { kind: 'failed' });
}

/** 아직 처리할 job 이 있는 용건. */
async function queuedErrands(queue: Queue<PeerJob>): Promise<Set<string>> {
  const jobs = await queue.getJobs(['active', 'waiting', 'delayed', 'prioritized', 'paused'], 0, -1);
  return new Set(jobs.map((j) => j.data.errandId));
}

/** 「아직 답이 없어요」: 24시간 동안 상대의 답이 없는 용건의 요청자에게 한 번. */
async function remind(deps: PeerDeps, notify: PeerNotifyDeps): Promise<void> {
  const now = deps.now();
  const rows = await deps.db
    .select()
    .from(peerErrands)
    .where(and(ne(peerErrands.state, 'closed'), isNull(peerErrands.remindedAt), lte(peerErrands.createdAt, new Date(now.getTime() - DAY))));
  if (rows.length === 0) return;
  const ids = rows.map((e) => e.id);
  const replied = await deps.db
    .select({ id: peerMessages.errandId })
    .from(peerMessages)
    .innerJoin(peerErrands, eq(peerErrands.id, peerMessages.errandId))
    .where(and(inArray(peerMessages.errandId, ids), eq(peerMessages.kind, 'model'), eq(peerMessages.senderId, peerErrands.responderId)));
  const proposed = await deps.db.select({ id: peerProposals.errandId }).from(peerProposals).where(inArray(peerProposals.errandId, ids));
  const answered = new Set([...replied, ...proposed].map((r) => r.id));
  for (const e of rows) {
    // 내 답을 기다리는 용건은 상대가 늦는 것이 아니다.
    if (answered.has(e.id) || (e.state === 'waiting_owner' && e.turnUserId === e.requesterId)) continue;
    if (!(await markReminded(deps, e.id))) continue;
    const [card] = await deps.db
      .select({ id: cards.id })
      .from(cards)
      .where(and(eq(cards.peerErrandId, e.id), eq(cards.userId, e.requesterId), like(cards.bundleRef, 'peer-card@%')));
    await sendPeerPush(notify, e, {
      userId: e.requesterId,
      errandId: e.id,
      cardId: card?.id ?? '',
      kind: 'result',
      title: await peerNameOf(deps.db, e.requesterId, e.responderId),
      body: '아직 답이 없어요',
    });
  }
}

/** job 이 사라진 차례를 다시 넣는다. */
async function requeue(deps: PeerDeps, queue: Queue<PeerJob>): Promise<void> {
  const now = deps.now();
  const speakable = or(eq(peerErrands.state, 'active'), and(eq(peerErrands.state, 'held'), eq(peerErrands.n, 0), eq(peerErrands.turnUserId, peerErrands.requesterId)));
  const due = or(isNull(peerErrands.retryAt), lte(peerErrands.retryAt, now));
  const rows = await deps.db.select({ id: peerErrands.id }).from(peerErrands).where(and(speakable, due));
  if (rows.length === 0) return;
  const queued = await queuedErrands(queue);
  for (const { id } of rows) if (!queued.has(id)) await requeueErrand(deps, id);
}

/** 1분 정리: 만료를 닫고, 24시간 알림을 보내고, 빠진 차례를 넣는다. 말하는 쪽이 없으면 넣지 않는다. */
export async function sweepPeer(deps: PeerDeps, o: { notify: PeerNotifyDeps; queue?: Queue<PeerJob> }): Promise<void> {
  await expireDue(deps);
  await remind(deps, o.notify);
  if (o.queue) await requeue(deps, o.queue);
}
