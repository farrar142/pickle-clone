// 피클끼리 대화 카드의 이력 한 줄(명세 05 §7). 카드에는 상대의 말이 들어 있어, 용건 행에서 상태만 읽는다.
import { and, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { peerErrands, peerProposals, type Db } from '@pickle/db';
import type { ClosedReason } from '@pickle/protocol';
import { peerNames } from '../base/appointments.js';

const CLOSED: Record<ClosedReason, string> = {
  done: '끝남',
  agreed: '확정',
  declined: '상대가 마침',
  cancelled: '그만둠',
  expired: '답이 없어 끝남',
  limit: '여기까지 이야기함',
  failed: '하지 못함',
};

/** 용건 id → 「[기록] …」 한 줄. */
export async function peerRecords(db: Db, userId: string, errandIds: string[]): Promise<Map<string, string>> {
  if (errandIds.length === 0) return new Map();
  const errands = await db
    .select()
    .from(peerErrands)
    .where(and(inArray(peerErrands.id, errandIds), or(eq(peerErrands.requesterId, userId), eq(peerErrands.responderId, userId))));
  const cancelled = await db
    .select({ errandId: peerProposals.errandId, by: peerProposals.cancelledAt, requesterHiddenAt: peerProposals.requesterHiddenAt, responderHiddenAt: peerProposals.responderHiddenAt })
    .from(peerProposals)
    .where(and(inArray(peerProposals.errandId, errandIds), eq(peerProposals.kind, 'appointment'), or(isNotNull(peerProposals.cancelledAt), isNotNull(peerProposals.requesterHiddenAt), isNotNull(peerProposals.responderHiddenAt))));
  const name = await peerNames(db, userId);
  return new Map(
    errands.map((e) => {
      const mine = e.requesterId === userId;
      const gone = cancelled.some((p) => p.errandId === e.id && (p.by || (mine ? p.requesterHiddenAt : p.responderHiddenAt)));
      const state = gone ? '확정했다가 취소' : e.closedReason ? CLOSED[e.closedReason as ClosedReason] : '답을 기다리는 중';
      return [e.id, `[기록] 「${name(mine ? e.responderId : e.requesterId)}」${mine ? '에게 물은 일' : ' 쪽에서 물어 온 일'}: ${state}`];
    }),
  );
}
