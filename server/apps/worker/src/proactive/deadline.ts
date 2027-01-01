// 메일·일정에서 찾은 마감을 피클의 알림 예약으로 만든다(명세 22 §5). 보낸이·제목은 말풍선에만 두고 예약 이름에는 날짜만 쓴다.
import { eq } from 'drizzle-orm';
import { logFailure } from '@pickle/agent';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { isOff, muted, proactiveOf } from '@pickle/core/base/proactive.js';
import { outsideLine } from '@pickle/core/connect/mask.js';
import { users } from '@pickle/db';
import { createSchedule, ScheduleError } from '@pickle/events';
import { DEFAULT_TIME_ZONE, instantOf, wallTime } from '@pickle/protocol';
import { DEADLINE_LIMITS, DEADLINE_RING_TIME, DEADLINE_AHEAD_DAYS } from './policy.js';

/** 일하는 모델의 이력에 남는 한 줄. */
export const DEADLINE_RECORD = '[기록] 마감을 알림';

export interface Deadline {
  /** 같은 대상(메일 대화, 일정)의 키. */
  key: string;
  /** `YYYY-MM-DD` */
  date: string;
  from?: string;
  subject: string;
}

const DAY = 86_400_000;
const dayLabel = (date: string) => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`;
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** 알릴 날: 마감 3일 전 09:00, 이미 그 뒤면 다음 09:00. 지난 마감이면 null. */
export function ringDay(date: string, now: Date, timeZone: string): string | null {
  const today = wallTime(now, timeZone).toISOString().slice(0, 10);
  if (date < today) return null;
  const ahead = shift(date, -DEADLINE_AHEAD_DAYS);
  if (instantOf(new Date(`${ahead}T${DEADLINE_RING_TIME}:00Z`), timeZone) > now) return ahead;
  return instantOf(new Date(`${today}T${DEADLINE_RING_TIME}:00Z`), timeZone) > now ? today : shift(today, 1);
}

/** 끈 것·상한을 넘긴 것·이미 만든 대상을 빼고 예약한다. 새로 만든 예약의 id 를 돌려준다. */
export async function createDeadlines(deps: FeatureDeps, userId: string, found: readonly Deadline[]): Promise<string[]> {
  if (found.length === 0) return [];
  const [u] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
  const timeZone = u?.timezone ?? DEFAULT_TIME_ZONE;
  const made: string[] = [];
  for (const d of [...found].sort((a, b) => a.date.localeCompare(b.date))) {
    const now = deps.now();
    const proactive = await proactiveOf(deps.db, userId);
    const ring = ringDay(d.date, now, timeZone);
    if (!ring || isOff(proactive, 'deadline') || muted(proactive.mutes, { from: d.from, titles: [d.subject] })) continue;
    const source = `「${outsideLine(d.subject, 60)}」${d.from ? ` · ${outsideLine(d.from, 40)}` : ''}`;
    try {
      const { schedule } = await createSchedule(
        deps.db,
        deps.redis,
        {
          userId,
          kind: 'reminder',
          madeBy: 'pickle',
          title: `마감 알림 · ${dayLabel(d.date)}`,
          rule: { every: 'once', date: ring, time: DEADLINE_RING_TIME },
          key: d.key,
          target: { origin: 'deadline', from: d.from, subject: d.subject, say: `${dayLabel(d.date)} 마감이 있어요 — ${source}` },
          own: DEADLINE_LIMITS,
          announce: `${dayLabel(d.date)} 마감이 있어 ${dayLabel(ring)}에 알려 드릴게요 — ${source}`,
          announceBody: { external: true, record: DEADLINE_RECORD },
          tainted: true,
        },
        now,
      );
      made.push(schedule.id);
    } catch (e) {
      if (!(e instanceof ScheduleError)) logFailure('deadline_create_failed', { userId }, e);
    }
  }
  return made;
}
