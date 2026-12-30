// 채팅의 예약 말풍선(`body.scheduleId`)은 예약의 지금 상태를 보인다. 고치거나 멈추거나 지우거나 끝나면 글을 다시 쓰고 알린다.
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { appendEvent, messages, notRewound, schedules, users, type DbExecutor } from '@pickle/db';
import { briefingLeadMs, DEFAULT_TIME_ZONE, localizeDeep, parseScheduleRule, wallTime, type ScheduleRule } from '@pickle/protocol';
import { publishEnvelope, toWireMessage } from './envelope.js';
import { userLocale } from './locale.js';

type ScheduleRow = typeof schedules.$inferSelect;

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const two = (n: number) => String(n).padStart(2, '0');

export function ruleText(rule: ScheduleRule): string {
  switch (rule.every) {
    case 'once':
      return '한 번';
    case 'daily':
      return `매일 ${rule.time}`;
    case 'weekly':
      return `매주 ${WEEKDAYS[rule.weekday]}요일 ${rule.time}`;
    case 'monthly':
      return `매월 ${rule.day}일 ${rule.time}`;
  }
}

export function whenText(at: Date, timeZone: string): string {
  const w = wallTime(at, timeZone);
  return `${w.getUTCMonth() + 1}월 ${w.getUTCDate()}일 (${WEEKDAYS[w.getUTCDay()]}) ${two(w.getUTCHours())}:${two(w.getUTCMinutes())}`;
}

/** 말풍선이 마지막으로 보인 상태. 같으면 글을 건드리지 않는다. */
export const shownOf = (s: ScheduleRow): string => JSON.stringify([s.deletedAt ? 'deleted' : s.state, s.title, parseScheduleRule(s.rule), s.state === 'on' && !s.deletedAt ? (s.nextAt?.getTime() ?? null) : null]);

function textOf(s: ScheduleRow, timeZone: string): string | null {
  if (s.deletedAt) return `지운 예약이에요: ${s.title}`;
  const rule = parseScheduleRule(s.rule);
  if (!rule) return null;
  if (s.state === 'ended') return `끝난 예약이에요: ${s.title} · ${ruleText(rule)}`;
  if (s.state === 'paused') return `예약을 멈췄어요: ${s.title} · ${ruleText(rule)}`;
  if (!s.nextAt) return null;
  // 브리핑의 `next_at` 은 준비를 시작하는 때다.
  const next = s.kind === 'briefing' ? new Date(s.nextAt.getTime() + briefingLeadMs(s.userId)) : s.nextAt;
  return `예약했어요: ${s.title} · ${ruleText(rule)} · 다음 ${whenText(next, timeZone)}`;
}

export async function refreshScheduleBubbles(db: DbExecutor, redis: Redis, userId: string, scheduleId: string): Promise<void> {
  const mine = and(eq(messages.userId, userId), eq(messages.role, 'pickle'), sql`${messages.body} ->> 'scheduleId' = ${scheduleId}`, sql`${messages.body} ? 'shown'`);
  const rows = await db.select().from(messages).where(and(notRewound, mine));
  if (rows.length === 0) return;
  const [s] = await db.select().from(schedules).where(and(eq(schedules.id, scheduleId), eq(schedules.userId, userId)));
  if (!s) return;
  const shown = shownOf(s);
  const [u] = await db.select({ tz: users.timezone }).from(users).where(and(eq(users.id, userId), isNull(users.deletedAt)));
  const text = textOf(s, u?.tz ?? DEFAULT_TIME_ZONE);
  if (!u || !text) return;
  const localized = localizeDeep(await userLocale(db, userId), { text }).text;
  for (const row of rows) {
    if ((row.body as { shown?: unknown }).shown === shown) continue;
    const [updated] = await db.update(messages).set({ body: { ...(row.body as object), text: localized, shown } }).where(eq(messages.id, row.id)).returning();
    const ev = await appendEvent(db, userId, 'message.updated', { message: toWireMessage(updated!) });
    await publishEnvelope(redis, userId, { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload });
  }
}
