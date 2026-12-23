// 주 대화와 넘긴 작업이 아는 약속(명세 05 §6). 상대와의 용건에서 받는 값은 확정한 시각·장소뿐이다.
import { and, asc, eq, gte, inArray, or } from 'drizzle-orm';
import { idSuffix, type PromptAppointment } from '@pickle/agent';
import { contacts, peerErrands, peerProposals, type Db } from '@pickle/db';

const LIMIT = 5;
const PAST_MS = 24 * 60 * 60_000;

/** 상대마다 내가 부르는 이름. 같은 별명이 둘이면 연락처 ID 끝 4자를 붙인다. 지운 상대는 「연락처」+4자. */
export async function peerNames(db: Db, userId: string): Promise<(peerUserId: string) => string> {
  const rows = await db.select({ id: contacts.id, peer: contacts.peerUserId, alias: contacts.alias }).from(contacts).where(eq(contacts.userId, userId));
  const byPeer = new Map(rows.map((r) => [r.peer, rows.some((o) => o.id !== r.id && o.alias === r.alias) ? `${r.alias} ${idSuffix(r.id)}` : r.alias]));
  return (peer) => byPeer.get(peer) ?? `연락처 ${idSuffix(peer)}`;
}

export interface Appointment extends PromptAppointment {
  id: string;
}

/**
 * 프롬프트에 넣는 약속: 가까운 순 5개와, 취소했거나 삭제·차단으로 뺀 약속(시작할 때까지 「취소됨」).
 * `ids` 를 주면 그 가운데서만 고른다(넘긴 작업이 다시 읽는다).
 */
export async function confirmedAppointments(db: Db, userId: string, now: Date, ids?: string[]): Promise<Appointment[]> {
  if (ids && ids.length === 0) return [];
  const rows = await db
    .select({ p: peerProposals, requesterId: peerErrands.requesterId, responderId: peerErrands.responderId })
    .from(peerProposals)
    .innerJoin(peerErrands, eq(peerErrands.id, peerProposals.errandId))
    .where(
      and(
        eq(peerProposals.kind, 'appointment'),
        inArray(peerProposals.status, ['agreed', 'cancelled']),
        or(eq(peerErrands.requesterId, userId), eq(peerErrands.responderId, userId)),
        gte(peerProposals.startsAt, new Date(now.getTime() - PAST_MS)),
        ...(ids ? [inArray(peerProposals.id, ids)] : []),
      ),
    )
    .orderBy(asc(peerProposals.startsAt), asc(peerProposals.id));
  const picked = rows.map((r) => {
    const mine = r.requesterId === userId;
    const cancelled = r.p.status === 'cancelled' || (mine ? r.p.requesterHiddenAt : r.p.responderHiddenAt) !== null;
    return { p: r.p, peer: mine ? r.responderId : r.requesterId, cancelled };
  });
  const list = [...picked.filter((r) => !r.cancelled).slice(0, LIMIT), ...picked.filter((r) => r.cancelled && r.p.startsAt! > now).slice(0, LIMIT)];
  if (list.length === 0) return [];
  const name = await peerNames(db, userId);
  return list.map((r) => ({ id: r.p.id, startsAt: r.p.startsAt!, alias: name(r.peer), place: r.cancelled ? null : r.p.place, cancelled: r.cancelled }));
}
