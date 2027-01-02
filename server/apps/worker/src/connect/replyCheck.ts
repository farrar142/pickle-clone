// 답장 확인 예약을 잡는 것(명세 06 §4, 22 §6). 메일 글·주소는 로그에 남기지 않는다.
import { eq } from 'drizzle-orm';
import { schedules, users } from '@pickle/db';
import { isOff, proactiveOf } from '@pickle/core/base/proactive.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { isSensitiveMail, outsideLine } from '@pickle/core/connect/mask.js';
import { createSchedule, postMessage, publishEvent, ScheduleError, SCHEDULE_LIMITS } from '@pickle/events';
import { DEFAULT_TIME_ZONE, instantOf, wallTime } from '@pickle/protocol';
import type { MailSummary } from './mail.js';

const CHECK_TIME = '09:00';
/** 답장 확인의 자체 상한(명세 22 §9). */
export const REPLY_CHECK_LIMITS = { on: 3, perDay: 2, lifeDays: SCHEDULE_LIMITS.pickleLifeDays };
export const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 24 * 60 * 60_000;

const dayLabel = (date: string) => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`;

/** 앱 화면과 말풍선에만 두는 「보낸이 · 제목」. */
export function mailLabel(m: Pick<MailSummary, 'from' | 'subject'>): string {
  const name = m.from.replace(/\s*<[^<>]*>\s*$/, '').replace(/^"|"$/g, '') || m.from;
  return `${outsideLine(name, 60)} · ${outsideLine(m.subject || '(제목 없음)', 100)}`;
}

export const today = (now: Date, timeZone: string): number => {
  const local = wallTime(now, timeZone);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
};

export interface SentReplyRequest {
  userId: string;
  connectionId: string;
  thread: string;
  to: string;
  subject: string;
  /** 확인할 날짜 `YYYY-MM-DD`. 비었거나 오늘 전이면 보낸 다음 날. */
  date: string;
  /** 보낸 때. */
  since: Date;
}

/** 피클로 보낸 메일의 답장 확인(명세 22 §6). */
export async function planSentReply(deps: FeatureDeps, o: SentReplyRequest): Promise<void> {
  if (isSensitiveMail({ from: o.to, subject: o.subject })) return;
  const [u] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, o.userId));
  const timeZone = u?.timezone ?? DEFAULT_TIME_ZONE;
  const start = today(o.since, timeZone);
  const asked = DATE.test(o.date) ? (Date.parse(`${o.date}T00:00:00Z`) - start) / DAY : NaN;
  const ahead = asked >= 1 ? Math.min(asked, SCHEDULE_LIMITS.pickleLifeDays - 1) : 1;
  await reserve(deps, { ...o, label: mailLabel({ from: o.to, subject: o.subject }), date: new Date(start + ahead * DAY).toISOString().slice(0, 10), timeZone });
}

interface Reservation {
  userId: string;
  connectionId: string;
  thread: string;
  /** 「보낸이 · 제목」. */
  label: string;
  date: string;
  timeZone: string;
  since: Date;
}

export async function reserve(deps: FeatureDeps, o: Reservation): Promise<void> {
  if (isOff(await proactiveOf(deps.db, o.userId), 'reply_check')) return;
  const now = deps.now();
  let made;
  try {
    made = await createSchedule(
      deps.db,
      deps.redis,
      {
        userId: o.userId,
        kind: 'check_reply',
        madeBy: 'pickle',
        title: `답장 확인 · ${dayLabel(o.date)}`,
        instruction: o.label,
        rule: { every: 'daily', time: CHECK_TIME },
        target: { origin: 'reply_check', connectionId: o.connectionId, thread: o.thread, since: o.since.toISOString() },
        key: o.thread,
        own: REPLY_CHECK_LIMITS,
      },
      now,
    );
  } catch (e) {
    if (e instanceof ScheduleError) return;
    throw e;
  }
  const { id, nextAt } = made.schedule;
  // 매일 규칙에는 시작 날짜가 없다: 첫 확인만 고른 날로 미룬다.
  const first = instantOf(new Date(`${o.date}T${CHECK_TIME}:00Z`), o.timeZone);
  if (nextAt && first > nextAt) {
    await deps.db.update(schedules).set({ nextAt: first }).where(eq(schedules.id, id));
    await publishEvent(deps.db, deps.redis, o.userId, 'schedule.updated', { scheduleId: id });
  }
  const from = nextAt && first < nextAt ? wallTime(nextAt, o.timeZone).toISOString().slice(0, 10) : o.date;
  await postMessage(deps.db, deps.redis, {
    userId: o.userId,
    role: 'pickle',
    kind: 'text',
    body: { text: `「${o.label}」 답장을 ${dayLabel(from)}부터 확인할게요. 오면 알려 드려요.`, external: true, scheduleId: id },
    clientId: `schedule:${id}`,
  });
}
