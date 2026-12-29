// 걸어 온 전화의 받기·주인 찾기·지우기(명세 14 §9). 상대의 말은 남의 말로만 다룬다.
import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { calls, events, messages, phoneCalls, phoneInbound, phoneInboundLines, phoneUsage, type DbExecutor } from '@pickle/db';
import { INBOUND_LIMITS, phoneBillingPeriod, realPhoneDayStart, voiceFull, type PhonePlanSettings, type VoiceSlots } from '@pickle/protocol';
import { closeCall, lockCallSlots, openCalls, type CallDeps } from './calls.js';

/** 걸어 온 전화의 말풍선. 모델 이력에는 `record` 만 실린다. */
export const inboundClientId = (inboundId: string): string => `phone-inbound:${inboundId}`;
export const INBOUND_RECORD = '[기록] 걸려 온 전화';
export const INBOUND_ERASED_TEXT = '지운 전화 기록이에요.';

export interface InboundOwner {
  userId: string;
  phoneCallId: string;
}

/**
 * 그 번호에 마지막으로 전화한 사용자. 사용 장부에서 마지막 발신을 찾아 그 전화 행이 남아 있을 때만 안다:
 * 행을 지웠거나 계정이 없거나 오래됐으면 모름이고, 앞 사용자로 넘기지 않는다.
 */
export async function inboundOwner(db: DbExecutor, numberHash: string, now: Date): Promise<InboundOwner | null> {
  const [last] = await db
    .select({ phoneCallId: phoneUsage.phoneCallId, dialedAt: phoneUsage.dialedAt })
    .from(phoneUsage)
    .where(and(eq(phoneUsage.direction, 'outbound'), eq(phoneUsage.numberHash, numberHash), isNotNull(phoneUsage.dialedAt)))
    .orderBy(desc(phoneUsage.dialedAt))
    .limit(1);
  if (!last?.phoneCallId || now.getTime() - last.dialedAt!.getTime() > INBOUND_LIMITS.ownerMs) return null;
  const [phone] = await db
    .select({ userId: phoneCalls.userId })
    .from(phoneCalls)
    .where(and(eq(phoneCalls.id, last.phoneCallId), eq(phoneCalls.practice, false), isNull(phoneCalls.deletedAt)));
  return phone ? { userId: phone.userId, phoneCallId: last.phoneCallId } : null;
}

/**
 * 이번 통화에 내줄 분. 한도에 닿았으면 0.
 * 통수에는 받았거나 아직 끝나지 않은 통화만 세고, 건 적 있는 번호와 없는 번호를 따로 센다.
 * 건 적 없는 번호는 받지 않고 끝난 통화에도 따로 한도가 있다.
 */
async function inboundMinutes(db: DbExecutor, numberHash: string | null, now: Date): Promise<number> {
  const today = and(eq(phoneUsage.direction, 'inbound'), gte(phoneUsage.createdAt, realPhoneDayStart(now)))!;
  const counted = async (...more: SQL[]) => (await db.select({ n: count() }).from(phoneUsage).where(and(today, ...more)))[0]!.n;
  const outbound = and(eq(phoneUsage.direction, 'outbound'), isNotNull(phoneUsage.dialedAt), isNotNull(phoneUsage.numberHash))!;
  const dialed = db.select({ h: phoneUsage.numberHash }).from(phoneUsage).where(outbound);
  const neverDialed = or(isNull(phoneUsage.numberHash), notInArray(phoneUsage.numberHash, dialed))!;
  const known = !!numberHash && (await db.select({ n: count() }).from(phoneUsage).where(and(outbound, eq(phoneUsage.numberHash, numberHash))))[0]!.n > 0;

  const taken = or(isNotNull(phoneUsage.answeredAt), isNull(phoneUsage.settledAt))!;
  const sameNumber = numberHash ? eq(phoneUsage.numberHash, numberHash) : isNull(phoneUsage.numberHash);
  const sameKind = known ? inArray(phoneUsage.numberHash, dialed) : neverDialed;
  if ((await counted(taken, sameNumber)) >= INBOUND_LIMITS.sameNumberPerDay || (await counted(taken, sameKind)) >= INBOUND_LIMITS.perDay) return 0;
  if (known) return INBOUND_LIMITS.maxMinutes;
  if ((await counted(isNull(phoneUsage.answeredAt), isNotNull(phoneUsage.settledAt), neverDialed)) >= INBOUND_LIMITS.unknownUnansweredPerDay) return 0;
  // 끝난 통화는 쓴 분, 아직인 통화는 잡아 둔 분.
  const [used] = await db
    .select({ n: sql<string>`coalesce(sum(coalesce(${phoneUsage.billedMinutes}, ${phoneUsage.reservedMinutes})), 0)` })
    .from(phoneUsage)
    .where(and(today, neverDialed));
  return Math.max(0, Math.min(INBOUND_LIMITS.maxMinutes, INBOUND_LIMITS.unknownMinutesPerDay - Number(used!.n)));
}

export interface InboundArrival {
  sipCallId: string;
  room: string;
  /** `normalizePhoneNumber` 의 결과. 숨긴 번호는 null. */
  number: string | null;
  numberHash: string | null;
  now: Date;
}

export type InboundDecision =
  | { kind: 'accepted'; callId: string }
  /** 이미 처리한 통화. `callId` 가 있으면 아직 voice 가 들어가지 않았다. */
  | { kind: 'duplicate'; callId: string | null; sameRoom: boolean }
  | { kind: 'rejected' };

/**
 * 울리는 전화의 자리와 한도를 잡는다. 같은 `sipCallId` 는 한 번만 처리한다.
 * `phone_inbound.id`·`calls.id`·`phone_usage.call_id` 는 같은 값이다. `calls.user_id` 는 비워 둔다(주인은 `phone_inbound` 에만).
 */
export async function acceptInbound(db: DbExecutor, o: InboundArrival, config: { plan: PhonePlanSettings; voice?: VoiceSlots | null }): Promise<InboundDecision> {
  return db.transaction(async (tx) => {
    await lockCallSlots(tx);
    const [seen] = await tx
      .select({ id: phoneInbound.id, room: phoneInbound.room, status: calls.status, usage: phoneUsage.callId })
      .from(phoneInbound)
      .leftJoin(calls, eq(calls.id, phoneInbound.id))
      .leftJoin(phoneUsage, eq(phoneUsage.callId, phoneInbound.id))
      .where(eq(phoneInbound.sipCallId, o.sipCallId));
    // 받지 않기로 한 통화는 다시 와도 받지 않는다(방을 못 지웠으면 이때 지운다).
    if (seen && !seen.usage) return { kind: 'rejected' };
    if (seen) return { kind: 'duplicate', callId: seen.status === 'starting' ? seen.id : null, sameRoom: seen.room === o.room };

    const id = randomUUID();
    const open = await openCalls(tx);
    const full = open.filter((c) => c.line).length >= config.plan.lines || voiceFull(config.voice, open.length);
    const minutes = full ? 0 : await inboundMinutes(tx, o.numberHash, o.now);
    if (minutes === 0) {
      // 누구의 것도 아닌 행만 남겨 같은 통화를 다시 보지 않는다.
      await tx.insert(phoneInbound).values({ id, sipCallId: o.sipCallId, room: o.room, startedAt: o.now, endedAt: o.now });
      return { kind: 'rejected' };
    }
    const owner = o.numberHash ? await inboundOwner(tx, o.numberHash, o.now) : null;
    await tx.insert(calls).values({ id, userId: null, kind: 'inbound', createdAt: o.now });
    await tx.insert(phoneUsage).values({
      callId: id, direction: 'inbound', numberHash: o.numberHash, periodStart: phoneBillingPeriod(o.now, config.plan.billingAnchor).start, reservedMinutes: minutes, createdAt: o.now,
    });
    await tx.insert(phoneInbound).values({ id, userId: owner?.userId ?? null, phoneCallId: owner?.phoneCallId ?? null, sipCallId: o.sipCallId, room: o.room, number: o.number, startedAt: o.now });
    return { kind: 'accepted', callId: id };
  });
}

/**
 * 주인이 지운 걸어 온 전화: 번호·글·말풍선을 비우고 누구의 것도 아니게 한다. 행은 남는다(같은 통화를 다시 받지 않는다).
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
