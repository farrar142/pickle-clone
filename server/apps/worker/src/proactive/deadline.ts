// 메일·일정에서 찾은 마감을 피클의 알림 예약으로 만든다(명세 22 §5). 보낸이·제목은 말풍선에만 두고 예약 이름에는 날짜만 쓴다.
import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { logFailure } from '@pickle/agent';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { isOff, muted, proactiveOf } from '@pickle/core/base/proactive.js';
import { outsideLine } from '@pickle/core/connect/mask.js';
import { connections, users } from '@pickle/db';
import { createSchedule, postMessage, ScheduleError } from '@pickle/events';
import { DEFAULT_TIME_ZONE, instantOf, wallTime } from '@pickle/protocol';
import { DEADLINE_LIMITS, DEADLINE_RING_TIME, DEADLINE_AHEAD_DAYS } from './policy.js';
import { senderName } from './suggestions.js';

/** 일하는 모델의 이력에 남는 한 줄. */
export const DEADLINE_RECORD = '[기록] 마감을 알림';

export interface Deadline {
  /** 같은 대상(메일 대화, 일정)의 키. */
  key: string;
  /** `YYYY-MM-DD` */
  date: string;
  from?: string;
  subject: string;
  /** 마감을 찾은 메일의 때. 이 뒤에 그 대화에 답장하면 알림을 거둔다. */
  mailAt?: string;
}

const DAY = 86_400_000;
const dayLabel = (date: string) => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`;
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** 알림은 마감 날이 지나고 하루 더 살아 있다. */
const MARGIN_DAYS = 1;
const LIMIT_HEADER = '알림 한도를 넘어 예약하지 못한 마감이에요';
const LIMIT_LINES = 5;

/** 알릴 때: 마감 3일 전 09:00, 이미 그 뒤면 다음 09:00. 오늘이 마감인데 09:00 이 지났으면 곧. 지난 마감이면 null. */
export function ringAt(date: string, now: Date, timeZone: string): { date: string; time: string } | null {
  const today = wallTime(now, timeZone).toISOString().slice(0, 10);
  if (date < today) return null;
  const ahead = (day: string) => instantOf(new Date(`${day}T${DEADLINE_RING_TIME}:00Z`), timeZone) > now;
  const morning = (day: string) => ({ date: day, time: DEADLINE_RING_TIME });
  const early = shift(date, -DEADLINE_AHEAD_DAYS);
  if (ahead(early)) return morning(early);
  if (ahead(today)) return morning(today);
  if (date > today) return morning(shift(today, 1));
  const soon = wallTime(new Date(now.getTime() + 60_000), timeZone).toISOString();
  return { date: soon.slice(0, 10), time: soon.slice(11, 16) };
}

const sourceOf = (d: Deadline) => `「${outsideLine(d.subject, 60)}」${d.from ? ` · ${outsideLine(senderName(d.from), 40)}` : ''}`;

/** 한도 때문에 예약하지 못한 마감은 한 말풍선으로 알린다. 같은 묶음은 한 번만 남는다. */
async function tellOverLimit(deps: FeatureDeps, userId: string, over: readonly Deadline[]): Promise<void> {
  if (over.length === 0) return;
  const text = [LIMIT_HEADER, ...over.slice(0, LIMIT_LINES).map((d) => `${dayLabel(d.date)} 마감이 있어요 — ${sourceOf(d)}`)].join('\n');
  const id = createHash('sha256').update(over.map((d) => d.key).join('\n')).digest('base64url');
  await postMessage(deps.db, deps.redis, { userId, role: 'pickle', kind: 'text', body: { text, external: true, record: DEADLINE_RECORD }, clientId: `deadline-limit:${userId}:${id}` });
}

/** 끈 것·상한을 넘긴 것·이미 만든 대상을 빼고 예약한다. 새로 만든 예약의 id 를 돌려주고, 만들다 실패한 것은 [failed] 에 담는다. */
export async function createDeadlines(deps: FeatureDeps, userId: string, found: readonly Deadline[], failed: Deadline[] = [], connectionId?: string): Promise<string[]> {
  if (found.length === 0) return [];
  const [u] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
  const timeZone = u?.timezone ?? DEFAULT_TIME_ZONE;
  const made: string[] = [];
  const over: Deadline[] = [];
  for (const d of [...found].sort((a, b) => a.date.localeCompare(b.date))) {
    const now = deps.now();
    const proactive = await proactiveOf(deps.db, userId);
    const ring = ringAt(d.date, now, timeZone);
    if (!ring || isOff(proactive, 'deadline') || muted(proactive.mutes, { from: d.from, titles: [d.subject] })) continue;
    const source = sourceOf(d);
    const until = instantOf(new Date(`${shift(d.date, MARGIN_DAYS + 1)}T00:00:00Z`), timeZone);
    try {
      const { schedule } = await createSchedule(
        deps.db,
        deps.redis,
        {
          userId,
          kind: 'reminder',
          madeBy: 'pickle',
          title: `마감 알림 · ${dayLabel(d.date)}`,
          rule: { every: 'once', ...ring },
          key: d.key,
          target: { origin: 'deadline', connectionId, from: d.from, subject: d.subject, mailAt: d.mailAt, say: `${dayLabel(d.date)} 마감이 있어요 — ${source}` },
          own: { ...DEADLINE_LIMITS, lifeDays: (until.getTime() - now.getTime()) / DAY },
          announce: `${dayLabel(d.date)} 마감이 있어 ${dayLabel(ring.date)}에 알려 드릴게요 — ${source}`,
          announceBody: { external: true, record: DEADLINE_RECORD },
          tainted: true,
        },
        now,
      );
      made.push(schedule.id);
    } catch (e) {
      if (e instanceof ScheduleError) {
        if (e.code === 'limit') over.push(d);
        continue;
      }
      logFailure('deadline_create_failed', { userId }, e);
      failed.push(d);
    }
  }
  await tellOverLimit(deps, userId, over);
  return made;
}

/**
 * 확인의 위치와 한 트랜잭션에 적어 둔 마감을 예약으로 만들고 지운다.
 * 그 사이에 프로세스가 죽으면 다음 확인이 다시 만든다. 같은 대상은 두 번 만들어지지 않는다.
 */
export async function makeDeadlines(deps: FeatureDeps, userId: string, connectionId: string, kind: 'mail' | 'calendar', found: readonly Deadline[]): Promise<string[]> {
  if (found.length === 0) return [];
  const failed: Deadline[] = [];
  const made = await createDeadlines(deps, userId, found, failed, connectionId);
  await saveLeft(deps, connectionId, kind, failed);
  return made;
}

/** 확인 위치(`cursors.watch`)에 아직 예약이 되지 못한 마감만 남긴다. 없으면 칸을 지운다. */
async function saveLeft(deps: FeatureDeps, connectionId: string, kind: 'mail' | 'calendar', left: readonly Deadline[]): Promise<void> {
  const path = sql`ARRAY['watch', ${kind}::text, 'deadlines']`;
  const value = left.length > 0 ? sql`jsonb_set(${connections.cursors}, ${path}, ${JSON.stringify(left)}::jsonb)` : sql`${connections.cursors} #- ${path}`;
  await deps.db.update(connections).set({ cursors: value }).where(eq(connections.id, connectionId));
}
