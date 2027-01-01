// 연습 전화 가운데 api 와 worker 가 함께 쓰는 것: 하루 횟수와 허락 카드 닫기(명세 07 §5·§8).
import { and, asc, count, eq, gt, gte, inArray, isNull, sql } from 'drizzle-orm';
import { inboundRefused } from './inboundRefused.js';
import { phoneCountedSince } from './usage.js';
import { closePhoneCardBubbles } from './phoneCardBubble.js';
import { cards, pendingActions, phoneCalls, phoneQuestions, userPhone, type DbExecutor } from '@pickle/db';
import {
  isBookingKind,
  PHONE_SHARE_OFF_HINT,
  CALL_LIMITS,
  formatPhoneNumber,
  isPhoneNight,
  phoneDayStart,
  PHONE_APPROVE_LABELS,
  PHONE_CALL_CARD_REF,
  PHONE_REAL_CALL_CARD_REF,
  PHONE_QUESTION_CARD_REF,
  PHONE_REAL_QUESTION_CARD_REF,
  phoneWhen,
  REAL_PHONE_CARD_TITLE,
  realPhoneRows,
  type PatchOp,
  type PhoneCallCardState,
  type PhoneQuestionCardState,
  type PhoneRealCallCardState,
  type PhoneTerms,
  REAL_PHONE_LIMITS,
  asksForSecret,
  isSecretFact,
  maskNumberLike,
  phoneSecretRows,
  type PhoneSecret, type ScheduleRule } from '@pickle/protocol';
import type { Envelope } from './bus.js';
import { insertCard, patchCardTx } from './cards.js';

export const PHONE_TITLE = '연습 전화';
const PHONE_CARD_TITLE = `${PHONE_TITLE}를 걸까요?`;
export const PHONE_LIMIT_TEXT = '오늘 걸 수 있는 횟수를 다 썼어요';

export { phoneDayStart };

const HOUR = 60 * 60_000;

/** 거는 중이 된 연습 전화를 센다. 지운 것도 센다. 실제 전화의 통수는 `checkRealPhone` 이 따로 센다. */
export async function phoneLimitReached(db: DbExecutor, userId: string, now: Date): Promise<boolean> {
  const [row] = await db
    .select({ n: count() })
    .from(phoneCalls)
    .where(and(eq(phoneCalls.userId, userId), eq(phoneCalls.practice, true), gte(phoneCalls.calledAt, await phoneCountedSince(db, userId, phoneDayStart(now)))));
  return row!.n >= CALL_LIMITS.phonePerDay;
}

/** `phone_call` 카드 행의 payload. */
export interface PhoneCallPayload {
  phoneCallId: string;
  /** 승인하면 걸지 않고 이 때로 예약을 만든다(본인에게 거는 정해 둔 전화). */
  repeat?: ScheduleRule;
}

/**
 * 그 전화의 허락 카드 행을 잠근다. 전화 행보다 카드 행을 먼저 잠근다(승인과 취소가 엇갈려 잠기지 않게).
 */
export async function lockPhoneAction(tx: DbExecutor, userId: string, phoneCallId: string) {
  const [row] = await tx
    .select()
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'phone_call'), sql`${pendingActions.payload}->>'phoneCallId' = ${phoneCallId}`))
    .for('update');
  return row ?? null;
}

export interface ClosedPhoneAction {
  envs: Envelope[];
  version: number;
  /** 이번에 취소한 전화. */
  cancelled: string | null;
}

/** 잠근 카드를 닫는다. `done` 이 아니면 허락을 기다리던 전화를 취소한다. [wipe] 는 카드의 내용도 지운다. */
export async function closePhoneAction(
  tx: DbExecutor,
  o: { userId: string; action: { id: string; version: number; payload: unknown }; state: 'done' | 'failed' | 'dismissed' | 'expired'; statusText: string; now: Date; wipe?: boolean },
): Promise<ClosedPhoneAction> {
  const version = o.action.version + 1;
  await tx.update(pendingActions).set({ state: o.state, version }).where(eq(pendingActions.id, o.action.id));
  let cancelled: string | null = null;
  if (o.state !== 'done') {
    const [row] = await tx
      .update(phoneCalls)
      .set({ status: 'cancelled', endedAt: o.now })
      .where(and(eq(phoneCalls.id, (o.action.payload as PhoneCallPayload).phoneCallId), eq(phoneCalls.userId, o.userId), eq(phoneCalls.status, 'awaiting_approval')))
      .returning({ id: phoneCalls.id });
    cancelled = row?.id ?? null;
  }
  const [card] = await tx.select({ id: cards.id, bundleRef: cards.bundleRef }).from(cards).where(eq(cards.actionId, o.action.id)).limit(1);
  const bubbles = o.state === 'done' ? [] : await closePhoneCardBubbles(tx, o.userId, o.action.id);
  if (!card) return { envs: bubbles, version, cancelled };
  const ops: PatchOp[] = [
    { op: 'replace', path: '/status', value: o.state },
    { op: 'replace', path: '/statusText', value: o.statusText },
    { op: 'replace', path: '/version', value: version },
    ...(o.wipe ? wipeOps(card.bundleRef) : []),
  ];
  return { envs: [(await patchCardTx(tx, { userId: o.userId, cardId: card.id, ops })).env, ...bubbles], version, cancelled };
}

/** 지운 전화의 카드에 남으면 안 되는 칸. 실제 전화 카드는 상대·번호·출처도 비운다. */
function wipeOps(bundleRef: string): PatchOp[] {
  const rows: PatchOp = { op: 'replace', path: '/rows', value: [] };
  if (bundleRef !== PHONE_REAL_CALL_CARD_REF) return [rows];
  const blank = (path: string, value: string | null): PatchOp => ({ op: 'replace', path, value });
  return [rows, blank('/name', ''), blank('/number', ''), blank('/sourceTitle', null), blank('/sourceUrl', null), blank('/warning', null)];
}

export const PHONE_CARD_BODY = '실제로 전화가 가지 않아요. 내 앱에서 내가 받아요';
export const PHONE_APPROVE_LABEL = '연습 전화 걸기';
const PHONE_CARD_TTL_MS = 24 * HOUR;

/** 받은 전화에서 고른 대본을 두는 Redis 열쇠. api 가 쓰고 음성 에이전트가 읽는다. */
export const phoneScriptKey = (phoneCallId: string) => `pickle:phone-script:${phoneCallId}`;

export interface PhoneCardValues {
  label: string;
  purpose: string;
  terms: PhoneTerms;
  disclose: string[];
  secrets?: ReadonlyArray<Pick<PhoneSecret, 'label'>>;
}

export function phoneCardRows(v: PhoneCardValues): PhoneCallCardState['rows'] {
  const { date, time, people, name } = v.terms;
  const terms = [phoneWhen(date, time), people && `${people}명`, name && `${name} 이름으로`].filter(Boolean).join(' · ');
  return [
    { label: '상대', value: v.label },
    { label: '용건', value: v.purpose },
    { label: '확정해도 되는 조건', value: terms || '없음' },
    { label: '알려 줄 것', value: v.disclose.join(' · ') || '없음' },
    ...phoneSecretRows(v.secrets),
  ];
}

/** 허락을 기다리는 전화의 `phone-call-card@2`. 트랜잭션 안에서 부르고 발행은 커밋 뒤. */
export async function insertPhoneCallCard(tx: DbExecutor, o: { userId: string; phoneCallId: string; values?: PhoneCardValues; rows?: PhoneCallCardState['rows']; approveLabel?: string; repeat?: ScheduleRule; now: Date; body?: string; phonebook?: { entryId: string; number: string; source: string }; phonebookId?: string }): Promise<Envelope[]> {
  const [action] = await tx
    .insert(pendingActions)
    .values({ userId: o.userId, kind: 'phone_call', payload: { phoneCallId: o.phoneCallId, ...(o.phonebook || o.phonebookId ? { phonebookId: o.phonebook?.entryId ?? o.phonebookId } : {}), ...(o.repeat ? { repeat: o.repeat } : {}) }, expiresAt: new Date(o.now.getTime() + PHONE_CARD_TTL_MS) })
    .returning({ id: pendingActions.id });
  const state: PhoneCallCardState = { actionId: action!.id, version: 0, phoneCallId: o.phoneCallId, title: PHONE_CARD_TITLE, body: o.body ?? PHONE_CARD_BODY, rows: o.rows ?? [...phoneCardRows(o.values!), ...(o.phonebook ? [{ label: '번호', value: formatPhoneNumber(o.phonebook.number) }, { label: '출처', value: o.phonebook.source }] : [])], approveLabel: o.approveLabel ?? PHONE_APPROVE_LABEL, status: 'open', statusText: null };
  return (await insertCard(tx, { userId: o.userId, actionId: action!.id, bundleRef: PHONE_CALL_CARD_REF, state })).envs;
}

/**
 * 허락을 기다리는 실제 전화의 `phone-call-card@3`(명세 14 §6.4). 내용은 전화 행에서 읽는다.
 * 트랜잭션 안에서 부르고 발행은 커밋 뒤. [warning] 은 걸기 전에 알릴 것.
 */
export async function insertRealPhoneCallCard(tx: DbExecutor, o: { userId: string; phoneCallId: string; now: Date; warning?: string | null; taskId?: string }): Promise<Envelope[]> {
  const [call] = await tx
    .select()
    .from(phoneCalls)
    .where(and(eq(phoneCalls.id, o.phoneCallId), eq(phoneCalls.userId, o.userId)))
    .limit(1);
  if (!call?.number) throw new Error('번호가 없는 전화에는 카드를 올릴 수 없다');
  const [action] = await tx
    .insert(pendingActions)
    .values({ userId: o.userId, kind: 'phone_call', taskId: o.taskId ?? null, payload: { phoneCallId: call.id, ...(call.phonebookEntryId ? { phonebookId: call.phonebookEntryId } : {}) }, expiresAt: new Date(o.now.getTime() + PHONE_CARD_TTL_MS) })
    .returning({ id: pendingActions.id });
  const when = isPhoneNight(o.now) ? 'morning' : 'now';
  const web = call.numberSource === 'web' && call.sourceUrl !== null;
  const refused = !!call.numberHash && (await inboundRefused(tx, o.userId, call.numberHash));
  // 저장한 번호가 없으면 켠 채로 보이지 않는다. 켜 두면 「걸기」가 막힌다.
  const [mine] = call.shareNumber ? await tx.select({ userId: userPhone.userId }).from(userPhone).where(eq(userPhone.userId, o.userId)).limit(1) : [];
  const state: PhoneRealCallCardState = {
    actionId: action!.id,
    version: 0,
    title: REAL_PHONE_CARD_TITLE,
    phoneCallId: call.id,
    name: call.label,
    number: formatPhoneNumber(call.number),
    sourceTitle: web ? (call.sourceTitle ?? call.sourceUrl) : call.numberSource === 'phonebook' ? call.sourceTitle : null,
    sourceUrl: web ? call.sourceUrl : null,
    rows: realPhoneRows({ kind: call.kind, purpose: call.purpose, terms: call.terms, existing: call.existing, disclose: call.disclose, leaveNumber: call.leaveNumber, secrets: call.secrets }),
    warning: [refused ? '전에 걸려 온 전화에서 다시 걸지 말라고 했어요.' : null, o.warning].filter(Boolean).join(' ') || null,
    when,
    approveLabel: PHONE_APPROVE_LABELS[when],
    status: 'open',
    statusText: null,
    shareDefault: mine !== undefined,
    shareHint: isBookingKind(call.kind) ? PHONE_SHARE_OFF_HINT : null,
  };
  return (await insertCard(tx, { userId: o.userId, actionId: action!.id, bundleRef: PHONE_REAL_CALL_CARD_REF, state })).envs;
}

/**
 * 주인 질문의 `phone-question-card@1`. 카드의 주인 칸을 채우려고 닫힌(`done`) 확인 행을 함께 만든다.
 * payload 에 `phoneCallId` 를 두지 않아 [lockPhoneAction] 은 이 행을 보지 않는다.
 */
export async function insertPhoneQuestionCard(tx: DbExecutor, o: { userId: string; phoneCallId: string; questionId: string; question: string; proposed?: PhoneTerms; real?: { name: string; answerBy: string } }): Promise<Envelope[]> {
  const [action] = await tx
    .insert(pendingActions)
    .values({ userId: o.userId, kind: 'phone_call', state: 'done', payload: { phoneQuestionId: o.questionId, ...(o.proposed ? { proposed: o.proposed } : {}) } })
    .returning({ id: pendingActions.id });
  const state: PhoneQuestionCardState = { phoneCallId: o.phoneCallId, questionId: o.questionId, question: o.question, status: 'open', doneText: null, ...(o.real ? { name: o.real.name, answerBy: o.real.answerBy, agree: !!o.proposed } : {}) };
  return (await insertCard(tx, { userId: o.userId, actionId: action!.id, bundleRef: o.real ? PHONE_REAL_QUESTION_CARD_REF : PHONE_QUESTION_CARD_REF, state })).envs;
}

export async function patchPhoneQuestionCard(tx: DbExecutor, o: { userId: string; questionId: string; ops: PatchOp[] }): Promise<Envelope[]> {
  const [card] = await tx
    .select({ id: cards.id })
    .from(cards)
    .innerJoin(pendingActions, eq(cards.actionId, pendingActions.id))
    .where(and(eq(pendingActions.userId, o.userId), sql`${pendingActions.payload}->>'phoneQuestionId' = ${o.questionId}`))
    .limit(1);
  if (!card) return [];
  return [(await patchCardTx(tx, { userId: o.userId, cardId: card.id, ops: o.ops })).env];
}

/** 질문에 답을 적고 카드를 닫는다. [delivered] 가 아니면 상대에게 간 것처럼 보이지 않게 한다. 트랜잭션 안에서 부르고 발행은 커밋 뒤. */
export async function answerPhoneQuestion(tx: DbExecutor, o: { userId: string; questionId: string; text: string; own?: string; at: Date; delivered: boolean }): Promise<Envelope[]> {
  // [own] 은 주인이 적은 말. 한국어로 옮겨 전한 답은 둘 다 보인다.
  const mine = o.own && o.own !== o.text ? `내 답: ${o.own}\n통화에서 할 말: ${o.text}` : `내 답: ${o.text}`;
  await tx.update(phoneQuestions).set({ status: 'answered', answer: o.text, answeredAt: o.at }).where(eq(phoneQuestions.id, o.questionId));
  // 말한 뒤의 알림에 주인이 적은 말도 보인다.
  if (o.own && o.own !== o.text) {
    await tx
      .update(pendingActions)
      .set({ payload: sql`${pendingActions.payload} || ${JSON.stringify({ own: o.own })}::jsonb` })
      .where(and(eq(pendingActions.userId, o.userId), sql`${pendingActions.payload}->>'phoneQuestionId' = ${o.questionId}`));
  }
  const ops: PatchOp[] = [
    { op: 'replace', path: '/status', value: o.delivered ? 'answered' : 'expired' },
    { op: 'replace', path: '/doneText', value: `${o.delivered ? '답했어요' : '상대에게 전하지 못했어요'}\n${mine}` },
  ];
  return patchPhoneQuestionCard(tx, { userId: o.userId, questionId: o.questionId, ops });
}

/**
 * 같은 상대·용건의 열린 전화 카드를 닫는다: 둘이 남으면 두 번 걸린다. 새 카드를 만들기 전에 부른다.
 * [previous] 는 마지막으로 닫은 전화의 행.
 */
export async function closeSamePhoneCards(
  tx: DbExecutor,
  o: { userId: string; phone: Pick<typeof phoneCalls.$inferSelect, 'practice' | 'number' | 'label' | 'purpose'>; now: Date },
): Promise<{ envs: Envelope[]; previous: typeof phoneCalls.$inferSelect | null }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`pickle:phone:${o.userId}`}))`);
  const same = await tx
    .select()
    .from(phoneCalls)
    .where(
      and(
        eq(phoneCalls.userId, o.userId),
        eq(phoneCalls.practice, o.phone.practice),
        eq(phoneCalls.status, 'awaiting_approval'),
        o.phone.number ? eq(phoneCalls.number, o.phone.number) : eq(phoneCalls.label, o.phone.label),
        eq(phoneCalls.purpose, o.phone.purpose),
        isNull(phoneCalls.deletedAt),
      ),
    )
    .orderBy(asc(phoneCalls.createdAt));
  const envs: Envelope[] = [];
  let previous: typeof phoneCalls.$inferSelect | null = null;
  for (const old of same) {
    const action = await lockPhoneAction(tx, o.userId, old.id);
    if (action?.state !== 'open') continue;
    envs.push(...(await closePhoneAction(tx, { userId: o.userId, action, state: 'dismissed', statusText: '새 카드로 바꿨어요', now: o.now })).envs);
    previous = old;
  }
  return { envs, previous };
}

/** 그 번호에 새로 걸 때: 끝난 전화에 남은 물음은 더 쓰지 않는다. */
export async function expireEarlierPhoneQuestions(tx: DbExecutor, o: { userId: string; number: string }): Promise<Envelope[]> {
  const ended = await tx
    .select({ id: phoneCalls.id })
    .from(phoneCalls)
    .innerJoin(phoneQuestions, eq(phoneQuestions.phoneCallId, phoneCalls.id))
    .where(and(eq(phoneCalls.userId, o.userId), eq(phoneCalls.practice, false), eq(phoneCalls.number, o.number), eq(phoneQuestions.status, 'open'), inArray(phoneCalls.status, ['completed', 'no_answer', 'declined', 'failed', 'cancelled'])));
  const envs: Envelope[] = [];
  for (const id of new Set(ended.map((r) => r.id))) envs.push(...(await expirePhoneQuestions(tx, { userId: o.userId, phoneCallId: id })).envs);
  return envs;
}

/**
 * 실제 전화가 끝났을 때: 아직 답을 기다리는 시간이 남은 질문 카드를 늦은 답 상태로 바꾼다(남은 초를 지난 것으로). 질문은 열어 둔다.
 * 트랜잭션 안에서 부르고 발행은 커밋 뒤.
 */
export async function closePhoneAnswerWindow(tx: DbExecutor, o: { userId: string; phoneCallId: string; now: Date }): Promise<Envelope[]> {
  const rows = await tx
    .select({ id: phoneQuestions.id })
    .from(phoneQuestions)
    .where(and(eq(phoneQuestions.phoneCallId, o.phoneCallId), eq(phoneQuestions.status, 'open'), gt(phoneQuestions.createdAt, new Date(o.now.getTime() - REAL_PHONE_LIMITS.ownerAnswerMs))));
  // 앱의 시계는 1초마다 오른다. 1초 앞선 시각이어야 바로 지난 것으로 보인다.
  const ops: PatchOp[] = [{ op: 'add', path: '/answerBy', value: new Date(o.now.getTime() - 1000).toISOString() }];
  const envs: Envelope[] = [];
  for (const { id } of rows) envs.push(...(await patchPhoneQuestionCard(tx, { userId: o.userId, questionId: id, ops })));
  return envs;
}

export const PHONE_QUESTION_CLOSED_TEXT = '답하기 전에 전화가 끝났어요';

/**
 * 답을 받지 못한 채 지나간 질문: 행을 `expired` 로 두고 카드를 닫는다(답 칸과 「내 허락이 필요해요」 배지가 풀린다).
 * 통화가 끝나는 길과 60초 시한이 모두 부른다. 트랜잭션 안에서 부르고 발행은 커밋 뒤.
 */
export async function expirePhoneQuestions(tx: DbExecutor, o: { userId: string; phoneCallId: string }): Promise<{ expired: number; envs: Envelope[] }> {
  const rows = await tx
    .update(phoneQuestions)
    .set({ status: 'expired' })
    .where(and(eq(phoneQuestions.phoneCallId, o.phoneCallId), eq(phoneQuestions.status, 'open')))
    .returning({ id: phoneQuestions.id });
  const ops: PatchOp[] = [
    { op: 'replace', path: '/status', value: 'expired' },
    { op: 'replace', path: '/doneText', value: PHONE_QUESTION_CLOSED_TEXT },
  ];
  const envs: Envelope[] = [];
  for (const { id } of rows) envs.push(...(await patchPhoneQuestionCard(tx, { userId: o.userId, questionId: id, ops })));
  return { expired: rows.length, envs };
}

const DISCLOSE_MAX = 5;
const DISCLOSE_ITEM_MAX = 40;

/** 이 전화에 답을 넣은 동안 켜 두는 키. 음성 에이전트는 시한이 지나도 켜져 있으면 잠깐 더 기다린다. */
export const phoneAnsweringKey = (phoneCallId: string): string => `pickle:phone:answering:${phoneCallId}`;

const CLOCK = /(?:(?:오전|오후|아침|점심|저녁|밤|낮)\s*)?(?:\d{1,2}\s*시(?!간)(?:\s*(?:\d{1,2}\s*분|반))?|\d{1,2}:\d{2})(?:\s*(?:에|쯤))?/g;
const withoutClock = (purpose: string): string => purpose.replace(CLOCK, ' ').replace(/\s+/g, ' ').trim() || purpose;

type PhoneRow = typeof phoneCalls.$inferSelect;

/** 같은 상대의 전화를 다시 만들 때 앞의 전화에서 이어받는 칼럼. 칼럼이 늘면 여기서 정해야 타입 검사가 지난다. */
const CARRIED = {
  userId: true, practice: true, contactId: true, phonebookEntryId: true, kind: true, label: true, purpose: true, existing: true, terms: true,
  disclose: true, secrets: true, shareNumber: true, leaveNumber: true, number: true, numberSource: true, sourceUrl: true, sourceTitle: true, numberHash: true,
  id: false, callId: false, fromCallId: false, scheduledAt: false, nightOk: false, sharedNumberHash: false, dialedAt: false, connectedSeconds: false,
  status: false, outcome: false, result: false, title: false, archivedAt: false, deletedAt: false, createdAt: false, queuedAt: false, calledAt: false,
  answeredAt: false, endedAt: false,
} as const satisfies Record<keyof PhoneRow, boolean>;
type CarriedColumn = { [K in keyof PhoneRow]: (typeof CARRIED)[K] extends true ? K : never }[keyof PhoneRow];

/** [from] 에서 이어받는 값. 누른 비밀 항목은 다시 누르게 식별자와 이름만 남긴다. */
export function carriedPhone(from: PhoneRow): Pick<PhoneRow, CarriedColumn> {
  const kept = Object.fromEntries((Object.keys(CARRIED) as Array<keyof PhoneRow>).filter((k) => CARRIED[k]).map((k) => [k, from[k]])) as Pick<PhoneRow, CarriedColumn>;
  return { ...kept, secrets: from.secrets.map(({ id, label }) => ({ id, label })) };
}

/**
 * 실제 전화의 답을 반영한 새 확인 카드를 올린다. 걸지 않는다(명세 14 §8.5). [proposed] 는 답이 동의한 조건이고,
 * 없으면 답의 글을 번호를 가려 알려 줄 것에 붙인다. 걸 수 있는 번호인지는 부르는 쪽이 본다.
 */
export async function insertPhoneRedial(
  tx: DbExecutor,
  o: { userId: string; phone: typeof phoneCalls.$inferSelect; answer?: string; proposed?: PhoneTerms; warning?: string; at: Date },
): Promise<{ phoneCallId: string; envs: Envelope[] }> {
  const { phone } = o;
  // 앞의 답으로 올린 카드가 있으면 그 값에 이번 답을 얹는다.
  const closed = await closeSamePhoneCards(tx, { userId: o.userId, phone: { ...phone, practice: false }, now: o.at });
  const base = closed.previous ?? phone;
  const disclose = base.disclose as string[];
  const answer = o.answer ?? '';
  const added = [...maskNumberLike(answer)].slice(0, DISCLOSE_ITEM_MAX).join('');
  const carried = !!answer && !o.proposed && !asksForSecret(answer) && !isSecretFact(answer);
  const changed = !!o.proposed && JSON.stringify(o.proposed) !== JSON.stringify(base.terms);
  // 바뀐 조건에는 앞의 시각이 든 옮긴 용건을 잇지 않는다. 통화에서는 용건을 그때 옮긴다.
  const renewed = { ...(o.proposed ?? base.terms) } as PhoneTerms;
  delete renewed.spoken;
  const [again] = await tx
    .insert(phoneCalls)
    .values({
      ...carriedPhone(phone),
      userId: o.userId,
      // 답으로 시각이 바뀌면 용건에 적힌 앞의 시각은 뺀다.
      purpose: changed ? withoutClock(phone.purpose) : phone.purpose,
      terms: changed ? renewed : base.terms,
      disclose: carried ? [...disclose, added].slice(-DISCLOSE_MAX) : disclose,
      secrets: base.secrets.map(({ id, label }) => ({ id, label })),
      status: 'awaiting_approval',
      createdAt: o.at,
    })
    .returning({ id: phoneCalls.id });
  return { phoneCallId: again!.id, envs: [...closed.envs, ...(await insertRealPhoneCallCard(tx, { userId: o.userId, phoneCallId: again!.id, now: o.at, warning: o.warning }))] };
}

/** 「걸기」를 누를 수 있는 전화 카드가 있는가. */
export async function hasOpenPhoneCard(db: DbExecutor, userId: string): Promise<boolean> {
  const rows = await db
    .select({ id: phoneCalls.id })
    .from(phoneCalls)
    .where(and(eq(phoneCalls.userId, userId), eq(phoneCalls.status, 'awaiting_approval'), isNull(phoneCalls.deletedAt)))
    .limit(1);
  return rows.length > 0;
}

/** 주인이 다른 말로 적은 답의 원문. 없으면 null. */
export async function phoneAnswerOwnWords(db: DbExecutor, o: { userId: string; questionId: string }): Promise<string | null> {
  const [row] = await db
    .select({ own: sql<string | null>`${pendingActions.payload}->>'own'` })
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, o.userId), sql`${pendingActions.payload}->>'phoneQuestionId' = ${o.questionId}`))
    .limit(1);
  return row?.own ?? null;
}
