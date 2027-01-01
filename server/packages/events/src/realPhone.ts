// 실제 전화의 걸기 직전 검사, 사용 장부, 차단 목록(명세 14 §7·§10). api 와 worker, 음성 에이전트가 함께 쓴다.
// 검사와 분 잡기는 07 의 통화 자리 잠금(`lockCallSlots`) 안에서 한다.
import { createHmac } from 'node:crypto';
import { and, count, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { calls, phoneBlocks, phoneCalls, phoneInbound, phoneUsage, type DbExecutor } from '@pickle/db';
import {
  billedMinutes,
  checkPhoneNumber,
  isPhoneDevClock,
  isPhoneNight,
  phoneBillingPeriod,
  phoneDayStart,
  realPhoneDayStart,
  REAL_PHONE_LIMITS,
  reserveMinutes,
  shortCallText,
  type PhoneNumberSource,
  type PhonePlanSettings,
  type PhoneSipSettings,
  type RealPhoneRefusal,
  passedDates,
  type PhoneTerms,
} from '@pickle/protocol';
import { publishEnvelope, publishEvent } from './bus.js';
import { closeCall, lockCallSlots, type CallDeps } from './calls.js';
import { postMessageTx } from './messages.js';
import { closeSamePhoneCards, insertRealPhoneCallCard } from './phone.js';
import { phoneCountedSince } from './usage.js';

export interface RealPhoneConfig {
  sip: Pick<PhoneSipSettings, 'number' | 'numberHashKey'>;
  plan: PhonePlanSettings;
}

/** 분을 잡고 이만큼 지난 행부터 voice 작업이 살아 있는지 본다. */
export const USAGE_GRACE_MS = 90_000;
const BLOCK_EVIDENCE_MS = 90 * 24 * 60 * 60_000;

/** `phone_calls.number_hash`·`phone_blocks.number_hash`. [number] 는 `normalizePhoneNumber` 의 결과. */
export const phoneNumberHash = (number: string, key: string): string => createHmac('sha256', key).update(number).digest('hex');

export async function blockPhoneNumber(db: DbExecutor, numberHash: string, evidence: string | null, now: Date): Promise<void> {
  await db.insert(phoneBlocks).values({ numberHash, evidence, createdAt: now }).onConflictDoNothing();
}

export async function unblockPhoneNumber(db: DbExecutor, numberHash: string): Promise<boolean> {
  return (await db.delete(phoneBlocks).where(eq(phoneBlocks.numberHash, numberHash)).returning({ h: phoneBlocks.numberHash })).length > 0;
}

export async function isPhoneBlocked(db: DbExecutor, numberHash: string): Promise<boolean> {
  return (await db.select({ h: phoneBlocks.numberHash }).from(phoneBlocks).where(eq(phoneBlocks.numberHash, numberHash))).length > 0;
}

/** 거절로 판정한 말은 90일 뒤 비운다. 차단은 남는다. */
export async function forgetBlockEvidence(db: DbExecutor, now: Date): Promise<void> {
  await db
    .update(phoneBlocks)
    .set({ evidence: null })
    .where(and(isNotNull(phoneBlocks.evidence), lt(phoneBlocks.createdAt, new Date(now.getTime() - BLOCK_EVIDENCE_MS))));
}

/** [at] 이 든 기간의 발신 분. `left` 는 잡아 둔 분까지 뺀 것, `settledLeft` 는 정산이 끝난 분만 뺀 것. */
export async function phoneMinutes(db: DbExecutor, plan: PhonePlanSettings, at: Date): Promise<{ left: number; settledLeft: number; start: Date; end: Date }> {
  const { start, end } = phoneBillingPeriod(at, plan.billingAnchor);
  const [row] = await db
    .select({
      settled: sql<string>`coalesce(sum(${phoneUsage.billedMinutes}) filter (where ${phoneUsage.settledAt} is not null), 0)`,
      held: sql<string>`coalesce(sum(${phoneUsage.reservedMinutes}) filter (where ${phoneUsage.settledAt} is null), 0)`,
    })
    .from(phoneUsage)
    .where(and(eq(phoneUsage.direction, 'outbound'), gte(phoneUsage.periodStart, start), lt(phoneUsage.periodStart, end)));
  const settledLeft = plan.monthlyMinutes - Number(row!.settled);
  return { left: settledLeft - Number(row!.held), settledLeft, start, end };
}

/** 남은 분이 짧으면 카드에 보일 말(명세 14 §10). */
export async function shortMinutesWarning(db: DbExecutor, plan: PhonePlanSettings, now: Date): Promise<string | null> {
  const minutes = reserveMinutes((await phoneMinutes(db, plan, now)).left);
  return minutes === null ? null : shortCallText(minutes);
}

export type RealPhoneCheck = { ok: true; number: string; numberHash: string; minutes: number; periodStart: Date } | ({ ok: false } & RealPhoneRefusal);

/**
 * 지금 이 번호에 걸 수 있는가. 번호 규칙 → 차단 → 하루 통수 → 번호별 통수 → 월 분 → 밤 순으로 본다.
 * 밤이 마지막이라 카드를 만드는 쪽은 `night` 를 「아침 8시에 걸기」로 읽으면 된다.
 * 걸 때의 검사는 [startRealDial] 이 자리 잠금 안에서 다시 한다.
 */
export async function checkRealPhone(
  db: DbExecutor,
  o: { userId: string; number: string; source: PhoneNumberSource; now: Date; terms: PhoneTerms; existing: { date?: string } | null; nightOk?: boolean },
  config: RealPhoneConfig,
): Promise<RealPhoneCheck> {
  const rule = checkPhoneNumber(o.number, o.source, config.sip.number);
  if (!rule.ok) return { ok: false, reason: 'number', block: rule.reason, number: rule.number };
  if (passedDates(o.terms, o.existing, o.now) === 'all') return { ok: false, reason: 'past_date' };
  const numberHash = phoneNumberHash(rule.number, config.sip.numberHashKey);
  if (await isPhoneBlocked(db, numberHash)) return { ok: false, reason: 'opted_out' };

  // INVITE 를 보낸 행을 센다(지운 것도). 거는 중인데 아직 보내지 않은 행도 자리를 차지한다.
  const since = (from: Date) => or(gte(phoneCalls.dialedAt, from), and(eq(phoneCalls.status, 'dialing'), isNull(phoneCalls.dialedAt)));
  const dialed = async (who: ReturnType<typeof eq>, from: Date) => (await db.select({ n: count() }).from(phoneCalls).where(and(who, eq(phoneCalls.practice, false), since(from))))[0]!.n;
  // 티켓은 내 통수만 되돌린다. 같은 번호의 하루 상한은 그대로다.
  if ((await dialed(eq(phoneCalls.userId, o.userId), await phoneCountedSince(db, o.userId, phoneDayStart(o.now)))) >= config.plan.perDay) return { ok: false, reason: 'user_day' };
  if ((await dialed(eq(phoneCalls.numberHash, numberHash), realPhoneDayStart(o.now))) >= (isPhoneDevClock() ? config.plan.perDay : REAL_PHONE_LIMITS.sameNumberPerDay)) return { ok: false, reason: 'number_day' };

  const { left, settledLeft, start, end } = await phoneMinutes(db, config.plan, o.now);
  if (reserveMinutes(settledLeft) === null) return { ok: false, reason: 'month', until: end };
  const minutes = reserveMinutes(left);
  if (minutes === null) return { ok: false, reason: 'busy' };
  if (!o.nightOk && isPhoneNight(o.now)) return { ok: false, reason: 'night' };
  return { ok: true, number: rule.number, numberHash, minutes, periodStart: start };
}

/**
 * 「줄서기 → 거는중」. `lockCallSlots` 를 잡고 줄 선 행을 잠근 트랜잭션에서 부른다.
 * 통과하면 통화를 만들고 분을 잡는다. INVITE 는 아직이다([markPhoneDialed]).
 */
export async function startRealDial(
  tx: DbExecutor,
  phone: { id: string; userId: string; number: string | null; numberSource: PhoneNumberSource | null; terms: PhoneTerms; existing: { date?: string } | null; nightOk?: boolean },
  config: RealPhoneConfig,
  now: Date,
): Promise<{ ok: true; callId: string; minutes: number } | ({ ok: false } & RealPhoneRefusal)> {
  const check = await checkRealPhone(tx, { userId: phone.userId, number: phone.number ?? '', source: phone.numberSource ?? 'web', now, terms: phone.terms, existing: phone.existing, nightOk: phone.nightOk }, config);
  if (!check.ok) return check;
  const [call] = await tx.insert(calls).values({ userId: phone.userId, kind: 'phone', createdAt: now }).returning({ id: calls.id });
  await tx.update(phoneCalls).set({ status: 'dialing', calledAt: now, callId: call!.id, number: check.number, numberHash: check.numberHash }).where(eq(phoneCalls.id, phone.id));
  await tx.insert(phoneUsage).values({ callId: call!.id, phoneCallId: phone.id, direction: 'outbound', numberHash: check.numberHash, periodStart: check.periodStart, reservedMinutes: check.minutes, createdAt: now });
  return { ok: true, callId: call!.id, minutes: check.minutes };
}

/**
 * INVITE 직전. `dialed_at` 이 빈 `dialing` 행에만 쓰고, true 를 받은 쪽만 INVITE 를 보낸다.
 * 전화가 속한 과금 기간은 이 시각으로 정한다.
 */
export async function markPhoneDialed(db: DbExecutor, o: { callId: string; now: Date }, plan: PhonePlanSettings): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [phone] = await tx
      .select({ id: phoneCalls.id })
      .from(phoneCalls)
      .where(and(eq(phoneCalls.callId, o.callId), eq(phoneCalls.status, 'dialing'), isNull(phoneCalls.dialedAt)))
      .for('update');
    if (!phone) return false;
    // 장부가 먼저 닫혔으면 보내지 않는다.
    const rows = await tx
      .update(phoneUsage)
      .set({ dialedAt: o.now, periodStart: phoneBillingPeriod(o.now, plan.billingAnchor).start })
      .where(and(eq(phoneUsage.callId, o.callId), isNull(phoneUsage.settledAt)))
      .returning({ id: phoneUsage.id });
    if (rows.length === 0) return false;
    await tx.update(phoneCalls).set({ dialedAt: o.now }).where(eq(phoneCalls.id, phone.id));
    return true;
  });
}

/** 끝난 통화의 분을 한 번만 정산한다. 응답이 없으면 0. 이번에 적었으면 true. */
export async function settlePhoneUsage(db: DbExecutor, o: { callId: string; answeredSeconds: number; now: Date }): Promise<boolean> {
  const rows = await db
    .update(phoneUsage)
    .set({ billedMinutes: billedMinutes(o.answeredSeconds), settledAt: o.now })
    .where(and(eq(phoneUsage.callId, o.callId), isNull(phoneUsage.settledAt)))
    .returning({ id: phoneUsage.id });
  return rows.length > 0;
}

/**
 * 정산되지 않은 행 가운데 voice 작업이 없는 것을 닫는다: 방(SIP 참가자 포함)을 지우고 통화를 닫은 뒤,
 * INVITE(수신은 응답)를 적었으면 잡은 분 전부, 아니면 0 으로 적는다. [alive] 가 true 인 통화는 건드리지 않는다.
 */
export async function settleDeadPhoneUsage({ db, redis, rooms }: CallDeps, alive: (callId: string) => Promise<boolean>, now: Date): Promise<void> {
  const open = await db
    // 걸어 온 전화의 방 이름은 통화 id 가 아니다.
    .select({ id: phoneUsage.id, callId: phoneUsage.callId, room: phoneInbound.room })
    .from(phoneUsage)
    .leftJoin(phoneInbound, eq(phoneInbound.id, phoneUsage.callId))
    .where(and(isNull(phoneUsage.settledAt), lte(phoneUsage.createdAt, new Date(now.getTime() - USAGE_GRACE_MS))));
  for (const row of open) {
    if (await alive(row.callId)) continue;
    await rooms?.deleteRoom(row.room ?? row.callId).catch((e: unknown) => console.warn(JSON.stringify({ event: 'room_delete_failed', callId: row.callId, error: e instanceof Error ? e.name : 'unknown' })));
    // 통화를 닫으면 INVITE 를 더 보낼 수 없다. 분은 아래에서 그때의 `dialed_at` 으로 적는다.
    const [current] = await db.select({ dialedAt: phoneUsage.dialedAt }).from(phoneUsage).where(eq(phoneUsage.id, row.id));
    await closeCall({ db, redis }, row.callId, current?.dialedAt ? 'agent_lost' : 'voice_unavailable', now.getTime());
    await db.update(phoneInbound).set({ endedAt: now }).where(and(eq(phoneInbound.id, row.callId), isNull(phoneInbound.endedAt)));
    await db
      .update(phoneUsage)
      .set({
        billedMinutes: sql`case when ${phoneUsage.direction} = 'outbound' and ${phoneUsage.dialedAt} is not null or ${phoneUsage.direction} = 'inbound' and ${phoneUsage.answeredAt} is not null then ${phoneUsage.reservedMinutes} else 0 end`,
        settledAt: now,
      })
      .where(and(eq(phoneUsage.id, row.id), isNull(phoneUsage.settledAt)));
  }
}

/**
 * 아직 걸지 않은 실제 전화를 취소하고 주인의 채팅에 까닭을 남긴다. 취소와 글은 한 트랜잭션이다.
 * 이번에 취소했으면 true.
 */
export async function cancelRealPhone(
  { db, redis }: Pick<CallDeps, 'db' | 'redis'>,
  o: { phoneCallId: string; userId: string; text: string; now: Date; status?: 'cancelled' | 'failed' },
): Promise<boolean> {
  const status = o.status ?? 'cancelled';
  const done = await db.transaction(async (tx) => {
    await lockCallSlots(tx);
    const [row] = await tx
      .update(phoneCalls)
      .set({ status, endedAt: o.now })
      .where(and(eq(phoneCalls.id, o.phoneCallId), eq(phoneCalls.userId, o.userId), eq(phoneCalls.practice, false), inArray(phoneCalls.status, ['scheduled', 'queued']), isNull(phoneCalls.deletedAt)))
      .returning({ label: phoneCalls.label });
    if (!row) return null;
    const posted = await postMessageTx(tx, {
      userId: o.userId,
      role: 'pickle',
      kind: 'text',
      body: { text: o.text, fromCall: o.phoneCallId, record: `[기록] 전화 대행 · ${row.label} · 걸지 않음` },
      clientId: `phone-result:${o.phoneCallId}`,
    });
    return { env: posted.env };
  });
  if (!done) return false;
  if (done.env) await publishEnvelope(redis, o.userId, done.env);
  await publishEvent(db, redis, o.userId, 'phone.changed', { phoneCallId: o.phoneCallId, status });
  return true;
}

/** 줄에서 밤 9시를 넘겼거나 승인한 내 번호가 바뀐 전화: 취소하고 같은 값의 새 전화와 카드를 만든다. */
export async function reaskRealPhone(
  { db, redis }: Pick<CallDeps, 'db' | 'redis'>,
  o: { phoneCallId: string; userId: string; now: Date; text: string; plan: PhonePlanSettings },
): Promise<boolean> {
  const done = await db.transaction(async (tx) => {
    await lockCallSlots(tx);
    const [old] = await tx
      .select()
      .from(phoneCalls)
      .where(and(eq(phoneCalls.id, o.phoneCallId), eq(phoneCalls.userId, o.userId), eq(phoneCalls.practice, false), eq(phoneCalls.status, 'queued'), isNull(phoneCalls.deletedAt)))
      .for('update');
    if (!old) return null;
    await tx.update(phoneCalls).set({ status: 'cancelled', endedAt: o.now }).where(eq(phoneCalls.id, old.id));
    const closed = await closeSamePhoneCards(tx, { userId: old.userId, phone: old, now: o.now });
    const [made] = await tx
      .insert(phoneCalls)
      .values({
        userId: old.userId, practice: false, contactId: old.contactId, label: old.label, purpose: old.purpose, terms: old.terms, disclose: old.disclose,
        kind: old.kind, existing: old.existing, number: old.number, numberSource: old.numberSource, numberHash: old.numberHash, sourceUrl: old.sourceUrl, sourceTitle: old.sourceTitle,
        leaveNumber: old.leaveNumber, shareNumber: old.shareNumber,
        secrets: old.secrets.map(({ id, label }) => ({ id, label })),
        status: 'awaiting_approval', createdAt: o.now,
      })
      .returning({ id: phoneCalls.id });
    const envs = await insertRealPhoneCallCard(tx, { userId: o.userId, phoneCallId: made!.id, now: o.now, warning: await shortMinutesWarning(tx, o.plan, o.now) });
    const posted = await postMessageTx(tx, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: o.text }, clientId: `phone-reask:${old.id}` });
    return { id: made!.id, envs: [...closed.envs, ...envs, ...(posted.env ? [posted.env] : [])] };
  });
  if (!done) return false;
  for (const env of done.envs) await publishEnvelope(redis, o.userId, env);
  await publishEvent(db, redis, o.userId, 'phone.changed', { phoneCallId: o.phoneCallId, status: 'cancelled' });
  await publishEvent(db, redis, o.userId, 'phone.changed', { phoneCallId: done.id, status: 'awaiting_approval' });
  return true;
}

/** 「아침 8시에 걸기」의 때가 된 전화를 승인한 순서(`queued_at`, 없으면 만든 때)로 줄 세운다. 줄 세운 것을 돌려준다. */
export async function queueScheduledPhones(db: DbExecutor, now: Date): Promise<Array<{ phoneCallId: string; userId: string }>> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: phoneCalls.id, userId: phoneCalls.userId, scheduledAt: phoneCalls.scheduledAt })
      .from(phoneCalls)
      .where(and(eq(phoneCalls.status, 'scheduled'), lte(phoneCalls.scheduledAt, now), isNull(phoneCalls.deletedAt), eq(phoneCalls.practice, false)))
      .orderBy(sql`coalesce(${phoneCalls.queuedAt}, ${phoneCalls.createdAt})`)
      .for('update');
    for (const [i, p] of due.entries()) {
      await tx.update(phoneCalls).set({ status: 'queued', queuedAt: new Date(p.scheduledAt!.getTime() + i) }).where(eq(phoneCalls.id, p.id));
    }
    return due.map((p) => ({ phoneCallId: p.id, userId: p.userId }));
  });
}
