// 실제 전화의 줄: 걸기 직전 검사와 분 잡기, 아침 8시, 밤 9시, 월 한도, 60분(명세 14 §7·§10).
// INVITE 와 통화는 음성 에이전트가 한다.
import { and, asc, eq, inArray, isNotNull, isNull, lt, notInArray, sql } from 'drizzle-orm';
import { cards, pendingActions, phoneCalls, users } from '@pickle/db';
import {
  cancelRealPhone,
  closeCall,
  isPhoneBlocked,
  lockCallSlots,
  openCalls,
  phoneMinutes,
  phoneNumberHash,
  publishEvent,
  queueScheduledPhones,
  readMyPhoneNumber,
  reaskRealPhone,
  settlePhoneUsage,
  startRealDial,
  type RealPhoneConfig,
} from '@pickle/events';
import {
  CALL_LIMITS,
  isPhoneNight,
  PHONE_REAL_CALL_CARD_REF,
  PHONE_NIGHT_CARD_TEXT,
  PHONE_NOT_CONNECTED_TEXT,
  PHONE_NUMBER_CHANGED_CARD_TEXT,
  PHONE_UNAVAILABLE_TEXT,
  REAL_PHONE_LIMITS,
  realPhoneRefusalText,
  reserveMinutes,
  voiceFull,
  type CallSettings,
  type RealPhoneRefusal,
  type VoiceSlots,
} from '@pickle/protocol';
import type { PhoneJob, Queues } from '@pickle/queues';
import type { VoiceGateway } from '@pickle/voice';
import type { FeatureDeps } from '../base/feature.js';

const PUSH_TITLE = '전화 대행';

const CONTACT_GONE_TEXT = '연락처를 지워서 전화를 걸지 않았어요.';

export function realDialer(opts: { settings: CallSettings; queues: Pick<Queues, 'phone' | 'voice'>; gateway: VoiceGateway | null }) {
  const { settings, queues, gateway } = opts;
  const sip = settings.phoneSip;
  // 회선 설정이 없으면 걸지 않는다. 열린 카드·예약·줄은 지우지 않는다(명세 14 §12).
  if (settings.phoneLine !== 'sip' || !sip) return null;
  const config: RealPhoneConfig = { sip, plan: settings.phonePlan };

  async function cancel(deps: FeatureDeps, job: PhoneJob, text: string, status: 'cancelled' | 'failed' = 'cancelled'): Promise<void> {
    if (!(await cancelRealPhone(deps, { ...job, text, status, now: deps.now() }))) return;
    await deps.push.sendNotice?.(job.userId, { type: 'phone', phoneCallId: job.phoneCallId, title: PUSH_TITLE, body: text }, { chatPost: true });
  }

  /** 걸지 않고 새 카드로 다시 묻는다. */
  async function reask(deps: FeatureDeps, job: PhoneJob, text: string): Promise<void> {
    // 지운 연락처의 번호로는 카드를 되살리지 않는다.
    const [call] = await deps.db.select({ source: phoneCalls.numberSource, entryId: phoneCalls.phonebookEntryId }).from(phoneCalls).where(eq(phoneCalls.id, job.phoneCallId));
    if (call?.source === 'phonebook' && !call.entryId) return cancel(deps, job, CONTACT_GONE_TEXT);
    if (!(await reaskRealPhone(deps, { ...job, now: deps.now(), text, plan: config.plan }))) return;
    await deps.push.sendNotice?.(job.userId, { type: 'phone', phoneCallId: job.phoneCallId, title: PUSH_TITLE, body: text });
  }

  const night = (deps: FeatureDeps, job: PhoneJob) => reask(deps, job, PHONE_NIGHT_CARD_TEXT);

  /** 승인할 때 알려 주기로 한 번호가 지금 저장한 번호와 다른가(지운 것 포함). */
  async function numberChanged(db: FeatureDeps['db'], userId: string, sharedHash: string): Promise<boolean> {
    const mine = await readMyPhoneNumber(db, { userId, secret: config.sip.numberHashKey });
    return !mine || phoneNumberHash(mine, config.sip.numberHashKey) !== sharedHash;
  }

  async function refused(deps: FeatureDeps, job: PhoneJob, refusal: RealPhoneRefusal): Promise<void> {
    if (refusal.reason === 'busy') return;
    if (refusal.reason === 'night') return night(deps, job);
    await cancel(deps, job, realPhoneRefusalText(refusal, config.plan.perDay));
  }

  /** 회선이나 순서를 기다려야 하면 true. 앱 통화는 회선을 쓰지 않고, 실제 전화는 승인한 순서로 건다. */
  async function mustWait(db: FeatureDeps['db'], job: PhoneJob, queuedAt: Date, voice?: VoiceSlots): Promise<boolean> {
    const open = await openCalls(db);
    if (open.filter((c) => c.line && c.kind === 'phone').length >= config.plan.lines || voiceFull(voice, open.length) || open.some((c) => c.userId === job.userId && c.kind === 'user')) return true;
    const busy = await db.select({ userId: phoneCalls.userId }).from(phoneCalls).where(inArray(phoneCalls.status, ['calling', 'dialing', 'active', 'waiting_owner']));
    if (busy.some((p) => p.userId === job.userId)) return true;
    // 자기 통화 때문에 못 거는 사람의 전화는 앞에 있어도 기다리지 않는다.
    const held = [...busy.map((p) => p.userId), ...open.flatMap((c) => (c.userId && c.kind === 'user' ? [c.userId] : []))];
    const [ahead] = await db
      .select({ id: phoneCalls.id })
      .from(phoneCalls)
      .where(and(eq(phoneCalls.status, 'queued'), eq(phoneCalls.practice, false), isNull(phoneCalls.deletedAt), lt(phoneCalls.queuedAt, queuedAt), notInArray(phoneCalls.userId, db.select({ id: users.id }).from(users).where(isNotNull(users.suspendedAt))), held.length ? notInArray(phoneCalls.userId, held) : undefined))
      .limit(1);
    return !!ahead;
  }

  async function dial(deps: FeatureDeps, job: PhoneJob): Promise<void> {
    const mine = and(eq(phoneCalls.id, job.phoneCallId), eq(phoneCalls.userId, job.userId), eq(phoneCalls.status, 'queued'), isNull(phoneCalls.deletedAt));
    const [seen] = await deps.db.select().from(phoneCalls).where(mine);
    if (!seen) return;
    const queuedAt = seen.queuedAt ?? seen.createdAt;
    if (deps.now().getTime() - queuedAt.getTime() >= CALL_LIMITS.phoneQueueMs) return cancel(deps, job, PHONE_NOT_CONNECTED_TEXT);
    if (!seen.nightOk && isPhoneNight(deps.now())) return night(deps, job);
    if (seen.shareNumber && seen.sharedNumberHash && (await numberChanged(deps.db, job.userId, seen.sharedNumberHash))) return reask(deps, job, PHONE_NUMBER_CHANGED_CARD_TEXT);
    if (await mustWait(deps.db, job, queuedAt)) return;
    // 분을 잡기 전에 확인한다. 잡은 뒤에는 바로 voice 에 넘긴다.
    let voice: VoiceSlots;
    try {
      voice = await gateway!.health();
      await gateway!.load({ tts: settings.ttsProvider === 'mac' });
    } catch (e) {
      console.warn('[worker] 전화를 걸지 못함', { error: e instanceof Error ? e.name : 'unknown' });
      return cancel(deps, job, PHONE_UNAVAILABLE_TEXT, 'failed');
    }
    let label = '';
    const step = await deps.db.transaction(async (tx) => {
      await lockCallSlots(tx);
      const [phone] = await tx.select().from(phoneCalls).where(mine).for('update');
      if (!phone || (await mustWait(tx as FeatureDeps['db'], job, queuedAt, voice))) return null;
      label = phone.label;
      return startRealDial(tx, phone, config, deps.now());
    });
    if (!step) return;
    if (!step.ok) return refused(deps, job, step);
    const { callId } = step;
    try {
      await queues.voice.add('call', { callId, userId: job.userId }, { jobId: `call-${callId}` });
    } catch (e) {
      console.warn('[worker] 전화를 넘기지 못함', { error: e instanceof Error ? e.name : 'unknown' });
      await closeCall(deps, callId, 'voice_unavailable', deps.now().getTime());
      await settlePhoneUsage(deps.db, { callId, answeredSeconds: 0, now: deps.now() });
      return;
    }
    await publishEvent(deps.db, deps.redis, job.userId, 'phone.changed', { phoneCallId: job.phoneCallId, status: 'dialing' });
    await announceLive(deps, job, label);
  }

  /** 앱 밖에서도 보이는 진행 중 알림. 누르면 「걸기」를 누른 카드로 간다. 지우는 것은 결과를 낼 때다. */
  async function announceLive(deps: FeatureDeps, job: PhoneJob, label: string): Promise<void> {
    const [card] = await deps.db
      .select({ id: cards.id })
      .from(cards)
      .innerJoin(pendingActions, eq(cards.actionId, pendingActions.id))
      .where(and(eq(cards.userId, job.userId), eq(cards.bundleRef, PHONE_REAL_CALL_CARD_REF), sql`${pendingActions.payload}->>'phoneCallId' = ${job.phoneCallId}`))
      .limit(1);
    const data = { type: 'phone_live' as const, phoneCallId: job.phoneCallId, title: PUSH_TITLE, body: `${label}에 전화하고 있어요`, ...(card ? { cardId: card.id } : {}) };
    // 늦게 닿는 알림은 버린다. 통화는 `maxMinutes` 를 넘지 않는다.
    await deps.push.sendNotice?.(job.userId, data, { ttlMs: REAL_PHONE_LIMITS.maxMinutes * 60_000 });
  }

  async function sweep(deps: FeatureDeps): Promise<void> {
    for (const job of await queueScheduledPhones(deps.db, deps.now())) {
      await publishEvent(deps.db, deps.redis, job.userId, 'phone.changed', { phoneCallId: job.phoneCallId, status: 'queued' });
      // 넣지 못해도 api 의 청소가 줄 선 전화를 다시 넣는다.
      await queues.phone.add('call', job, { jobId: `phone-${job.phoneCallId}` }).catch((e: unknown) => console.warn('[worker] 전화를 줄 세우지 못함', { error: e instanceof Error ? e.name : 'unknown' }));
    }
    const waiting = await deps.db
      .select()
      .from(phoneCalls)
      .where(and(inArray(phoneCalls.status, ['scheduled', 'queued']), eq(phoneCalls.practice, false), isNull(phoneCalls.deletedAt)))
      .orderBy(asc(phoneCalls.queuedAt));
    for (const p of waiting) {
      const job = { phoneCallId: p.id, userId: p.userId };
      const now = deps.now();
      const hash = p.numberHash ?? (p.number ? phoneNumberHash(p.number, config.sip.numberHashKey) : null);
      if (hash && (await isPhoneBlocked(deps.db, hash))) {
        await refused(deps, job, { reason: 'opted_out' });
        continue;
      }
      // 예약은 걸 때의 기간으로 본다. 다음 기간의 예약은 남는다.
      const { settledLeft, end } = await phoneMinutes(deps.db, config.plan, p.scheduledAt && p.scheduledAt > now ? p.scheduledAt : now);
      if (reserveMinutes(settledLeft) === null) await refused(deps, job, { reason: 'month', until: end });
      else if (p.status !== 'queued') continue;
      else if (now.getTime() - (p.queuedAt ?? p.createdAt).getTime() >= CALL_LIMITS.phoneQueueMs) await cancel(deps, job, PHONE_NOT_CONNECTED_TEXT);
      else if (!p.nightOk && isPhoneNight(now)) await night(deps, job);
    }
  }

  return { dial, sweep };
}
