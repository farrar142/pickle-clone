// 전에 받은 걸어 온 전화의 지우기(명세 14 §9). 새로 받지 않는다.
import { and, eq, sql } from 'drizzle-orm';
import { events, messages, phoneInbound, phoneInboundLines, phoneUsage, type DbExecutor } from '@pickle/db';
import { closeCall, type CallDeps } from './calls.js';

/** 걸어 온 전화의 말풍선. */
export const inboundClientId = (inboundId: string): string => `phone-inbound:${inboundId}`;
export const INBOUND_RECORD = '[기록] 걸려 온 전화';
export const INBOUND_ERASED_TEXT = '지운 전화 기록이에요.';

/**
 * 주인이 지운 걸어 온 전화: 번호·글·말풍선을 비우고 누구의 것도 아니게 한다. 행은 남는다.
 * 트랜잭션에서 부른다. 지운 것의 id 를 돌려준다. 통화 중인 것은 커밋한 뒤 `hangupInbound` 로 끊는다.
 */
export async function eraseInbound(tx: DbExecutor, userId: string, which: { inboundId: string } | { phoneCallId: string }): Promise<string[]> {
  const rows = await tx
    .select({ id: phoneInbound.id })
    .from(phoneInbound)
    .where(and(eq(phoneInbound.userId, userId), 'inboundId' in which ? eq(phoneInbound.id, which.inboundId) : eq(phoneInbound.phoneCallId, which.phoneCallId)))
    .for('update');
  for (const { id } of rows) {
    await tx.delete(phoneInboundLines).where(eq(phoneInboundLines.inboundId, id));
    await tx.update(phoneInbound).set({ userId: null, phoneCallId: null, number: null, endedAt: sql`coalesce(${phoneInbound.endedAt}, now())` }).where(eq(phoneInbound.id, id));
    const body = { text: INBOUND_ERASED_TEXT, fromCall: id, record: `${INBOUND_RECORD} · 지움` };
    const [message] = await tx
      .update(messages)
      .set({ body })
      .where(and(eq(messages.userId, userId), eq(messages.clientId, inboundClientId(id))))
      .returning({ seq: messages.seq });
    // 다시 받는 이벤트에도 글이 남아 있다.
    if (message?.seq != null) {
      await tx
        .update(events)
        .set({ payload: sql`jsonb_set(${events.payload}, '{message,body}', ${JSON.stringify(body)}::jsonb)` })
        .where(and(eq(events.userId, userId), eq(events.seq, message.seq)));
    }
  }
  return rows.map((r) => r.id);
}

/** 지운 것 가운데 통화 중인 것은 닫고 방을 지워 끊는다. */
export async function hangupInbound(deps: CallDeps, inboundIds: string[], now: number): Promise<void> {
  for (const id of inboundIds) {
    if (!(await closeCall(deps, id, 'user', now))) continue;
    const [row] = await deps.db.select({ room: phoneInbound.room }).from(phoneInbound).where(eq(phoneInbound.id, id));
    // 방을 못 지워도 통화는 닫혔고 voice 가 heartbeat 에서 알아차린다.
    if (row?.room) await deps.rooms?.deleteRoom(row.room).catch((e: unknown) => console.warn(JSON.stringify({ event: 'room_delete_failed', callId: id, error: e instanceof Error ? e.name : 'unknown' })));
  }
}

/** 상대가 이 사용자에게 다시 걸지 말라고 한 번호인가. 카드의 경고에만 쓰고 차단하지 않는다. */
export async function inboundRefused(db: DbExecutor, userId: string, numberHash: string): Promise<boolean> {
  const rows = await db
    .select({ id: phoneInbound.id })
    .from(phoneInbound)
    .innerJoin(phoneUsage, eq(phoneUsage.callId, phoneInbound.id))
    .where(and(eq(phoneInbound.userId, userId), eq(phoneInbound.refused, true), eq(phoneUsage.numberHash, numberHash)))
    .limit(1);
  return rows.length > 0;
}
