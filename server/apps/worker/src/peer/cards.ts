// 용건이 바뀐 뒤 카드와 푸시를 DB 의 지금 값에 맞춘다(명세 05 §10). 몇 번을 돌려도 같다.
import { isDeepStrictEqual } from 'node:util';
import { and, asc, desc, eq, gt, isNull, lt, notLike, or, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { cards, contacts, messages, peerErrands, peerMessages, peerProposals, peerQuestions, peerUsage, users, type Db, type DbExecutor, notRewound } from '@pickle/db';
import { peerNameOf, proposalRows, proposalStatusFor, publishEnvelope, putPeerCardTx, putPeerResultCardTx, type Envelope } from '@pickle/events';
import { PEER_CARD_REF, PEER_RESULT_CARD_REF, type PeerCardState } from '@pickle/protocol';
import type { PeerNotifyJob } from '@pickle/queues';
import { CANCELLED_APPOINTMENT_TEXT, NOT_AGREED_TEXT, peerCardStateOf, peerResultStateOf, type PeerCardView } from './cardState.js';
import type { PeerPush, PushSender } from '@pickle/core/notify/push.js';

/** 질문·확인 알림의 상대마다 하루 한도(명세 05 §7). */
export const ASK_ALERTS_PER_DAY = 5;

export interface PeerNotifyDeps {
  db: Db;
  redis: Redis;
  now: () => Date;
  push?: PushSender;
}

type Errand = typeof peerErrands.$inferSelect;

/** 한국 시간의 날짜(`peer_usage.day`). */
export const kstDay = (now: Date): string => new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

async function viewOf(tx: DbExecutor, e: Errand, userId: string, now: Date, title: string | undefined): Promise<PeerCardView> {
  const side = userId === e.requesterId ? 'requester' : 'responder';
  const otherId = side === 'requester' ? e.responderId : e.requesterId;
  const messages = await tx.select({ senderId: peerMessages.senderId, text: peerMessages.text }).from(peerMessages).where(eq(peerMessages.errandId, e.id)).orderBy(asc(peerMessages.n));
  const [question] = await tx
    .select({ id: peerQuestions.id })
    .from(peerQuestions)
    .where(and(eq(peerQuestions.errandId, e.id), eq(peerQuestions.userId, userId), eq(peerQuestions.status, 'open')));
  const [p] = await tx.select().from(peerProposals).where(eq(peerProposals.errandId, e.id)).orderBy(desc(peerProposals.version)).limit(1);
  return {
    errandId: e.id,
    side,
    // 연락처를 지운 뒤에도 카드의 이름은 그대로다.
    name: title ?? (await peerNameOf(tx, userId, otherId)),
    firstLine: side === 'requester' ? e.quote : (messages[0]?.text ?? ''),
    peerText: messages.filter((m) => m.senderId === otherId).at(-1)?.text ?? null,
    state: e.state,
    closedReason: e.closedReason,
    deferred: e.turnUserId === e.responderId && !!e.retryAt && e.retryAt.getTime() - now.getTime() > 60 * 60 * 1000,
    reminded: !!e.remindedAt,
    question: !!question,
    proposal: p
      ? {
          id: p.id,
          version: p.version,
          kind: p.kind,
          status: proposalStatusFor(p, userId, side),
          rows: p.kind === 'action' && side === 'requester' ? [] : proposalRows(p),
          myAnswer: side === 'requester' ? p.requesterAnswer : p.responderAnswer,
        }
      : null,
  };
}

async function cardState<T>(tx: DbExecutor, errandId: string, userId: string, bundleRef: string): Promise<{ id: string; state: T } | undefined> {
  const [c] = await tx
    .select({ id: cards.id, state: cards.state })
    .from(cards)
    .where(and(eq(cards.peerErrandId, errandId), eq(cards.userId, userId), sql`split_part(${cards.bundleRef}, '@', 1) = ${bundleRef.split('@')[0]!}`));
  return c as { id: string; state: T } | undefined;
}

/** 용건 카드 뒤에 용건을 연 그 차례의 피클 말풍선만 있으면 아직 밀려나지 않은 것이다. 통화를 닫으며 남긴 줄(`call:…:end`)은 세지 않는다. */
async function isNotPushedAway(tx: DbExecutor, userId: string, cardId: string): Promise<boolean> {
  const [card] = await tx.select({ seq: messages.seq }).from(cards).innerJoin(messages, and(eq(messages.id, cards.messageId), notRewound)).where(eq(cards.id, cardId));
  if (card?.seq == null) return false;
  const after = await tx.select({ role: messages.role, clientId: messages.clientId }).from(messages).where(and(notRewound, eq(messages.userId, userId), gt(messages.seq, card.seq), or(isNull(messages.clientId), notLike(messages.clientId, 'call:%:end'))));
  if (after.length === 0) return true;
  // 그 차례는 카드 앞의 마지막 말에서 시작했다. 승인 답(`perm:`)과 통화의 말(`call:`)은 채팅 차례를 열지 않는다.
  const [said] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(notRewound, eq(messages.userId, userId), eq(messages.role, 'user'), lt(messages.seq, card.seq), or(isNull(messages.clientId), and(notLike(messages.clientId, 'perm:%'), notLike(messages.clientId, 'call:%')))))
    .orderBy(desc(messages.seq))
    .limit(1);
  if (!said) return false;
  const ofThatTurn = new RegExp(`^(?:(?:turn|lead|limit|confirm|autonomy|stop-all):${said.id}(?::|$)|fact:)`);
  return after.every((m) => m.role === 'pickle' && ofThatTurn.test(m.clientId ?? ''));
}

/** 알림 하나를 보낼지 정한다: 「피클 대화」 설정, 연락처의 알림 끄기, 질문·확인의 상대별 하루 한도. */
export async function sendPeerPush(deps: PeerNotifyDeps, e: { requesterId: string; responderId: string }, push: PeerPush): Promise<void> {
  if (!deps.push?.sendPeer) return;
  const { db } = deps;
  const otherId = push.userId === e.requesterId ? e.responderId : e.requesterId;
  const [u] = await db.select({ on: users.notifyPeer }).from(users).where(eq(users.id, push.userId));
  if (!u?.on) return;
  const [contact] = await db.select({ muted: contacts.muted }).from(contacts).where(and(eq(contacts.userId, push.userId), eq(contacts.peerUserId, otherId)));
  if (contact?.muted) return;
  if (push.kind === 'ask') {
    const [counted] = await db
      .insert(peerUsage)
      .values({ userId: push.userId, peerUserId: otherId, day: kstDay(deps.now()), alerts: 1 })
      .onConflictDoUpdate({ target: [peerUsage.userId, peerUsage.peerUserId, peerUsage.day], set: { alerts: sql`${peerUsage.alerts} + 1` }, setWhere: sql`${peerUsage.alerts} < ${ASK_ALERTS_PER_DAY}` })
      .returning({ alerts: peerUsage.alerts });
    if (!counted) return;
  }
  await deps.push.sendPeer(push);
}

/** 용건이 닫히고도 한참 뒤까지 남는 값. */
const START_MARK_SECONDS = 30 * 24 * 60 * 60;

/** 상대 피클이 말을 걸어 왔다: 응답자에게 한 번. 대화 카드는 답할 것이 생길 때 뜨므로 누르면 채팅이 열린다. */
export async function sendPeerStartPush(deps: PeerNotifyDeps, e: { id: string; requesterId: string; responderId: string }): Promise<void> {
  const name = await peerNameOf(deps.db, e.responderId, e.requesterId);
  // 약속을 거절하거나 연결이 다시 이어지면 같은 계기가 또 온다. 용건마다 한 번만 알린다.
  if (!(await deps.redis.set(`peer-start:${e.id}`, '1', 'EX', START_MARK_SECONDS, 'NX'))) return;
  await sendPeerPush(deps, e, { userId: e.responderId, errandId: e.id, cardId: '', kind: 'start', title: `${name}님 피클과 대화를 시작했어요`, body: '' });
}

/** 카드를 지금 값으로 맞추고, 카드가 새로 알릴 것이 생긴 사람에게 푸시한다. */
export async function syncPeerCards(deps: PeerNotifyDeps, job: PeerNotifyJob): Promise<void> {
  const envs: Array<{ userId: string; env: Envelope }> = [];
  const pushes: PeerPush[] = [];
  const errand = await deps.db.transaction(async (tx) => {
    const [e] = await tx.select().from(peerErrands).where(eq(peerErrands.id, job.errandId)).for('update');
    if (!e) return undefined;
    // 연결이 끊긴 것은 목록에 없는 사람의 열린 카드도 닫는다(차단한 사람 자신의 것). 그 밖에는 목록의 사람에게만 낸다.
    const targets = job.kind === 'held' ? [e.requesterId, e.responderId] : job.userIds;
    for (const userId of [...new Set(targets)].sort()) {
      const before = await cardState<PeerCardState>(tx, e.id, userId, PEER_CARD_REF);
      const view = await viewOf(tx, e, userId, deps.now(), before?.state.title);
      const state = peerCardStateOf(view);
      // 응답자의 카드는 답할 것이 생길 때 뜬다.
      if (!before && userId !== e.requesterId && state.status !== 'open') continue;
      let cardId = before?.id;
      if (!before || !isDeepStrictEqual(before.state, state)) {
        const put = await putPeerCardTx(tx, userId, state);
        cardId = put.cardId;
        envs.push(...put.envs.map((env) => ({ userId, env })));
      }
      const push = (kind: PeerPush['kind'], title: string, body: string, ttlMs?: number) => pushes.push({ userId, errandId: e.id, cardId: cardId!, kind, title, body, ...(ttlMs === undefined ? {} : { ttlMs }) });
      const asked = state.status === 'open' && (before?.state.status !== 'open' || before.state.proposalId !== state.proposalId);
      if (asked) push('ask', `${view.name}님 일로 확인이 필요해요`, '', e.waitUntil ? e.waitUntil.getTime() - deps.now().getTime() : undefined);

      const changedTo = (text: string) => state.statusText === text && before?.state.statusText !== text;
      if (changedTo(CANCELLED_APPOINTMENT_TEXT)) {
        const [p] = await tx.select({ by: peerProposals.cancelledBy }).from(peerProposals).where(eq(peerProposals.errandId, e.id)).orderBy(desc(peerProposals.version)).limit(1);
        if (p?.by !== userId) push('result', `${view.name}님과의 약속이 취소됐어요`, '');
      } else if (userId !== e.requesterId && changedTo(NOT_AGREED_TEXT)) {
        push('result', view.name, NOT_AGREED_TEXT);
      }

      if (userId === e.requesterId && e.state === 'closed') {
        const had = await cardState<{ outcome: string; title: string }>(tx, e.id, userId, PEER_RESULT_CARD_REF);
        const result = peerResultStateOf(view);
        const ended = before?.state.status !== 'closed';
        // 용건 카드가 아직 밀려나지 않았으면 그 카드가 곧 결과다. 같은 카드를 바로 아래에 또 띄우지 않는다.
        if (!had && (!ended || (await isNotPushedAway(tx, userId, cardId!)))) {
          if (ended && e.closedReason !== 'cancelled') push('result', view.name, result.outcome);
        } else if (!had || !isDeepStrictEqual(had.state, result)) {
          const put = await putPeerResultCardTx(tx, userId, result);
          envs.push(...put.envs.map((env) => ({ userId, env })));
          cardId = put.cardId;
          // 내가 그만둔 것은 알리지 않는다.
          if (!had && e.closedReason !== 'cancelled') push('result', view.name, result.outcome);
        }
      }
    }
    return e;
  });
  for (const { userId, env } of envs) await publishEnvelope(deps.redis, userId, env);
  for (const p of pushes) await sendPeerPush(deps, errand!, p);
  // 첫 말이 상대에게 닿았다. 연결을 기다리던 용건은 이어질 때가 그때다.
  if (errand && (job.kind === 'started' || (job.kind === 'resumed' && errand.state === 'active' && errand.n === 1))) await sendPeerStartPush(deps, errand);
}

