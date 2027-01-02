// 먼저 말하기의 제안: 적기(확인 커서와 한 트랜잭션), 채팅에 올리기와 폰 알림, 닫기(명세 22 §4·§9·§10).
import { createHash } from 'node:crypto';
import { and, asc, eq, gte, inArray, isNull, lt, lte, ne, sql } from 'drizzle-orm';
import { isOff, muted, proactiveOf } from '@pickle/core/base/proactive.js';
import { logFailure } from '@pickle/agent';
import { CARD } from '@pickle/core/connect/reconnect.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { offerConnectCard } from '@pickle/core/connect/reconnect.js';
import { automationUsage, cards, pendingActions, schedules, suggestionSeen, users, type DbExecutor } from '@pickle/db';
import { insertCard, isSuspended, patchCardTx, postMessage, publishEnvelope, removeSchedule, type Envelope } from '@pickle/events';
import { DEFAULT_TIME_ZONE, instantOf, SUGGESTION_CARD_REF, wallTime, type PendingActionState, type SuggestionCardState } from '@pickle/protocol';
import { alreadyThere, propose } from '../connect/addEvent.js';
import { MASKED_NUMBER, outsideLine } from '@pickle/core/connect/mask.js';
import { openMailSource } from '../connect/sources.js';
import type { ProposedEvent } from '../connect/calendarCard.js';
import { calendarConnection, EXPIRED_TEXT } from '../connect/calendarRun.js';
import type { Errand, Found } from './judge.js';
import { DAILY_SUGGESTIONS, HELD_TTL_MS, SUGGESTION_TTL_MS } from './policy.js';

export const EVENT_TEXT = '메일에 약속이 있어요. 캘린더에 넣을까요?';
export const CONNECT_EVENT_TEXT = '메일에 약속이 있어요. 캘린더를 연결하면 넣어 드려요';
export const PUSH_TITLE = '확인해 볼 것이 있어요';
export const pushTitleOf = (n: number) => (n > 1 ? `확인해 볼 것 ${n}건` : PUSH_TITLE);
/** 일하는 모델의 이력에 남는 한 줄. */
export const RECORD = '[기록] 제안함';

export const replyAskText = (who: string, subject: string) => `「${who}」의 「${subject}」에 답장 초안을 써 둘까요?`;

const ERRAND_WORDS: Record<Errand, string> = { refund: '환불', booking: '예약', cancel: '해지', claim: '보상 청구', other: '' };
const errandWork = (errand: Errand) => (ERRAND_WORDS[errand] ? `${ERRAND_WORDS[errand]} 알아보기` : '알아보기');
export const errandAskText = (name: string, errand: Errand) => `${name} — ${ERRAND_WORDS[errand] ? `${ERRAND_WORDS[errand]} ` : ''}알아볼까요?`;
/** 「맡길게」를 누른 것이 남기는 내 말. 대상 이름은 넣지 않는다. */
export const delegateText = (errand: Errand) => `${errandWork(errand)} 맡길게`;
export const errandTitle = errandWork;

export const DRAFT_LABEL = '초안 써 줘';
export const REPLY_DRAFT_LABEL = '답장 초안';
export const DELEGATE_LABEL = '맡길게';
export const CLASH_LABEL = '옮겨 줘';
export const clashAskText = (month: number, day: number) => `${month}월 ${day}일 일정 둘이 겹쳐요. 하나를 옮길까요?`;

export interface ClashEvent {
  id: string;
  title: string;
  /** ISO 시각. */
  start: string;
  end: string;
}


const DAY = 86_400_000;
/** 이만큼 지나도 올리는 중이면 죽은 것이다. */
export const POSTING_MS = 60_000;
const PAYLOAD_KEEP_MS = 30 * DAY;
const SEEN_KEEP_MS = 90 * DAY;

export interface SuggestionPayload {
  type?: 'event' | 'reply' | 'errand' | 'clash';
  /** 보낸이 줄과 제목. 특정 대상 끄기가 본다. */
  from?: string;
  subject?: string;
  /** 하루 상한을 넘겨 아직 올리지 않았다. 아침 브리핑이나 다음 날 낸다. */
  held?: true;
  /** 일정 카드나 제안의 단추를 띄웠다. */
  card?: true;
  connectionId?: string;
  mailId?: string;
  thread?: string;
  /** 일정 카드의 출처 줄에 적는 보낸이(이름과 주소). */
  sender?: string;
  /** 답장 말풍선의 보낸이 이름. */
  who?: string;
  event?: ProposedEvent;
  /** 일정 제안인데 답도 필요한 메일이다. */
  reply?: boolean;
  errand?: Errand;
  /** 맡길 일의 대상 이름. */
  name?: string;
  /** 맡길 일로 만든 작업. */
  taskId?: string;
  /** 겹친 일정 둘. */
  events?: ClashEvent[];
  /** 채팅에 올렸거나 아침 브리핑에 실어 보여 줬다. */
  posted?: true;
  /** 아침 브리핑에 실었다. */
  briefed?: true;
  /** 올리는 중이면 잡은 때(ms). */
  posting?: number;
}

const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const addressOf = (from: string) => (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();

/** 같은 대상: 같은 메일 대화, 또는 같은 사람이 보낸 같은 때의 약속. 모델이 쓴 이름은 부를 때마다 달라 보지 않는다. 다시 연결하면 바뀌는 연결 id 는 넣지 않는다. */
const targetsOf = (f: Found) => [hash(`mail:${f.mail.thread}`), ...(f.kind === 'event' ? [hash(`event:${addressOf(f.mail.from)}:${f.event.start}`)] : [])];

const LONG_NUMBER = /\d(?:[\s-]?\d){6,}/g;
export const senderName = (from: string): string => /^\s*"?(.*?)"?\s*<[^<>]*>\s*$/.exec(from)?.[1] || from;
const shown = (text: string, max: number) => outsideLine(text.replace(LONG_NUMBER, MASKED_NUMBER), max);

function payloadOf(connectionId: string, f: Found): SuggestionPayload {
  const base = { connectionId, mailId: f.mail.id, thread: f.mail.thread, sender: outsideLine(f.mail.from, 60), from: outsideLine(f.mail.from, 120), subject: shown(f.mail.subject, 100) };
  const who = shown(senderName(f.mail.from), 40);
  if (f.kind === 'event') return { ...base, type: 'event', event: f.event, ...(f.reply ? { reply: true, who } : {}) };
  if (f.kind === 'reply') return { ...base, type: 'reply', who };
  return { ...base, type: 'errand', errand: f.errand, name: f.name };
}

/** 제안이 속한 갈래. */
export const suggestionKind = (p: SuggestionPayload) => (p.type === 'clash' ? 'calendar' : 'mail');

const dayStart = (now: Date, timeZone: string) => instantOf(new Date(`${wallTime(now, timeZone).toISOString().slice(0, 10)}T00:00:00Z`), timeZone);

/** 오늘 말한(말할) 제안의 수. 상한을 넘겨 둔 것은 세지 않는다. */
async function saidToday(db: DbExecutor, userId: string, today: Date): Promise<number> {
  const [said] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'suggestion'), gte(pendingActions.createdAt, today), sql`NOT ${pendingActions.payload} ? 'held'`));
  return said!.n;
}

interface Fresh {
  /** 같은 대상 기록. 하나라도 있으면 다시 제안하지 않는다. */
  targets: string[];
  muted: { from?: string; titles: string[] };
  payload: SuggestionPayload;
}

/** 같은 대상과 끈 것을 거르고 적는다. 하루 상한을 넘은 것은 올리지 않고 둔다. */
async function save(tx: DbExecutor, o: { userId: string; timeZone: string; now: Date }, kind: 'mail' | 'calendar', items: readonly Fresh[]): Promise<void> {
  if (items.length === 0) return;
  // 한 사용자의 연결 여럿이 함께 돌아도 상한을 넘지 않게 사용자 행을 잠근다.
  await tx.select({ id: users.id }).from(users).where(eq(users.id, o.userId)).for('update');
  const proactive = await proactiveOf(tx, o.userId);
  if (isOff(proactive, kind)) return;
  let left = DAILY_SUGGESTIONS - (await saidToday(tx, o.userId, dayStart(o.now, o.timeZone)));
  for (const item of items) {
    if (muted(proactive.mutes, item.muted)) continue;
    const [seen] = await tx
      .select({ hash: suggestionSeen.targetHash })
      .from(suggestionSeen)
      .where(and(eq(suggestionSeen.userId, o.userId), sql`${suggestionSeen.targetHash} IN ${item.targets}`))
      .limit(1);
    if (seen) continue;
    await tx.insert(suggestionSeen).values(item.targets.map((targetHash) => ({ userId: o.userId, targetHash, createdAt: o.now }))).onConflictDoNothing();
    const held = left <= 0;
    const payload: SuggestionPayload = { ...item.payload, ...(held ? { held: true as const } : {}) };
    await tx.insert(pendingActions).values({ userId: o.userId, kind: 'suggestion', payload, createdAt: o.now, expiresAt: new Date(o.now.getTime() + (held ? HELD_TTL_MS : SUGGESTION_TTL_MS)) });
    left -= 1;
  }
}

export const saveSuggestions = (tx: DbExecutor, o: { userId: string; connectionId: string; found: readonly Found[]; timeZone: string; now: Date }): Promise<void> =>
  save(
    tx,
    o,
    'mail',
    o.found.map((f) => ({
      targets: targetsOf(f),
      muted: { from: f.mail.from, titles: [f.mail.subject, ...(f.kind === 'event' ? [f.event.title] : f.kind === 'errand' ? [f.name] : [])] },
      payload: payloadOf(o.connectionId, f),
    })),
  );

export interface Clash {
  events: [ClashEvent, ClashEvent];
  /** 이 확인에서 새로 생기거나 바뀐 일정의 id. 닫힌 뒤 같은 일정은 다시 제안하지 않는다. */
  changed: string[];
}

export const saveClashes = (tx: DbExecutor, o: { userId: string; connectionId: string; clashes: readonly Clash[]; timeZone: string; now: Date }): Promise<void> =>
  save(
    tx,
    o,
    'calendar',
    o.clashes.map((c) => ({
      targets: c.changed.map((id) => hash(`clash:${id}`)),
      muted: { titles: c.events.map((e) => e.title) },
      payload: { type: 'clash', connectionId: o.connectionId, events: c.events },
    })),
  );

const bubble = (deps: FeatureDeps, userId: string, id: string, text: string) =>
  postMessage(deps.db, deps.redis, { userId, role: 'pickle', kind: 'text', body: { text, external: true, record: RECORD }, clientId: `suggestion:${id}` });

/** 제안의 단추 카드. 누르면 `/v1/actions` 로 온다. */
async function buttons(deps: FeatureDeps, userId: string, id: string, approveLabel: string, canDismiss: boolean): Promise<void> {
  const state: SuggestionCardState = { actionId: id, version: 0, approveLabel, canDismiss, status: 'open', statusText: null };
  const envs = await deps.db.transaction(async (tx) => {
    const [had] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, id)).limit(1);
    return had ? [] : (await insertCard(tx, { userId, actionId: id, bundleRef: SUGGESTION_CARD_REF, state })).envs;
  });
  for (const env of envs) await publishEnvelope(deps.redis, userId, env);
  // 단추가 뜬 것은 브리핑에 다시 싣지 않는다.
  await deps.db.update(pendingActions).set({ payload: sql`${pendingActions.payload} || '{"card": true}'::jsonb` }).where(eq(pendingActions.id, id));
}

/** 말풍선과 카드를 올린다. 이미 캘린더에 있는 약속이면 닫고 false. */
export async function postSuggestion(deps: FeatureDeps, userId: string, id: string, payload: SuggestionPayload): Promise<boolean> {
  if (payload.type === 'reply') {
    await bubble(deps, userId, id, replyAskText(payload.who!, outsideLine(payload.subject!, 60)));
    await buttons(deps, userId, id, DRAFT_LABEL, true);
    return true;
  }
  if (payload.type === 'errand') {
    await bubble(deps, userId, id, errandAskText(payload.name!, payload.errand!));
    await buttons(deps, userId, id, DELEGATE_LABEL, true);
    return true;
  }
  const [u] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
  const timeZone = u?.timezone ?? DEFAULT_TIME_ZONE;
  if (payload.type === 'clash') {
    // 겹치기 시작하는 때의 날짜.
    const from = wallTime(new Date(Math.max(...payload.events!.map((e) => Date.parse(e.start)))), timeZone);
    await bubble(deps, userId, id, clashAskText(from.getUTCMonth() + 1, from.getUTCDate()));
    await buttons(deps, userId, id, CLASH_LABEL, true);
    return true;
  }
  const event = payload.event!;
  const calendar = await calendarConnection(deps, userId);
  // 올리다 죽어 다시 올릴 때는 만든 카드를 또 만들지 않는다.
  const [proposed] = await deps.db.select({ id: pendingActions.id }).from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'calendar_add'), sql`${pendingActions.payload}->>'suggestionId' = ${id}`)).limit(1);
  if (calendar && !proposed && (await alreadyThere(deps, userId, calendar, event, timeZone, null))) {
    if (!payload.reply) {
      await deps.db.update(pendingActions).set({ state: 'dismissed' }).where(eq(pendingActions.id, id));
      return false;
    }
    // 일정은 이미 있고 답만 남았다.
    const rest: SuggestionPayload = { ...payload, type: 'reply' };
    await deps.db.update(pendingActions).set({ payload: rest }).where(eq(pendingActions.id, id));
    return postSuggestion(deps, userId, id, rest);
  }
  const { message } = await bubble(deps, userId, id, calendar ? EVENT_TEXT : CONNECT_EVENT_TEXT);
  if (!calendar) await offerConnectCard(deps, { userId, messageId: message.id, provider: 'google', card: CARD.google });
  // 바로 하는 말(`direct`)이 없어 「허용」 설정이어도 카드다.
  else if (proposed || (await propose(deps, { userId, event, timeZone, sender: payload.sender!, phone: false, suggestionId: id })).result === 'shown') {
    await deps.db.update(pendingActions).set({ payload: sql`${pendingActions.payload} || '{"card": true}'::jsonb` }).where(eq(pendingActions.id, id));
  }
  if (payload.reply) await buttons(deps, userId, id, REPLY_DRAFT_LABEL, false);
  return true;
}

/** [from] 상태의 제안을 [state] 로 옮기고 단추 카드를 고친다. 옮겼으면 true. */
export async function moveSuggestion(deps: Pick<FeatureDeps, 'db' | 'redis'>, userId: string, id: string, from: PendingActionState[], state: PendingActionState, statusText: string | null): Promise<boolean> {
  const done = await deps.db.transaction(async (tx) => {
    const [a] = await tx.select().from(pendingActions).where(and(eq(pendingActions.id, id), eq(pendingActions.userId, userId), eq(pendingActions.kind, 'suggestion'))).for('update');
    if (!a || !from.includes(a.state)) return null;
    const version = a.version + 1;
    await tx.update(pendingActions).set({ state, version }).where(eq(pendingActions.id, id));
    const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, id)).limit(1);
    const envs: Envelope[] = card
      ? [(await patchCardTx(tx, { userId, cardId: card.id, ops: [{ op: 'replace', path: '/status', value: state }, { op: 'replace', path: '/statusText', value: statusText }, { op: 'replace', path: '/version', value: version }] })).env]
      : [];
    return envs;
  });
  for (const env of done ?? []) await publishEnvelope(deps.redis, userId, env);
  return done !== null;
}

/** 아직 올리지 않은 제안을 올리고 폰 알림은 하나만 보낸다. */
export async function postSuggestions(deps: FeatureDeps, userId: string, o: { createdBefore?: Date; deadlines?: string[] } = {}): Promise<void> {
  if (await isSuspended(deps.db, userId)) return;
  const now = deps.now().getTime();
  // 잡아 둔 채 오래된 것은 올리다 죽은 것이라 다시 잡는다.
  const open = and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'suggestion'), eq(pendingActions.state, 'open'), sql`NOT ${pendingActions.payload} ? 'posted' AND NOT ${pendingActions.payload} ? 'held' AND coalesce((${pendingActions.payload}->>'posting')::bigint, 0) <= ${now - POSTING_MS}`);
  // 먼저 잡아 같은 것을 두 번 올리지 않는다.
  const claimed = await deps.db
    .update(pendingActions)
    .set({ payload: sql`${pendingActions.payload} || jsonb_build_object('posting', ${now}::bigint)` })
    .where(and(open, o.createdBefore ? lte(pendingActions.createdAt, o.createdBefore) : undefined))
    .returning({ id: pendingActions.id, payload: pendingActions.payload, createdAt: pendingActions.createdAt });
  const posted: string[] = [];
  for (const { id, payload } of claimed.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    try {
      // 줄에 든 사이에 껐으면 올리지 않는다.
      if (isOff(await proactiveOf(deps.db, userId), suggestionKind(payload as SuggestionPayload))) await deps.db.update(pendingActions).set({ state: 'dismissed' }).where(eq(pendingActions.id, id));
      else if (await postSuggestion(deps, userId, id, payload as SuggestionPayload)) {
        await deps.db.update(pendingActions).set({ payload: sql`(${pendingActions.payload} - 'posting') || '{"posted": true}'::jsonb` }).where(eq(pendingActions.id, id));
        posted.push(id);
      }
    } catch (e) {
      logFailure('suggestion_post_failed', { suggestionId: id }, e);
      await deps.db.update(pendingActions).set({ payload: sql`${pendingActions.payload} - 'posting'` }).where(eq(pendingActions.id, id));
    }
  }
  // 한 번의 확인에 폰 알림은 하나다. 제안이 없고 마감만 찾았으면 예약 알림으로 보낸다.
  const also = o.deadlines ?? [];
  if (posted.length > 0) await deps.push.sendNotice?.(userId, { type: 'suggestion', title: pushTitleOf(posted.length + also.length), refs: posted.join(',') });
  else if (also.length > 0) await deps.push.sendNotice?.(userId, { type: 'schedule', scheduleId: also[0]!, title: pushTitleOf(also.length) });
}

/** 아침 브리핑이 꺼진 사람의 상한을 넘긴 제안은 다음 날의 상한 안에서 낸다. */
export async function releaseHeld(deps: FeatureDeps): Promise<void> {
  const now = deps.now();
  const held = and(eq(pendingActions.kind, 'suggestion'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload} ? 'held'`);
  const waiting = await deps.db
    .selectDistinct({ userId: pendingActions.userId, timezone: users.timezone })
    .from(pendingActions)
    .innerJoin(users, eq(users.id, pendingActions.userId))
    .leftJoin(schedules, and(eq(schedules.userId, users.id), eq(schedules.kind, 'briefing'), eq(schedules.state, 'on'), isNull(schedules.deletedAt)))
    .where(and(held, isNull(schedules.id)));
  for (const { userId, timezone } of waiting) {
    const today = dayStart(now, timezone);
    const released = await deps.db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      const left = DAILY_SUGGESTIONS - (await saidToday(tx, userId, today));
      if (left <= 0) return 0;
      const rows = await tx.select({ id: pendingActions.id }).from(pendingActions).where(and(held, eq(pendingActions.userId, userId), lt(pendingActions.createdAt, today))).orderBy(asc(pendingActions.createdAt)).limit(left);
      for (const { id } of rows) {
        await tx.update(pendingActions).set({ payload: sql`${pendingActions.payload} - 'held'`, createdAt: now, expiresAt: new Date(now.getTime() + SUGGESTION_TTL_MS) }).where(eq(pendingActions.id, id));
      }
      return rows.length;
    });
    if (released > 0) await postSuggestions(deps, userId);
  }
}

/** 때가 지난 제안을 닫고, 닫힌 지 30일 된 것의 내용과 90일 지난 대상 기록을 비운다. */
export async function retireSuggestions(deps: FeatureDeps): Promise<void> {
  const now = deps.now().getTime();
  const mine = eq(pendingActions.kind, 'suggestion');
  const old = await deps.db.select({ id: pendingActions.id, userId: pendingActions.userId }).from(pendingActions).where(and(mine, inArray(pendingActions.state, ['open']), lte(pendingActions.expiresAt, new Date(now))));
  for (const a of old) await moveSuggestion(deps, a.userId, a.id, ['open'], 'expired', EXPIRED_TEXT);
  await deps.db
    .update(pendingActions)
    .set({ payload: {} })
    .where(and(mine, ne(pendingActions.state, 'open'), lt(pendingActions.expiresAt, new Date(now - PAYLOAD_KEEP_MS)), sql`${pendingActions.payload} <> '{}'::jsonb`));
  await deps.db.delete(suggestionSeen).where(lt(suggestionSeen.createdAt, new Date(now - SEEN_KEEP_MS)));
  // 자동화를 끈 배포에서는 자동화의 정리가 돌지 않는다.
  await deps.db.delete(automationUsage).where(and(sql`${automationUsage.kind} IN ('suggest_mail', 'suggest_judge')`, lt(automationUsage.day, new Date(now - PAYLOAD_KEEP_MS).toISOString().slice(0, 10))));
}

/** 그 메일 대화에 사용자가 답장했으면 열린 제안을 닫고 마감 알림을 거둔다(명세 22 §4). */
export async function closeReplied(deps: FeatureDeps, o: { userId: string; connectionId: string }): Promise<void> {
  const open = await deps.db
    .select()
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, o.userId), eq(pendingActions.kind, 'suggestion'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload}->>'connectionId' = ${o.connectionId}`));
  // 메일에서 잡은 마감의 키는 `mail:{대화}` 다.
  const prefix = 'mail:';
  const ringing = await deps.db
    .select({ id: schedules.id, target: schedules.target, createdAt: schedules.createdAt })
    .from(schedules)
    .where(and(eq(schedules.userId, o.userId), isNull(schedules.deletedAt), inArray(schedules.state, ['on', 'paused']), sql`${schedules.target}->>'origin' = 'deadline' AND ${schedules.target}->>'connectionId' = ${o.connectionId} AND starts_with(${schedules.target}->>'key', ${prefix})`));
  if (open.length === 0 && ringing.length === 0) return;
  let source: Awaited<ReturnType<typeof openMailSource>> | undefined;
  try {
    const mail = (source = await openMailSource(deps, { ...o, context: '먼저 말하기 답장 확인' }));
    // 그 메일보다 뒤에 보낸 것이 답장이다. 올리기 전에 답한 것도 닫는다.
    const replied = async (thread: string, after: () => Promise<Date | undefined>): Promise<boolean> => {
      const ids = await mail.list({ box: 'sent', thread, limit: 5 });
      if (ids.length === 0) return false;
      const at = await after();
      return !!at && (await mail.summaries(ids)).some((m) => m.fromMe && m.date > at);
    };
    for (const a of open) {
      const { thread, mailId } = a.payload as SuggestionPayload;
      if (!thread || !mailId) continue;
      if (await replied(thread, async () => (await mail.summaries([mailId]))[0]?.date)) await moveSuggestion(deps, o.userId, a.id, ['open'], 'dismissed', '답장한 메일이에요');
    }
    for (const s of ringing) {
      const { key, mailAt } = s.target as { key: string; mailAt?: string };
      if (await replied(key.slice(prefix.length), async () => (mailAt ? new Date(mailAt) : s.createdAt))) await removeSchedule(deps.db, deps.redis, { userId: o.userId, id: s.id }, deps.now());
    }
  } catch (e) {
    logFailure('proactive_reply_check_failed', { connectionId: o.connectionId }, e);
  } finally {
    await source?.close().catch((e: unknown) => logFailure('proactive_reply_close_failed', { connectionId: o.connectionId }, e));
  }
}

/** 옮기거나 지워 더는 겹치지 않는 일정의 제안을 닫는다. [changed] 는 이 확인에서 바뀐 일정이다. */
export async function closeResolved(deps: FeatureDeps, o: { userId: string; connectionId: string; changed: ReadonlyArray<{ id: string; start: Date | null; end: Date | null; cancelled: boolean; declined: boolean }> }): Promise<void> {
  if (o.changed.length === 0) return;
  const open = await deps.db
    .select({ id: pendingActions.id, payload: pendingActions.payload })
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, o.userId), eq(pendingActions.kind, 'suggestion'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload}->>'type' = 'clash' AND ${pendingActions.payload}->>'connectionId' = ${o.connectionId}`));
  const now = new Map(o.changed.map((e) => [e.id, e]));
  for (const a of open) {
    const [x, y] = (a.payload as SuggestionPayload).events!.map((e) => {
      const got = now.get(e.id);
      if (!got) return { start: Date.parse(e.start), end: Date.parse(e.end) };
      return got.cancelled || got.declined || !got.start || !got.end ? null : { start: got.start.getTime(), end: got.end.getTime() };
    });
    if (x && y && x.start < y.end && y.start < x.end) continue;
    await moveSuggestion(deps, o.userId, a.id, ['open'], 'dismissed', '이제 겹치지 않아요');
  }
}
