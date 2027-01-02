// 연습 전화 걸기: `phone_call` 도구, 허락 카드, `phone` 큐, 하루 횟수, 정리(명세 07 §5·§8, #518).
import { and, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { calls, contacts, messages, pendingActions, phoneCalls, phoneQuestions, pickles, notRewound } from '@pickle/db';
import { PHONE_CALL, phoneCallToolSet, type AgentCall } from '@pickle/agent';
import {
  closeCall,
  closeSamePhoneCards,
  closePhoneAction,
  expirePhoneQuestions,
  insertPhoneCallCard,
  lockCallSlots,
  openCalls,
  lockPhoneAction,
  PHONE_APPROVE_LABEL,
  PHONE_CARD_BODY,
  phoneCardRows,
  phoneLimitReached,
  PHONE_LIMIT_TEXT,
  PHONE_TITLE,
  postMessage,
  publishEnvelope,
  publishEvent,
  limitNow,
} from '@pickle/events';
import { CALL_LIMITS, isPracticePhone, isSecretFact, passedDates, PRACTICE_CALL_CARD_TEXT as CALL_CARD_TEXT, PRACTICE_CARD_TEXT as CARD_TEXT, REAL_PHONE_LIMITS, voiceFull, type PhoneSecret, type PhoneTerms } from '@pickle/protocol';
import type { PhoneJob } from '@pickle/queues';
import { HttpVoiceGateway, type VoiceGateway } from '@pickle/voice';
import type { ChatToolContext, ChatToolResult, FeatureDeps } from '../base/feature.js';
import type { CallFeature, CallFeatureOptions } from './feature.js';
import { ASKING_PUSH_BODY, postPhoneResult, ringPushBody, unreportedPhones } from './phoneResult.js';
import { sweepInbound } from './inboundResult.js';
import { realDialer } from './realPhone.js';
import { REAL_PHONE_TITLE } from './realPhoneResult.js';
import { NOT_IN_PHONEBOOK_TEXT, realPhoneTools } from './realPhoneTools.js';
import { fireScheduledCalls, scheduleCall, WHEN_ERROR, whenOf } from './scheduledCall.js';
import { phoneSecrets, SECRETS_ERROR, SECRETS_FALLBACK } from './phoneSecrets.js';
import type { StoredCall } from '../schedule/storedCall.js';
import { dialWake, isWakeCall, proposeWake, wakeRequest } from './wakeCall.js';
import { notInPhonebookText, phonebookSource, pickPhonebookNumber, whichNumberText, type PickedNumber } from '../base/phonebook.js';

export const DIALING_TEXT = '연습 전화를 걸게요. 직접 받아 주세요';
export { CALL_CARD_TEXT, CARD_TEXT };
export { PHONE_APPROVE_LABEL as APPROVE_LABEL, PHONE_CARD_BODY as CARD_BODY, phoneCardRows as cardRows };
const EXPIRED_TEXT = '시간이 지나 닫았어요';
const CANCELLED_TEXT = '닫았어요';
export const MODE_CHANGED_TEXT = '전화 방식이 바뀌어 취소했어요';
const INVALID_TEXT = '연습 전화를 준비하지 못했어요. 누구에게 어떤 용건인지 다시 말해 주세요.';

const SCHEDULED_MODE_TEXT = '전화 방식이 바뀌어 카드를 올리지 않았어요. 다시 부탁해 주세요';
const SCHEDULED_PAST_TEXT = '부탁한 날짜가 지나 카드를 올리지 않았어요';
type PracticeValues = Pick<PhoneRequest, 'label' | 'purpose' | 'terms' | 'disclose'> & { secrets?: PhoneSecret[] };

export const PHONE_LIMITS = { label: 30, purpose: 100, disclose: 5, discloseItem: 40, name: 20 } as const;

const GUIDE = [
  '사용자가 누군가에게 전화해 달라고 하면 phone_call 을 부른다. 실제 전화가 아니라 사용자가 앱에서 상대 역할로 받는 「연습 전화」다.',
  '예약·문의가 목적이어도 전화해 달라는 말이면 웹 도구나 ask_permission 이 아니라 phone_call 이다. 전화번호를 찾아 달라는 말, 전화 말고 사이트로 해 달라는 말은 phone_call 이 아니다. 문자는 보낼 수 없다.',
  '부르기 전에 아무 말도 하지 않는다. 상대나 용건이 분명하지 않으면 먼저 묻는다. 전화번호는 묻지도 받지도 않는다.',
  '「내일 9시에 전화해 줘」처럼 나중에 걸라는 말은 phone_call 의 when 에 거는 때를 담는다. 때가 되면 카드가 올라가고 누르면 건다. 시각이 없으면 묻는다. 「평일마다」처럼 when 에 없는 주기는 할 수 없다고 말한다.',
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

/** worker 에는 LiveKit 관리 키가 없다(명세 07 §9). 방은 음성 에이전트가 만들고 지우니 여기서는 방 클라이언트를 만들지 않는다. */
export function phoneFeature(opts: CallFeatureOptions & { gateway?: VoiceGateway }): CallFeature {
  const { settings, queues, phonebookKey } = opts;
  /** 연습 전화에서도 카드에 번호와 출처를 보인다. 번호는 전화 행에 두지 않는다. */
  const phonebookRows = (picked: PickedNumber) => ({ entryId: picked.person.id, number: picked.number, source: phonebookSource(picked.person) });
  const on = isPracticePhone(settings.phoneLine);
  const gateway = opts.gateway ?? (settings.gateway ? new HttpVoiceGateway(settings.gateway) : null);

  const real = realDialer({ settings, queues, gateway });
  const tools = realPhoneTools(opts);

  const changed = (deps: FeatureDeps, userId: string, phoneCallId: string, status: string) => publishEvent(deps.db, deps.redis, userId, 'phone.changed', { phoneCallId, status });

  const enqueue = (job: PhoneJob) => queues.phone.add('call', job, { jobId: `phone-${job.phoneCallId}` });

  /** 도구 호출 하나. 만든 뒤 낼 고정 문구를 고른다. */
  async function place(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall, inCall: { callId: string } | null): Promise<ChatToolResult> {
    const wake = wakeRequest(call.input);
    if (wake) return proposeWake(deps, ctx, call, wake, { real: null, enqueue }, inCall);
    const request = parsePhoneCall(call.input);
    if (!request) {
      return { call, ok: false, text: 'contact(상대)와 purpose(용건)가 필요하다. terms 는 date(YYYY-MM-DD)·time(HH:MM)·people(정수)·name(20자)만, disclose 는 짧은 글 5개까지이며 비밀번호·카드 번호는 넣지 않는다.', fallback: INVALID_TEXT };
    }
    const say = async (text: string): Promise<ChatToolResult> => {
      // 통화의 말풍선은 음성 에이전트가 저장한다.
      if (!inCall) await postMessage(deps.db, deps.redis, { userId: ctx.userId, role: 'pickle', kind: 'text', body: { text }, clientId: `turn:${ctx.messageId}` });
      return { call, ok: true, noticed: true, endsTurn: true, text: '고정 문구로 알렸다. 더 말하지 않는다.', fallback: text };
    };
    const when = whenOf(call.input);
    if (when === null) return { call, ok: false, text: WHEN_ERROR, fallback: INVALID_TEXT };
    const picks = await phoneSecrets(deps.db, ctx.userId, deps.now(), call.input);
    if ('error' in picks) return { call, ok: false, text: SECRETS_ERROR, fallback: SECRETS_FALLBACK };
    const values: PracticeValues = { label: request.label, purpose: request.purpose, terms: request.terms, disclose: request.disclose, ...(picks.secrets.length > 0 ? { secrets: picks.secrets } : {}) };
    const input = call.input as { phonebookId?: unknown; numberIndex?: unknown };
    let picked: PickedNumber | null = null;
    if (phonebookKey && input.phonebookId) {
      const got = await pickPhonebookNumber(deps.db, phonebookKey, ctx.userId, input.phonebookId, input.numberIndex);
      if ('missing' in got) return { call, ok: false, text: notInPhonebookText, fallback: INVALID_TEXT };
      if ('which' in got) return { call, ok: false, text: whichNumberText(got.which), fallback: INVALID_TEXT };
      picked = got;
      values.label = line(got.person.name, PHONE_LIMITS.label) || values.label;
    }
    if (when) {
      const text = await scheduleCall(deps, ctx, { rule: when, label: values.label, purpose: values.purpose, call: { practice: true, values: { ...values }, ...(picked ? { phonebook: { id: picked.person.id, index: picked.index } } : {}) }, button: PHONE_APPROVE_LABEL, post: !inCall });
      return { call, ok: true, noticed: true, endsTurn: true, text: '고정 문구로 알렸다. 더 말하지 않는다.', fallback: text };
    }
    const now = deps.now();
    if (await phoneLimitReached(deps.db, ctx.userId, now)) return say(PHONE_LIMIT_TEXT);

    const [pickle] = await deps.db.select({ autonomy: pickles.autonomy }).from(pickles).where(eq(pickles.userId, ctx.userId)).limit(1);
    // 대화 차례의 도구는 바깥 내용(메일·웹)을 그 차례로 돌려주지 않는다(읽는 것은 뒤의 job·작업이다).
    // 연락처의 사람에게 거는 것은 카드로 번호를 확인받는다.
    const card = !!picked || picks.secrets.length > 0 || needsCard({ autonomy: pickle?.autonomy, request, said: ctx.userText, inCall: !!inCall, readOutside: false });
    const [contact] = await deps.db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, ctx.userId), eq(contacts.alias, request.label))).limit(1);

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
            sql`jsonb_path_query_array(${phoneCalls.secrets}, '$[*].id') = ${JSON.stringify(picks.secrets.map((s) => s.id))}::jsonb`,
          ),
        )
        .limit(1);
      if (same) return null;
      const [phone] = await tx
        .insert(phoneCalls)
        .values({ ...values, userId: ctx.userId, contactId: contact?.id ?? null, phonebookEntryId: picked?.person.id ?? null, fromCallId: inCall?.callId ?? null, status: card ? 'awaiting_approval' : 'queued', createdAt: now, queuedAt: card ? null : now })
        .returning({ id: phoneCalls.id });
      if (!card) return { id: phone!.id, envs: [] };
      return { id: phone!.id, envs: await insertPhoneCallCard(tx, { userId: ctx.userId, phoneCallId: phone!.id, values, now, ...(picked ? { phonebook: phonebookRows(picked) } : {}) }) };
    });
    if (made) {
      for (const env of made.envs) await publishEnvelope(deps.redis, ctx.userId, env);
      await changed(deps, ctx.userId, made.id, card ? 'awaiting_approval' : 'queued');
      // 넣지 못해도 api 의 정리가 줄 선 전화를 다시 넣는다.
      if (!card) await enqueue({ phoneCallId: made.id, userId: ctx.userId }).catch((e: unknown) => console.warn('[worker] 전화를 줄 세우지 못함', { error: e instanceof Error ? e.name : 'unknown' }));
    }
    return say(inCall ? CALL_CARD_TEXT : card ? CARD_TEXT : DIALING_TEXT);
  }

  /** 정한 때가 된 전화의 카드를 올린다. 자율 수준과 상관없이 늘 카드다. 돌려주는 글은 채팅에 남길 말. */
  async function fire(deps: FeatureDeps, userId: string, stored: StoredCall, since: Date): Promise<string> {
    if (stored.practice ? !on : !tools) return SCHEDULED_MODE_TEXT;
    if (isWakeCall(stored)) return dialWake(deps, userId, stored, { real: stored.practice ? null : tools!.config, matchKey: tools?.matchKey, enqueue }, since);
    if (!stored.practice) return tools!.fire(deps, userId, stored);
    const values = stored.values as unknown as PracticeValues;
    const now = deps.now();
    if (passedDates(values.terms, null, now) !== 'none') return SCHEDULED_PAST_TEXT;
    if (await phoneLimitReached(deps.db, userId, now)) return PHONE_LIMIT_TEXT;
    let picked: PickedNumber | null = null;
    if (stored.phonebook) {
      const got = phonebookKey ? await pickPhonebookNumber(deps.db, phonebookKey, userId, stored.phonebook.id, stored.phonebook.index) : null;
      if (!got || !('number' in got)) return NOT_IN_PHONEBOOK_TEXT;
      picked = got;
    }
    const [contact] = await deps.db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, userId), eq(contacts.alias, values.label))).limit(1);
    const made = await deps.db.transaction(async (tx) => {
      // 되풀이의 앞 카드나 같은 용건의 열린 카드는 닫는다. 둘이 남으면 두 번 걸린다.
      const { envs } = await closeSamePhoneCards(tx, { userId, phone: { practice: true, number: null, label: values.label, purpose: values.purpose }, now });
      const [phone] = await tx.insert(phoneCalls).values({ ...values, userId, contactId: contact?.id ?? null, phonebookEntryId: picked?.person.id ?? null, status: 'awaiting_approval', createdAt: now }).returning({ id: phoneCalls.id });
      envs.push(...(await insertPhoneCallCard(tx, { userId, phoneCallId: phone!.id, values, now, ...(picked ? { phonebook: phonebookRows(picked) } : {}) })));
      return { id: phone!.id, envs };
    });
    for (const env of made.envs) await publishEnvelope(deps.redis, userId, env);
    await changed(deps, userId, made.id, 'awaiting_approval');
    return CARD_TEXT;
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
    if (row.callId) await closeCall({ db: deps.db, redis: deps.redis }, row.callId, 'not_joined', now.getTime());
    await changed(deps, job.userId, job.phoneCallId, 'no_answer');
    await postPhoneResult(deps, job);
  }

  async function fail(deps: FeatureDeps, job: PhoneJob, from: 'queued' | 'calling'): Promise<boolean> {
    const [row] = await deps.db
      .update(phoneCalls)
      .set({ status: 'failed', endedAt: deps.now() })
      .where(and(eq(phoneCalls.id, job.phoneCallId), eq(phoneCalls.userId, job.userId), eq(phoneCalls.status, from)))
      .returning({ id: phoneCalls.id });
    if (row) {
      await changed(deps, job.userId, job.phoneCallId, 'failed');
      await postPhoneResult(deps, job);
    }
    return !!row;
  }

  /** 자리가 있으면 건다. 없으면 그대로 두고 api 의 10초 정리가 job 을 다시 넣는다. */
  async function dial(deps: FeatureDeps, job: PhoneJob): Promise<void> {
    const now = deps.now();
    // 답하지 않는 게이트웨이는 아래에서 다시 물어 실패로 끝낸다.
    const voice = await gateway!.health().catch(() => null);
    const maxConcurrent = (await limitNow(deps.db, 'callMaxConcurrent', settings.maxConcurrent)) ?? Infinity;
    const step = await deps.db.transaction(async (tx) => {
      await lockCallSlots(tx);
      const [phone] = await tx
        .select()
        .from(phoneCalls)
        .where(and(eq(phoneCalls.id, job.phoneCallId), eq(phoneCalls.userId, job.userId), eq(phoneCalls.status, 'queued'), isNull(phoneCalls.deletedAt)))
        .for('update');
      if (!phone) return null;
      if (now.getTime() - (phone.queuedAt ?? phone.createdAt).getTime() >= CALL_LIMITS.phoneQueueMs) return 'fail' as const;
      const open = await openCalls(tx);
      // 받는 사람이 사용자 자신이라, 내 통화가 살아 있거나 다른 연습 전화가 오는 중이면 자리가 남아도 기다린다.
      if (open.filter((c) => !c.line).length >= maxConcurrent || voiceFull(voice, open.length) || open.some((c) => c.userId === job.userId && c.kind === 'user')) return null;
      const [busy] = await tx
        .select({ id: phoneCalls.id })
        .from(phoneCalls)
        .where(and(eq(phoneCalls.userId, job.userId), inArray(phoneCalls.status, ['calling', 'dialing', 'active', 'waiting_owner'])))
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
      await queues.voice.add('call', { callId, userId: job.userId }, { jobId: `call-${callId}` });
    } catch (e) {
      console.warn('[worker] 연습 전화를 걸지 못함', { error: e instanceof Error ? e.name : 'unknown' });
      await fail(deps, job, 'calling');
      await closeCall({ db: deps.db, redis: deps.redis }, callId, 'voice_unavailable', deps.now().getTime());
      return;
    }
    // 거는 사이에 주인이 취소했으면 알리지 않는다.
    const [still] = await deps.db.select({ status: phoneCalls.status, label: phoneCalls.label }).from(phoneCalls).where(eq(phoneCalls.id, job.phoneCallId));
    if (still?.status !== 'calling') return;
    await changed(deps, job.userId, job.phoneCallId, 'calling');
    await queues.phone.add('call', job, { jobId: `phone-ring-${job.phoneCallId}`, delay: CALL_LIMITS.phoneRingMs });
    await deps.push.sendNotice?.(job.userId, { type: 'phone', phoneCallId: job.phoneCallId, title: PHONE_TITLE, body: ringPushBody(still.label), ringing: '1' }, { ttlMs: CALL_LIMITS.phoneRingMs });
  }

  /** 실제 전화의 질문 카드는 24시간 남는다(명세 14 §8.5). */
  async function expireOldQuestions(deps: FeatureDeps): Promise<void> {
    const old = await deps.db
      .selectDistinct({ phoneCallId: phoneCalls.id, userId: phoneCalls.userId })
      .from(phoneQuestions)
      .innerJoin(phoneCalls, eq(phoneQuestions.phoneCallId, phoneCalls.id))
      .where(and(eq(phoneQuestions.status, 'open'), eq(phoneCalls.practice, false), lte(phoneQuestions.createdAt, new Date(deps.now().getTime() - REAL_PHONE_LIMITS.questionCardMs))));
    for (const { phoneCallId, userId } of old) {
      const { envs } = await deps.db.transaction((tx) => expirePhoneQuestions(tx, { userId, phoneCallId }));
      for (const env of envs) await publishEnvelope(deps.redis, userId, env);
    }
  }

  /** 전화 방식이 바뀌면 다른 방식의 열린 카드·줄·예약을 닫는다(명세 14 §12). 회선 값이 없거나 틀리면 아무것도 지우지 않는다. */
  async function closeOtherMode(deps: FeatureDeps): Promise<void> {
    if (!on && !real) return;
    const now = deps.now();
    const stale = await deps.db
      .select({ id: phoneCalls.id, userId: phoneCalls.userId, status: phoneCalls.status })
      .from(phoneCalls)
      .where(and(eq(phoneCalls.practice, !on), inArray(phoneCalls.status, ['awaiting_approval', 'queued', 'scheduled']), isNull(phoneCalls.deletedAt)));
    for (const { id: phoneCallId, userId, status } of stale) {
      if (status === 'awaiting_approval') {
        const closed = await deps.db.transaction(async (tx) => {
          const action = await lockPhoneAction(tx, userId, phoneCallId);
          return action?.state === 'open' ? closePhoneAction(tx, { userId, action, state: 'dismissed', statusText: MODE_CHANGED_TEXT, now }) : null;
        });
        for (const env of closed?.envs ?? []) await publishEnvelope(deps.redis, userId, env);
        if (closed?.cancelled) await changed(deps, userId, closed.cancelled, 'cancelled');
        continue;
      }
      const [row] = await deps.db
        .update(phoneCalls)
        .set({ status: 'cancelled', endedAt: now })
        .where(and(eq(phoneCalls.id, phoneCallId), eq(phoneCalls.status, status)))
        .returning({ id: phoneCalls.id });
      if (!row) continue;
      await postMessage(deps.db, deps.redis, { userId, role: 'pickle', kind: 'text', body: { text: MODE_CHANGED_TEXT, fromCall: phoneCallId }, clientId: `phone-result:${phoneCallId}` });
      await changed(deps, userId, phoneCallId, 'cancelled');
    }
  }

  return {
    name: 'phone',

    async chatTools(deps, ctx) {
      if (!on && !tools) return null;
      const [said] = await deps.db.select({ clientId: messages.clientId }).from(messages).where(and(notRewound, eq(messages.id, ctx.messageId), eq(messages.userId, ctx.userId))).limit(1);
      // 통화의 말은 `call:{callId}:{n}` 이다.
      const [prefix, callId] = said?.clientId?.split(':') ?? [];
      const inCall = prefix === 'call' && callId ? { callId } : null;
      if (tools) return tools.chatTools(deps, ctx, inCall);
      return {
        tools: phoneCallToolSet({ phonebook: !!phonebookKey }),
        guides: [GUIDE], plain: true,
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

    async taskTools(deps, ctx) {
      return tools ? tools.taskTools(deps, ctx) : null;
    },

    async phoneJob(deps, job) {
      const [phone] = await deps.db
        .select({ status: phoneCalls.status, practice: phoneCalls.practice })
        .from(phoneCalls)
        .where(and(eq(phoneCalls.id, job.phoneCallId), eq(phoneCalls.userId, job.userId)));
      if (phone && !phone.practice) {
        if (phone.status === 'queued') await real?.dial(deps, job);
        else if (phone.status === 'waiting_owner') await deps.push.sendNotice?.(job.userId, { type: 'phone', phoneCallId: job.phoneCallId, title: REAL_PHONE_TITLE, body: ASKING_PUSH_BODY }, { ttlMs: REAL_PHONE_LIMITS.ownerAnswerMs });
        else await postPhoneResult(deps, job);
        return;
      }
      if (!on) return;
      if (phone?.status === 'queued') await dial(deps, job);
      else if (phone?.status === 'calling') await noAnswer(deps, job);
      // 음성 에이전트에는 푸시가 없다. 주인 질문의 알림과 끝난 전화의 결과는 여기서 낸다.
      else if (phone?.status === 'waiting_owner') await deps.push.sendNotice?.(job.userId, { type: 'phone', phoneCallId: job.phoneCallId, title: PHONE_TITLE, body: ASKING_PUSH_BODY }, { ttlMs: CALL_LIMITS.ownerAnswerMs });
      else await postPhoneResult(deps, job);
    },

    async sweep(deps) {
      await closeOtherMode(deps);
      await fireScheduledCalls(deps, (userId, stored, since) => fire(deps, userId, stored, since), (stored) => (stored.practice ? PHONE_TITLE : REAL_PHONE_TITLE));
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
        .where(and(inArray(phoneCalls.status, ['queued', 'calling']), eq(phoneCalls.practice, true)));
      for (const { phoneCallId, userId, status, queuedAt } of waiting) {
        if (status === 'calling') await noAnswer(deps, { phoneCallId, userId });
        else if (queuedAt && now.getTime() - queuedAt.getTime() >= CALL_LIMITS.phoneQueueMs) await fail(deps, { phoneCallId, userId }, 'queued');
      }
      await real?.sweep(deps);
      await sweepInbound(deps);
      await expireOldQuestions(deps);
      // 에이전트가 죽어 api 가 닫은 전화도 결과는 남는다.
      for (const job of await unreportedPhones(deps.db, now)) await postPhoneResult(deps, job);
    },
  };
}
