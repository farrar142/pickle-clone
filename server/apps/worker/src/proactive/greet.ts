// 새로 연결한 계정에서 먼저 한 번 짚는다(명세 22 §4 「연결 직후」): 일정은 오늘 남은 것과 마감, 메일은 첫 읽기 범위의 마감과 제안.
// 할 일은 연결할 때 `cursors.greet` 에 적고, 확인의 위치를 넘기는 트랜잭션에서 지운다.
import { eq, sql } from 'drizzle-orm';
import { logFailure } from '@pickle/agent';
import type { ConnectionRow } from '@pickle/core/base/automationContract.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { isOff, muted, proactiveOf } from '@pickle/core/base/proactive.js';
import { outsideLine } from '@pickle/core/connect/mask.js';
import { connections, type DbExecutor } from '@pickle/db';
import { wallTime } from '@pickle/protocol';
import { JUDGED_MAILS_PER_DAY } from '../base/judgeLimits.js';
import type { CalendarWatch, WatchedEvent } from '../connect/calendarWatch.js';
import type { WatchedMail } from '../connect/mailWatch.js';
import { openMailSource } from '../connect/sources.js';
import type { Deadline } from './deadline.js';
import { judgeEvents, judgeMails, type Found } from './judge.js';
import { blockedForReader, DEADLINE_LOOKAHEAD_DAYS } from './policy.js';

export const TODAY_TEXT = '오늘 남은 일정이에요';
export const TODAY_RECORD = '[기록] 오늘 일정을 알림';
const TODAY_MAX = 2;

const DAY = 86_400_000;
/** 첫 읽기와 같은 범위. */
const MAIL_WINDOW_MS = 90 * DAY;

export const greets = (connection: ConnectionRow, kind: 'mail' | 'calendar'): boolean => (connection.cursors as { greet?: Record<string, boolean> } | null)?.greet?.[kind] === true;

export async function clearGreet(tx: DbExecutor, connectionId: string, kind: 'mail' | 'calendar'): Promise<void> {
  await tx.update(connections).set({ cursors: sql`${connections.cursors} #- ARRAY['greet', ${kind}::text]` }).where(eq(connections.id, connectionId));
}

const dayOf = (at: Date, timeZone: string) => wallTime(at, timeZone).toISOString().slice(0, 10);

/** 오늘 남은 일정 말. 없으면 null. */
export function todayText(events: readonly WatchedEvent[], o: { now: Date; timeZone: string }): string | null {
  const today = dayOf(o.now, o.timeZone);
  const lines = events
    .filter((e) => !e.cancelled && !e.declined && e.start && e.end && e.end > o.now && dayOf(e.start, o.timeZone) <= today)
    .sort((a, b) => a.start!.getTime() - b.start!.getTime())
    .slice(0, TODAY_MAX)
    .map((e) => `${e.allDay ? '종일' : wallTime(e.start!, o.timeZone).toISOString().slice(11, 16)} ${outsideLine(e.title || '(제목 없음)', 80)}`);
  return lines.length ? [TODAY_TEXT, ...lines].join('\n') : null;
}

/** 앞으로의 일정. 끈 대상은 뺀다. */
export async function comingEvents(deps: FeatureDeps, userId: string, watch: CalendarWatch): Promise<WatchedEvent[]> {
  const now = deps.now();
  const proactive = await proactiveOf(deps.db, userId);
  const events = await watch.list(now, new Date(now.getTime() + DEADLINE_LOOKAHEAD_DAYS * DAY));
  return events.filter((e) => !muted(proactive.mutes, { titles: [e.title] }));
}

/** 앞으로의 일정 가운데 마감. 되풀이 일정은 보지 않는다. 읽는 모델이 답하지 않으면 던진다. */
export async function eventDeadlines(deps: FeatureDeps, connection: ConnectionRow, events: readonly WatchedEvent[], timeZone: string): Promise<Deadline[]> {
  if (isOff(await proactiveOf(deps.db, connection.userId), 'deadline')) return [];
  const today = dayOf(deps.now(), timeZone);
  const coming = events
    .filter((e) => !e.cancelled && !e.declined && !e.recurring && e.start && dayOf(e.start, timeZone) >= today)
    .map((e) => ({ key: `event:${connection.id}:${e.seriesId ?? e.id}`, date: dayOf(e.start!, timeZone), title: e.title }));
  if (coming.length === 0) return [];
  return (await judgeEvents(deps, { userId: connection.userId, events: coming })).map((e) => ({ key: e.key, date: e.date, subject: e.title }));
}

/** 받은 편지함의 지난 메일에서 마감과 제안을 찾는다. 이미 답장한 대화는 뺀다. 읽지 못하면 던진다. */
export async function greetMail(
  deps: FeatureDeps,
  connection: ConnectionRow,
  o: { timeZone: string; context: string; retry: boolean },
): Promise<{ found: Found[]; deadlines: Deadline[] }> {
  const now = deps.now();
  const proactive = await proactiveOf(deps.db, connection.userId);
  if (isOff(proactive, 'mail') && isOff(proactive, 'deadline')) return { found: [], deadlines: [] };
  const source = await openMailSource(deps, { userId: connection.userId, connectionId: connection.id, context: o.context });
  try {
    const ids = await source.list({ box: 'inbox', since: new Date(now.getTime() - MAIL_WINDOW_MS), excludeBulk: true, limit: Math.min(deps.connect.read.inbox, JUDGED_MAILS_PER_DAY) });
    const mails = (await source.summaries(ids))
      .filter((m) => !m.fromMe && !blockedForReader(m) && !muted(proactive.mutes, { from: m.from, titles: [m.subject] }))
      .map((m): WatchedMail => ({ id: m.id, from: m.from, subject: m.subject, snippet: m.snippet, date: m.date, skip: false, bulk: false, thread: m.threadKey, body: async () => (await source.message(m.id))?.body ?? '' }));
    if (mails.length === 0) return { found: [], deadlines: [] };
    const judged = await judgeMails(deps, { userId: connection.userId, mails, timeZone: o.timeZone, retry: o.retry });
    const replied = async (mail: WatchedMail) => {
      const [sent] = await source.summaries(await source.list({ box: 'sent', thread: mail.thread, limit: 1 }));
      return !!sent && sent.date > mail.date;
    };
    const found: Found[] = [];
    for (const f of isOff(proactive, 'mail') ? [] : judged.found) if (!(await replied(f.mail))) found.push(f);
    const deadlines: Deadline[] = [];
    for (const d of isOff(proactive, 'deadline') ? [] : judged.deadlines) {
      if (!(await replied(d.mail))) deadlines.push({ key: `mail:${connection.id}:${d.mail.thread}`, date: d.date, from: d.mail.from, subject: d.mail.subject, mailAt: d.mail.date.toISOString() });
    }
    return { found, deadlines };
  } finally {
    await source.close().catch((e: unknown) => logFailure('proactive_greet_close_failed', { connectionId: connection.id }, e));
  }
}
