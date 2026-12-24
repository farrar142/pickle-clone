// 피클이 채팅에서 권하는 자동화(명세 06 §4). 카드 하나를 띄우고, 받으면 예약을 만든다. 지금 권하는 것은 아침 브리핑 하나다.
import { and, eq, isNull, or } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { cards, connections, pendingActions, users, type Db, type DbExecutor } from '@pickle/db';
import { OFFER_CARD_REF, parseScheduleRule, wallTime, type OfferCardState, type PatchOp } from '@pickle/protocol';
import { publishEnvelope, type Envelope } from './bus.js';
import { insertCard, patchCardTx } from './cards.js';
import { postMessage } from './messages.js';
import { BRIEFING_TITLE, createSchedule, leadOf } from './schedules.js';

export const BRIEFING_DEFAULT_TIME = '08:00';
export const OFFER_ASK_TIME_TEXT = '몇 시에 받을까요? 「7시 30분」처럼 말해 주세요.';
const ASKED_TEXT = '받을 시각을 말해 주세요';
const DECLINED_TEXT = '괜찮아요. 받고 싶으면 채팅에서 말해 주세요.';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

export interface AutomationOffer {
  kind: 'briefing';
  /** 지금 권할 사람. */
  candidates(db: Db): Promise<string[]>;
  /** 한 번만 권하도록 잡는다. 이미 잡혔으면 null, 아니면 카드의 글. */
  claim(tx: DbExecutor, userId: string): Promise<string | null>;
  /** 카드가 열린 사이에 다른 길로 정해졌으면 카드에 적을 글. 아직 권할 만하면 null. */
  settled(state: string | null): string | null;
  /** 받아들인다. 카드에 적을 글을 돌려준다. */
  accept(db: Db, redis: Redis, o: { userId: string; time: string; now: Date }): Promise<string>;
}

const readable = and(eq(connections.status, 'connected'), or(eq(connections.mailOn, true), eq(connections.calendarOn, true)));

/** 읽을 수 있는 연결에 맞춘 물음. 일정은 캘린더를 켠 구글이 있을 때만 말한다. */
export function briefingOfferText(rows: Array<{ provider: string; mailOn: boolean; calendarOn: boolean }>): string {
  const mail = rows.some((r) => r.mailOn);
  const calendar = rows.some((r) => r.provider === 'google' && r.calendarOn);
  const who = rows.some((r) => r.provider === 'google') ? '구글을' : '네이버 메일을';
  const what = mail && calendar ? '메일과 일정을' : calendar ? '일정을' : '메일을';
  return `${who} 연결했어요. 매일 아침 ${what} 모아 알려 드릴까요?`;
}

const two = (n: number) => String(n).padStart(2, '0');

export const briefingOffer: AutomationOffer = {
  kind: 'briefing',
  async candidates(db) {
    const rows = await db
      .selectDistinct({ id: users.id })
      .from(users)
      .innerJoin(connections, eq(connections.userId, users.id))
      .where(and(isNull(users.briefingState), readable));
    return rows.map((r) => r.id);
  },
  async claim(tx, userId) {
    const [mine] = await tx.update(users).set({ briefingState: 'offered' }).where(and(eq(users.id, userId), isNull(users.briefingState))).returning({ id: users.id });
    if (!mine) return null;
    const rows = await tx
      .select({ provider: connections.provider, mailOn: connections.mailOn, calendarOn: connections.calendarOn })
      .from(connections)
      .where(and(eq(connections.userId, userId), readable));
    return briefingOfferText(rows);
  },
  settled: (state) => (state === 'offered' ? null : state === 'created' ? '아침 브리핑이 켜져 있어요' : '닫았어요'),
  async accept(db, redis, o) {
    const { schedule } = await createSchedule(db, redis, { userId: o.userId, kind: 'briefing', madeBy: 'user', title: BRIEFING_TITLE, rule: { every: 'daily', time: o.time } }, o.now);
    if (schedule.state !== 'on' || !schedule.nextAt) return '아침 브리핑이 이미 있어요';
    const [user] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, o.userId));
    // 브리핑의 `next_at` 은 준비를 시작하는 때다.
    const w = wallTime(new Date(schedule.nextAt.getTime() + leadOf('briefing', o.userId)), user!.timezone);
    return `켰어요. 다음 브리핑은 ${w.getUTCMonth() + 1}월 ${w.getUTCDate()}일 (${WEEKDAYS[w.getUTCDay()]}) ${two(w.getUTCHours())}:${two(w.getUTCMinutes())}`;
  },
};

const OFFERS: Record<AutomationOffer['kind'], AutomationOffer> = { briefing: briefingOffer };

interface OfferPayload {
  offer: AutomationOffer['kind'];
}

/** 카드를 끝난 상태로. `requestId` 는 이때 싣는다: 앱이 누른 단추의 기다림을 이것으로 거둔다(열린 카드에 있으면 허락 알림이 뜬다). */
async function closeTx(tx: DbExecutor, a: { id: string; userId: string; version: number }, state: 'done' | 'dismissed', statusText: string): Promise<Envelope | null> {
  const version = a.version + 1;
  await tx.update(pendingActions).set({ state, version }).where(eq(pendingActions.id, a.id));
  const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
  if (!card) return null;
  const ops: PatchOp[] = [
    { op: 'replace', path: '/status', value: state },
    { op: 'replace', path: '/statusText', value: statusText },
    { op: 'replace', path: '/version', value: version },
    { op: 'add', path: '/requestId', value: a.id },
  ];
  return (await patchCardTx(tx, { userId: a.userId, cardId: card.id, ops })).env;
}

/** 권할 사람에게 카드를 하나씩 띄운다. */
export async function makeOffers(db: Db, redis: Redis, offer: AutomationOffer): Promise<void> {
  for (const userId of await offer.candidates(db)) {
    const envs = await db.transaction(async (tx) => {
      const text = await offer.claim(tx, userId);
      if (text === null) return [];
      const [action] = await tx
        .insert(pendingActions)
        .values({ userId, kind: 'automation_offer', payload: { offer: offer.kind } satisfies OfferPayload })
        .returning({ id: pendingActions.id });
      const state: OfferCardState = { actionId: action!.id, version: 0, text, status: 'open', statusText: null };
      return (await insertCard(tx, { userId, bundleRef: OFFER_CARD_REF, state, actionId: action!.id })).envs;
    });
    for (const env of envs) await publishEnvelope(redis, userId, env);
  }
}

/** 채팅이나 예약 화면에서 먼저 정한 사람의 열린 카드를 닫는다. */
export async function closeSettledOffers(db: Db, redis: Redis): Promise<void> {
  const rows = await db
    .select({ id: pendingActions.id, userId: pendingActions.userId, payload: pendingActions.payload, briefing: users.briefingState })
    .from(pendingActions)
    .innerJoin(users, eq(users.id, pendingActions.userId))
    .where(and(eq(pendingActions.kind, 'automation_offer'), eq(pendingActions.state, 'open')));
  for (const r of rows) {
    const text = OFFERS[(r.payload as OfferPayload).offer].settled(r.briefing);
    if (text === null) continue;
    const env = await db.transaction(async (tx) => {
      const [a] = await tx.select().from(pendingActions).where(and(eq(pendingActions.id, r.id), eq(pendingActions.state, 'open'))).for('update');
      return a ? closeTx(tx, a, 'dismissed', text) : null;
    });
    if (env) await publishEnvelope(redis, r.userId, env);
  }
}

/** `later` 는 시각 고르기가 없는 앱의 「시각 바꾸기」: 카드를 닫고 채팅에서 묻는다. */
export type OfferChoice = { kind: 'accept'; time?: string } | { kind: 'decline' } | { kind: 'later' };

/** 카드의 답. 두 번 누르거나 두 기기에서 눌러도 처음 것만 받는다. */
export async function answerOffer(
  db: Db,
  redis: Redis,
  o: { userId: string; actionId: string; choice: OfferChoice; version?: number; now: Date },
): Promise<'ok' | 'not_found' | 'closed' | 'invalid'> {
  const done = await db.transaction(async (tx) => {
    const [a] = await tx
      .select()
      .from(pendingActions)
      .where(and(eq(pendingActions.id, o.actionId), eq(pendingActions.userId, o.userId), eq(pendingActions.kind, 'automation_offer')))
      .for('update');
    if (!a) return 'not_found' as const;
    if (a.state !== 'open' || (o.version !== undefined && a.version !== o.version)) return 'closed' as const;
    if (o.choice.kind === 'accept') {
      const rule = parseScheduleRule({ every: 'daily', time: o.choice.time ?? BRIEFING_DEFAULT_TIME });
      if (rule?.every !== 'daily') return 'invalid' as const;
      // 예약은 따로 커밋된다. 카드 행의 잠금이 다른 답을 그동안 세워 둔다.
      const text = await OFFERS[(a.payload as OfferPayload).offer].accept(db, redis, { userId: o.userId, time: rule.time, now: o.now });
      return { env: await closeTx(tx, a, 'done', text), ask: false };
    }
    const later = o.choice.kind === 'later';
    return { env: await closeTx(tx, a, 'dismissed', later ? ASKED_TEXT : DECLINED_TEXT), ask: later };
  });
  if (typeof done === 'string') return done;
  if (done.env) await publishEnvelope(redis, o.userId, done.env);
  if (done.ask) await postMessage(db, redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: OFFER_ASK_TIME_TEXT }, clientId: `offer-time:${o.actionId}` });
  return 'ok';
}
