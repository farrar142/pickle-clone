// 본인에게 거는 정해 둔 전화(모닝콜, 명세 21 §16.8): 예약을 만들 때 카드로 한 번 확인받고, 그 뒤에는 때마다 카드 없이 건다.
// 예약은 카드를 승인하면 api 가 만든다.
import { and, eq, gte, isNull, sql } from 'drizzle-orm';
import { phoneCalls, schedules, verifiedPhones } from '@pickle/db';
import { checkRealPhone, closeSamePhoneCards, phoneMatchHash, insertPhoneCallCard, phoneLimitReached, PHONE_LIMIT_TEXT, publishEnvelope, publishEvent, postMessage, readMyPhoneNumber, type RealPhoneConfig } from '@pickle/events';
import { formatPhoneNumber, isSecretFact, realPhoneRefusalText, WAKE_CALL_TITLE, type PhoneTerms, type ScheduleRule } from '@pickle/protocol';
import type { PhoneJob } from '@pickle/queues';
import type { AgentCall } from '@pickle/agent';
import type { ChatToolContext, ChatToolResult, FeatureDeps } from '../base/feature.js';
import { ruleText } from '../schedule/tools.js';
import type { StoredCall } from '../schedule/storedCall.js';
import { whenOf } from './scheduledCall.js';

const WAKE_LABEL = '나';
const WAKE_APPROVE_LABEL = '예약하기';
const PRACTICE_BODY = '실제로 전화가 가지 않아요. 정한 때마다 내 앱에서 내가 받아요';
const REAL_BODY = '정한 때마다 내 전화번호로 실제 전화를 걸어요. 밤 시각에도 걸어요';
const CARD_TEXT = '확인 카드를 올렸어요. 한 번 확인하면 정한 때마다 걸게요.';
const SAME_TEXT = '이미 예약해 둔 전화예요.';
const NO_NUMBER_TEXT = '나에게 전화를 걸려면 설정에서 내 전화번호를 먼저 인증해 주세요.';
const NO_NUMBER_FIRE_TEXT = '인증한 내 전화번호가 없어 걸지 않았어요';
const DIALING_TEXT = '지금 걸어요.';

/** 전화를 거는 데 드는 것. `real` 이 없으면 연습 전화다. */
export interface WakeLine {
  real: RealPhoneConfig | null;
  /** 인증한 번호를 맞추는 키. */
  matchKey?: string;
  enqueue: (job: PhoneJob) => Promise<unknown>;
}

/** 도구 입력이 본인에게 거는 정해 둔 전화면 그 때와 용건. */
export function wakeRequest(input: unknown): { rule: ScheduleRule; purpose: string } | null {
  const i = (input ?? {}) as { self?: unknown; purpose?: unknown };
  const rule = whenOf(input);
  const purpose = typeof i.purpose === 'string' ? i.purpose.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
  return i.self === true && rule && purpose && !isSecretFact(purpose) ? { rule, purpose } : null;
}

export const isWakeCall = (stored: StoredCall): boolean => (stored.values as { terms?: PhoneTerms }).terms?.wake === true;

const row = (purpose: string) => ({ label: WAKE_LABEL, purpose, terms: { wake: true } as PhoneTerms, disclose: [] as string[] });

/** 걸리는 대상은 본인뿐이다: 「내 전화번호」가 문자로 인증한 번호일 때만 실제로 건다. */
async function verifiedNumber(deps: FeatureDeps, userId: string, line: WakeLine): Promise<string | null> {
  const mine = await readMyPhoneNumber(deps.db, { userId, secret: line.real!.sip.numberHashKey });
  if (!mine || !line.matchKey) return null;
  const [verified] = await deps.db
    .select({ userId: verifiedPhones.userId })
    .from(verifiedPhones)
    .where(and(eq(verifiedPhones.userId, userId), eq(verifiedPhones.numberHash, phoneMatchHash(line.matchKey, mine))))
    .limit(1);
  return verified ? mine : null;
}

/** 확인 카드를 올린다. 때는 카드 행(`payload.repeat`)에 둔다. */
export async function proposeWake(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall, wake: { rule: ScheduleRule; purpose: string }, line: WakeLine, inCall: { callId: string } | null): Promise<ChatToolResult> {
  const say = async (text: string): Promise<ChatToolResult> => {
    // 통화의 말풍선은 음성 에이전트가 저장한다.
    if (!inCall) await postMessage(deps.db, deps.redis, { userId: ctx.userId, role: 'pickle', kind: 'text', body: { text }, clientId: `turn:${ctx.messageId}` });
    return { call, ok: true, noticed: true, endsTurn: true, text: '고정 문구로 알렸다. 더 말하지 않는다.', fallback: text };
  };
  const number = line.real ? await verifiedNumber(deps, ctx.userId, line) : null;
  if (line.real && !number) return say(NO_NUMBER_TEXT);
  const now = deps.now();
  const made = await deps.db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`pickle:phone:${ctx.userId}`}))`);
    const [reserved] = await tx
      .select({ id: schedules.id })
      .from(schedules)
      .where(and(eq(schedules.userId, ctx.userId), eq(schedules.state, 'on'), isNull(schedules.deletedAt), eq(schedules.title, WAKE_CALL_TITLE), sql`${schedules.rule} = ${JSON.stringify(wake.rule)}::jsonb`, sql`${schedules.target}->'call'->'values'->>'purpose' = ${wake.purpose}`))
      .limit(1);
    if (reserved) return 'reserved' as const;
    // 때를 고쳐 다시 부탁할 수 있다. 앞의 열린 카드는 닫는다.
    const closed = await closeSamePhoneCards(tx, { userId: ctx.userId, phone: { practice: !line.real, number: null, label: WAKE_LABEL, purpose: wake.purpose }, now });
    const [phone] = await tx
      .insert(phoneCalls)
      .values({ ...row(wake.purpose), userId: ctx.userId, practice: !line.real, status: 'awaiting_approval', fromCallId: inCall?.callId ?? null, createdAt: now })
      .returning({ id: phoneCalls.id });
    const envs = await insertPhoneCallCard(tx, {
      userId: ctx.userId,
      phoneCallId: phone!.id,
      now,
      repeat: wake.rule,
      body: line.real ? REAL_BODY : PRACTICE_BODY,
      approveLabel: WAKE_APPROVE_LABEL,
      rows: [
        { label: '상대', value: WAKE_LABEL },
        ...(number ? [{ label: '번호', value: formatPhoneNumber(number) }] : []),
        { label: '용건', value: wake.purpose },
        { label: '때', value: ruleText(wake.rule) },
      ],
    });
    return { id: phone!.id, envs: [...closed.envs, ...envs] };
  });
  if (made === 'reserved') return say(SAME_TEXT);
  {
    for (const env of made.envs) await publishEnvelope(deps.redis, ctx.userId, env);
    await publishEvent(deps.db, deps.redis, ctx.userId, 'phone.changed', { phoneCallId: made.id, status: 'awaiting_approval' });
  }
  return say(CARD_TEXT);
}

/** 정한 때가 됐다. 확인은 예약 때 받았으니 바로 줄 세운다. 하루 전화 통수에 들어간다. [since] 는 이 실행을 시작한 때다. */
export async function dialWake(deps: FeatureDeps, userId: string, stored: StoredCall, line: WakeLine, since: Date): Promise<string> {
  const values = stored.values as unknown as ReturnType<typeof row>;
  const now = deps.now();
  let real: { number: string; numberSource: 'user'; kind: 'tell'; nightOk: true } | null = null;
  if (line.real) {
    const number = await verifiedNumber(deps, userId, line);
    if (!number) return NO_NUMBER_FIRE_TEXT;
    const check = await checkRealPhone(deps.db, { userId, number, source: 'user', now, terms: values.terms, existing: null, nightOk: true }, line.real);
    if (!check.ok && check.reason !== 'busy' && check.reason !== 'night') return realPhoneRefusalText(check, line.real.plan.perDay);
    real = { number, numberSource: 'user', kind: 'tell', nightOk: true };
  } else if (await phoneLimitReached(deps.db, userId, now)) return PHONE_LIMIT_TEXT;

  const id = await deps.db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`pickle:phone:${userId}`}))`);
    // 같은 실행이 다시 돌아도 한 통이다.
    const [same] = await tx
      .select({ id: phoneCalls.id })
      .from(phoneCalls)
      .where(and(eq(phoneCalls.userId, userId), gte(phoneCalls.createdAt, since), eq(phoneCalls.purpose, values.purpose), sql`${phoneCalls.terms}->>'wake' = 'true'`))
      .limit(1);
    if (same) return null;
    const [phone] = await tx
      .insert(phoneCalls)
      .values({ ...row(values.purpose), ...real, userId, practice: !line.real, status: 'queued', createdAt: now, queuedAt: now })
      .returning({ id: phoneCalls.id });
    return phone!.id;
  });
  if (id) {
    await publishEvent(deps.db, deps.redis, userId, 'phone.changed', { phoneCallId: id, status: 'queued' });
    // 넣지 못해도 통화 청소 일이 줄 선 전화를 다시 넣는다.
    await line.enqueue({ phoneCallId: id, userId }).catch((e: unknown) => console.warn('[worker] 전화를 줄 세우지 못함', { error: e instanceof Error ? e.name : 'unknown' }));
  }
  return DIALING_TEXT;
}
