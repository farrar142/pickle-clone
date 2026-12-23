// 연습 전화 걸기: `phone_call` 도구, 허락 카드, `phone` 큐, 하루 횟수, 정리(명세 07 §5·§8, #518).
import { and, eq, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import { calls, contacts, messages, pendingActions, phoneCalls, pickles } from '@pickle/db';
import { PHONE_CALL, phoneCallToolSet, type AgentCall } from '@pickle/agent';
import { closeCall, closePhoneAction, insertCard, lockCallSlots, lockPhoneAction, phoneLimitReached, PHONE_LIMIT_TEXT, PHONE_TITLE, postMessage, publishEnvelope, publishEvent } from '@pickle/events';
import { CALL_LIMITS, isSecretFact, PHONE_CALL_CARD_REF, type PhoneCallCardState, type PhoneTerms } from '@pickle/protocol';
import type { PhoneJob } from '@pickle/queues';
import { HttpVoiceGateway, LiveKitRooms, type RoomService, type VoiceGateway } from '@pickle/voice';
import type { ChatToolContext, ChatToolResult, FeatureDeps } from '../feature.js';
import type { CallFeature, CallFeatureOptions } from './feature.js';

export const DIALING_TEXT = '연습 전화를 걸게요. 직접 받아 주세요';
export const CARD_TEXT = '연습 전화 카드를 올렸어요. 「연습 전화 걸기」를 누르면 걸게요';
export const CALL_CARD_TEXT = '연습 전화 카드를 띄웠어요. 누르면 통화를 마친 뒤에 걸게요';
export const CARD_BODY = '실제로 전화가 가지 않아요. 내 앱에서 내가 받아요';
export const APPROVE_LABEL = '연습 전화 걸기';
const EXPIRED_TEXT = '시간이 지나 닫았어요';
const CANCELLED_TEXT = '닫았어요';
const INVALID_TEXT = '연습 전화를 준비하지 못했어요. 누구에게 어떤 용건인지 다시 말해 주세요.';

const CARD_TTL_MS = 24 * 60 * 60_000;
export const PHONE_LIMITS = { label: 30, purpose: 100, disclose: 5, discloseItem: 40, name: 20 } as const;

const GUIDE = [
  '사용자가 누군가에게 전화해 달라고 하면 phone_call 을 부른다. 실제 전화가 아니라 사용자가 앱에서 상대 역할로 받는 「연습 전화」다.',
  '부르기 전에 아무 말도 하지 않는다. 상대나 용건이 분명하지 않으면 먼저 묻는다. 전화번호는 묻지도 받지도 않는다.',
  '연습 전화의 결과를 실제로 예약·결제·약속된 일로 말하지 않는다.',
].join(' ');

export interface PhoneRequest {
  label: string;
  purpose: string;
  terms: PhoneTerms;
  disclose: string[];
  quote: string;
}

const PHONE_NUMBER = /(?:\+?\d{1,3}[-.\s]?)?\(?0?\d{2,3}\)?[-.\s]?\d{3,4}[-.\s]?\d{4}/g;

function line(v: unknown, max: number): string {
  const s = typeof v === 'string' ? v.replace(PHONE_NUMBER, '○○○').replace(/\s+/g, ' ').trim() : '';
  return [...s].length > max ? `${[...s].slice(0, max - 1).join('')}…` : s;
}

/** 실제 있는 날짜만. */
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toJSON()?.slice(0, 10) === v;

/** 정해진 꼴만. 어긋난 값은 버리지 않고 null 로 되돌린다(조건을 버리면 카드 없이 걸릴 수 있다). */
function parseTerms(v: unknown): PhoneTerms | null {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) return null;
  const terms: PhoneTerms = {};
  for (const [key, value] of Object.entries(v)) {
    if (value === undefined || value === null || value === '') continue;
    if (key === 'date' && isDate(value)) terms.date = value;
    else if (key === 'time' && typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)) terms.time = value;
    else if (key === 'people' && Number.isInteger(value) && (value as number) > 0 && (value as number) < 1000) terms.people = value as number;
    else if (key === 'name' && typeof value === 'string' && line(value, PHONE_LIMITS.name)) terms.name = line(value, PHONE_LIMITS.name);
    else return null;
  }
  return terms;
}

export function parsePhoneCall(input: unknown): PhoneRequest | null {
  const i = (input ?? {}) as Record<string, unknown>;
  const label = line(i.contact, PHONE_LIMITS.label);
  const purpose = line(i.purpose, PHONE_LIMITS.purpose);
  const terms = parseTerms(i.terms);
  const raw = i.disclose ?? [];
  if (!label.replace(/○/g, '').trim() || !purpose || !terms || !Array.isArray(raw) || raw.length > PHONE_LIMITS.disclose) return null;
  if (raw.some((d) => typeof d !== 'string' || isSecretFact(d))) return null;
  const disclose = raw.map((d) => line(d, PHONE_LIMITS.discloseItem)).filter(Boolean);
  return { label, purpose, terms, disclose, quote: typeof i.quote === 'string' ? i.quote.trim() : '' };
}

/** 카드 없이 거는 것은 `ask_when_needed` 의 채팅 차례에서, 묻기만 하는 전화를 이번 말로 시켰을 때뿐이다(명세 07 §8). */
export function needsCard(o: { autonomy: string | null | undefined; request: PhoneRequest; said: string; inCall: boolean; readOutside: boolean }): boolean {
  const { terms, disclose, quote } = o.request;
  if (o.inCall || o.readOutside || o.autonomy !== 'ask_when_needed') return true;
  if (Object.keys(terms).length > 0 || disclose.length > 0) return true;
  return !(quote.length >= 2 && o.said.includes(quote));
}

export function cardRows(r: PhoneRequest): PhoneCallCardState['rows'] {
  const { date, time, people, name } = r.terms;
  const terms = [date, time, people && `${people}명`, name && `${name} 이름으로`].filter(Boolean).join(' · ');
  return [
    { label: '상대', value: r.label },
    { label: '용건', value: r.purpose },
    { label: '확정해도 되는 조건', value: terms || '없음' },
    { label: '알려 줄 것', value: r.disclose.join(' · ') || '없음' },
  ];
}

export function phoneFeature(opts: CallFeatureOptions & { rooms?: Pick<RoomService, 'createRoom' | 'deleteRoom'>; gateway?: VoiceGateway }): CallFeature {
  const { settings, queues } = opts;
  const on = settings.phoneLine !== 'off';
  const rooms = opts.rooms ?? (settings.livekit ? new LiveKitRooms(settings.livekit) : null);
  const gateway = opts.gateway ?? (settings.gateway ? new HttpVoiceGateway(settings.gateway) : null);

  const changed = (deps: FeatureDeps, userId: string, phoneCallId: string, status: string) => publishEvent(deps.db, deps.redis, userId, 'phone.changed', { phoneCallId, status });

  const enqueue = (job: PhoneJob) => queues.phone.add('call', job, { jobId: `phone-${job.phoneCallId}` });

  /** 도구 호출 하나. 만든 뒤 낼 고정 문구를 고른다. */
  async function place(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall, inCall: { callId: string } | null): Promise<ChatToolResult> {
    const request = parsePhoneCall(call.input);
    if (!request) {
      return { call, ok: false, text: 'contact(상대)와 purpose(용건)가 필요하다. terms 는 date(YYYY-MM-DD)·time(HH:MM)·people(정수)·name(20자)만, disclose 는 짧은 글 5개까지이며 비밀번호·카드 번호는 넣지 않는다.', fallback: INVALID_TEXT };
    }
    const say = async (text: string): Promise<ChatToolResult> => {
      // 통화의 말풍선은 음성 에이전트가 저장한다.
      if (!inCall) await postMessage(deps.db, deps.redis, { userId: ctx.userId, role: 'pickle', kind: 'text', body: { text }, clientId: `turn:${ctx.messageId}` });
      return { call, ok: true, noticed: true, endsTurn: true, text: '고정 문구로 알렸다. 더 말하지 않는다.', fallback: text };
    };
    const now = deps.now();
    if (await phoneLimitReached(deps.db, ctx.userId, now)) return say(PHONE_LIMIT_TEXT);

    const [pickle] = await deps.db.select({ autonomy: pickles.autonomy }).from(pickles).where(eq(pickles.userId, ctx.userId)).limit(1);
    // 대화 차례의 도구는 바깥 내용(메일·웹)을 그 차례로 돌려주지 않는다(읽는 것은 뒤의 job·작업이다).
    const card = needsCard({ autonomy: pickle?.autonomy, request, said: ctx.userText, inCall: !!inCall, readOutside: false });
    const [contact] = await deps.db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, ctx.userId), eq(contacts.alias, request.label))).limit(1);
    const values = { label: request.label, purpose: request.purpose, terms: request.terms, disclose: request.disclose };

    const made = await deps.db.transaction(async (tx) => {
      // 같은 말의 job 이 다시 돌거나 도구를 거듭 불러도 한 통이다.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`pickle:phone:${ctx.userId}`}))`);
      const [same] = await tx
        .select({ id: phoneCalls.id })
        .from(phoneCalls)
        .where(
          and(
            eq(phoneCalls.userId, ctx.userId),
            inArray(phoneCalls.status, card ? ['awaiting_approval'] : ['queued', 'calling']),
            eq(phoneCalls.label, values.label),
            eq(phoneCalls.purpose, values.purpose),
            sql`${phoneCalls.terms} = ${JSON.stringify(values.terms)}::jsonb`,
            sql`${phoneCalls.disclose} = ${JSON.stringify(values.disclose)}::jsonb`,
          ),
        )
        .limit(1);
      if (same) return null;
      const [phone] = await tx
        .insert(phoneCalls)
        .values({ ...values, userId: ctx.userId, contactId: contact?.id ?? null, fromCallId: inCall?.callId ?? null, status: card ? 'awaiting_approval' : 'queued', createdAt: now, queuedAt: card ? null : now })
        .returning({ id: phoneCalls.id });
      if (!card) return { id: phone!.id, envs: [] };
      const [action] = await tx
        .insert(pendingActions)
        .values({ userId: ctx.userId, kind: 'phone_call', payload: { phoneCallId: phone!.id }, expiresAt: new Date(now.getTime() + CARD_TTL_MS) })
        .returning({ id: pendingActions.id });
      const state: PhoneCallCardState = { actionId: action!.id, version: 0, title: PHONE_TITLE, body: CARD_BODY, rows: cardRows(request), approveLabel: APPROVE_LABEL, status: 'open', statusText: null };
      return { id: phone!.id, envs: (await insertCard(tx, { userId: ctx.userId, actionId: action!.id, bundleRef: PHONE_CALL_CARD_REF, state })).envs };
    });
    if (made) {
      for (const env of made.envs) await publishEnvelope(deps.redis, ctx.userId, env);
      await changed(deps, ctx.userId, made.id, card ? 'awaiting_approval' : 'queued');
      // 넣지 못해도 api 의 정리가 줄 선 전화를 다시 넣는다.
      if (!card) await enqueue({ phoneCallId: made.id, userId: ctx.userId }).catch((e: unknown) => console.warn('[worker] 전화를 줄 세우지 못함', { error: e instanceof Error ? e.name : 'unknown' }));
    }
    return say(inCall ? CALL_CARD_TEXT : card ? CARD_TEXT : DIALING_TEXT);
  }

  /** 60초 안에 받지 않았다. */
  async function noAnswer(deps: FeatureDeps, job: PhoneJob): Promise<void> {
    const now = deps.now();
    const [row] = await deps.db
      .update(phoneCalls)
      .set({ status: 'no_answer', endedAt: now })
      .where(and(eq(phoneCalls.id, job.phoneCallId), eq(phoneCalls.userId, job.userId), eq(phoneCalls.status, 'calling'), lte(phoneCalls.calledAt, new Date(now.getTime() - CALL_LIMITS.phoneRingMs))))
      .returning({ callId: phoneCalls.callId });
    if (!row) return;
    if (row.callId) await closeCall({ db: deps.db, redis: deps.redis, rooms }, row.callId, 'not_joined', now.getTime());
    await changed(deps, job.userId, job.phoneCallId, 'no_answer');
  }

  async function fail(deps: FeatureDeps, job: PhoneJob, from: 'queued' | 'calling'): Promise<boolean> {
    const [row] = await deps.db
      .update(phoneCalls)
      .set({ status: 'failed', endedAt: deps.now() })
      .where(and(eq(phoneCalls.id, job.phoneCallId), eq(phoneCalls.userId, job.userId), eq(phoneCalls.status, from)))
      .returning({ id: phoneCalls.id });
    if (row) await changed(deps, job.userId, job.phoneCallId, 'failed');
    return !!row;
  }

  /** 자리가 있으면 건다. 없으면 그대로 두고 api 의 10초 정리가 job 을 다시 넣는다. */
  async function dial(deps: FeatureDeps, job: PhoneJob): Promise<void> {
    const now = deps.now();
    const step = await deps.db.transaction(async (tx) => {
      await lockCallSlots(tx);
      const [phone] = await tx
        .select()
        .from(phoneCalls)
        .where(and(eq(phoneCalls.id, job.phoneCallId), eq(phoneCalls.userId, job.userId), eq(phoneCalls.status, 'queued'), isNull(phoneCalls.deletedAt)))
        .for('update');
      if (!phone) return null;
      if (now.getTime() - (phone.queuedAt ?? phone.createdAt).getTime() >= CALL_LIMITS.phoneQueueMs) return 'fail' as const;
      const open = await tx.select({ userId: calls.userId, kind: calls.kind }).from(calls).where(ne(calls.status, 'ended'));
      // 받는 사람이 사용자 자신이라, 내 통화가 살아 있거나 다른 연습 전화가 오는 중이면 자리가 남아도 기다린다.
      if (open.length >= settings.maxConcurrent || open.some((c) => c.userId === job.userId && c.kind === 'user')) return null;
      const [busy] = await tx
        .select({ id: phoneCalls.id })
        .from(phoneCalls)
        .where(and(eq(phoneCalls.userId, job.userId), inArray(phoneCalls.status, ['calling', 'active', 'waiting_owner'])))
        .limit(1);
      if (busy) return null;
      if (await phoneLimitReached(tx, job.userId, now)) return 'fail' as const;
      const [call] = await tx.insert(calls).values({ userId: job.userId, kind: 'phone', createdAt: now }).returning({ id: calls.id });
      await tx.update(phoneCalls).set({ status: 'calling', calledAt: now, callId: call!.id }).where(eq(phoneCalls.id, phone.id));
      return { callId: call!.id };
    });
    if (!step) return;
    if (step === 'fail') {
      await fail(deps, job, 'queued');
      return;
    }
    const { callId } = step;
    try {
      await gateway!.health();
      await gateway!.load({ tts: settings.ttsProvider === 'mac' });
      await rooms!.createRoom(callId);
      await queues.voice.add('call', { callId, userId: job.userId }, { jobId: `call-${callId}` });
    } catch (e) {
      console.warn('[worker] 연습 전화를 걸지 못함', { error: e instanceof Error ? e.name : 'unknown' });
      await fail(deps, job, 'calling');
      await closeCall({ db: deps.db, redis: deps.redis, rooms }, callId, 'voice_unavailable', deps.now().getTime());
      return;
    }
    // 방을 만드는 사이에 주인이 취소했으면 알리지 않는다.
    const [still] = await deps.db.select({ status: phoneCalls.status }).from(phoneCalls).where(eq(phoneCalls.id, job.phoneCallId));
    if (still?.status !== 'calling') return;
    await changed(deps, job.userId, job.phoneCallId, 'calling');
    await queues.phone.add('call', job, { jobId: `phone-ring-${job.phoneCallId}`, delay: CALL_LIMITS.phoneRingMs });
    await deps.push.sendNotice?.(job.userId, { type: 'phone', phoneCallId: job.phoneCallId, title: PHONE_TITLE });
  }

  return {
    name: 'phone',

    async chatTools(deps, ctx) {
      if (!on) return null;
      const [said] = await deps.db.select({ clientId: messages.clientId }).from(messages).where(and(eq(messages.id, ctx.messageId), eq(messages.userId, ctx.userId))).limit(1);
      // 통화의 말은 `call:{callId}:{n}` 이다.
      const [prefix, callId] = said?.clientId?.split(':') ?? [];
      const inCall = prefix === 'call' && callId ? { callId } : null;
      return {
        tools: phoneCallToolSet(),
        guides: [GUIDE],
        connected: { phone: true },
        run: async (requests: AgentCall[]) => {
          const out: ChatToolResult[] = [];
          for (const [n, call] of requests.entries()) {
            out.push(n === 0 ? await place(deps, ctx, call, inCall) : { call, ok: false, text: `${PHONE_CALL} 은 한 번에 한 통이다.` });
          }
          return out;
        },
      };
    },

    async phoneJob(deps, job) {
      if (!on) return;
      const [phone] = await deps.db
        .select({ status: phoneCalls.status })
        .from(phoneCalls)
        .where(and(eq(phoneCalls.id, job.phoneCallId), eq(phoneCalls.userId, job.userId)));
      if (phone?.status === 'queued') await dial(deps, job);
      else if (phone?.status === 'calling') await noAnswer(deps, job);
    },

    async sweep(deps) {
      const now = deps.now();
      const cards = await deps.db
        .select({ id: pendingActions.id, userId: pendingActions.userId, expiresAt: pendingActions.expiresAt, payload: pendingActions.payload })
        .from(pendingActions)
        .where(and(eq(pendingActions.kind, 'phone_call'), eq(pendingActions.state, 'open')));
      for (const seen of cards) {
        const { phoneCallId } = seen.payload as { phoneCallId: string };
        const expired = !!seen.expiresAt && seen.expiresAt <= now;
        const closed = await deps.db.transaction(async (tx) => {
          const action = await lockPhoneAction(tx, seen.userId, phoneCallId);
          if (action?.state !== 'open') return null;
          const [phone] = await tx.select({ status: phoneCalls.status }).from(phoneCalls).where(eq(phoneCalls.id, phoneCallId));
          // 통화를 끝내며 취소한 전화(작업 중지)의 카드도 닫는다.
          if (!expired && phone?.status === 'awaiting_approval') return null;
          return closePhoneAction(tx, { userId: seen.userId, action, state: expired ? 'expired' : 'dismissed', statusText: expired ? EXPIRED_TEXT : CANCELLED_TEXT, now });
        });
        for (const env of closed?.envs ?? []) await publishEnvelope(deps.redis, seen.userId, env);
        if (closed?.cancelled) await changed(deps, seen.userId, closed.cancelled, 'cancelled');
      }

      const waiting = await deps.db
        .select({ phoneCallId: phoneCalls.id, userId: phoneCalls.userId, status: phoneCalls.status, queuedAt: phoneCalls.queuedAt })
        .from(phoneCalls)
        .where(inArray(phoneCalls.status, ['queued', 'calling']));
      for (const { phoneCallId, userId, status, queuedAt } of waiting) {
        if (status === 'calling') await noAnswer(deps, { phoneCallId, userId });
        else if (queuedAt && now.getTime() - queuedAt.getTime() >= CALL_LIMITS.phoneQueueMs) await fail(deps, { phoneCallId, userId }, 'queued');
      }
    },
  };
}
