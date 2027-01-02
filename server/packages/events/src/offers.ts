// 「아침 브리핑」 제안 카드(명세 06 §4)의 뒤처리. 새로 띄우지 않는다(명세 21 §8). 남은 카드의 답을 받고 닫는다.
import { and, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { cards, pendingActions, users, type Db, type DbExecutor } from '@pickle/db';
import { parseScheduleRule, wallTime, type PatchOp } from '@pickle/protocol';
import { publishEnvelope, type Envelope } from './bus.js';
import { patchCardTx } from './cards.js';
import { postMessage } from './messages.js';
import { BRIEFING_TITLE, createSchedule, leadOf } from './schedules.js';

export const BRIEFING_DEFAULT_TIME = '07:30';
export const OFFER_ASK_TIME_TEXT = '몇 시에 받을까요? 「7시 30분」처럼 말해 주세요.';
const ASKED_TEXT = '받을 시각을 말해 주세요';
const DECLINED_TEXT = '괜찮아요. 받고 싶으면 채팅에서 말해 주세요.';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

const two = (n: number) => String(n).padStart(2, '0');

/** 카드의 「매일 8시에 받기」·「시각 바꾸기」. 카드에 적을 글을 돌려준다. */
async function accept(db: Db, redis: Redis, o: { userId: string; time: string; now: Date }): Promise<string> {
  const { schedule } = await createSchedule(db, redis, { userId: o.userId, kind: 'briefing', madeBy: 'user', title: BRIEFING_TITLE, rule: { every: 'daily', time: o.time } }, o.now);
  if (schedule.state !== 'on' || !schedule.nextAt) return '아침 브리핑이 이미 있어요';
  const [user] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, o.userId));
  // 브리핑의 `next_at` 은 준비를 시작하는 때다.
  const w = wallTime(new Date(schedule.nextAt.getTime() + leadOf('briefing', o.userId)), user!.timezone);
  return `켰어요. 다음 브리핑은 ${w.getUTCMonth() + 1}월 ${w.getUTCDate()}일 (${WEEKDAYS[w.getUTCDay()]}) ${two(w.getUTCHours())}:${two(w.getUTCMinutes())}`;
}

/** 이 사람이 카드의 「괜찮아요」를 눌렀는가. 옛 행은 `briefing_state` 가 `offered` 로 남아 있다. */
export async function offerDeclined(db: DbExecutor, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: cards.id })
    .from(pendingActions)
    .innerJoin(cards, eq(cards.actionId, pendingActions.id))
    .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'automation_offer'), eq(pendingActions.state, 'dismissed'), sql`${cards.state}->>'statusText' = ${DECLINED_TEXT}`))
    .limit(1);
  return !!row;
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

/** 열린 제안 카드를 닫는다. */
export async function closeOpenOffers(db: Db, redis: Redis): Promise<void> {
  const rows = await db
    .select({ id: pendingActions.id, userId: pendingActions.userId, briefing: users.briefingState })
    .from(pendingActions)
    .innerJoin(users, eq(users.id, pendingActions.userId))
    .where(and(eq(pendingActions.kind, 'automation_offer'), eq(pendingActions.state, 'open')));
  for (const r of rows) {
    const env = await db.transaction(async (tx) => {
      const [a] = await tx.select().from(pendingActions).where(and(eq(pendingActions.id, r.id), eq(pendingActions.state, 'open'))).for('update');
      return a ? closeTx(tx, a, 'dismissed', r.briefing === 'created' ? '아침 브리핑이 켜져 있어요' : '닫았어요') : null;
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
      const text = await accept(db, redis, { userId: o.userId, time: rule.time, now: o.now });
      return { env: await closeTx(tx, a, 'done', text), ask: false };
    }
    const later = o.choice.kind === 'later';
    if (!later) await tx.update(users).set({ briefingState: 'removed' }).where(eq(users.id, o.userId));
    return { env: await closeTx(tx, a, 'dismissed', later ? ASKED_TEXT : DECLINED_TEXT), ask: later };
  });
  if (typeof done === 'string') return done;
  if (done.env) await publishEnvelope(redis, o.userId, done.env);
  if (done.ask) await postMessage(db, redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: OFFER_ASK_TIME_TEXT }, clientId: `offer-time:${o.actionId}` });
  return 'ok';
}
