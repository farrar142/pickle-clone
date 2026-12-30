// change_event·delete_event: 휴대폰 캘린더에서 일정을 찾아 확인 카드를 띄운다(명세 15 §7).
import { and, eq } from 'drizzle-orm';
import { connections } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { instantOf, wallTime, type CalendarWriteValues } from '@pickle/protocol';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { insertCalendarCard, NOT_QUOTED_TEXT, oneLine, PLACE_MAX, quoted, READONLY_TEXT, TITLE_MAX, timeZoneOf, wall, whenText, writeValues, type Made, type ProposedEvent } from './calendarCard.js';
import { DEVICE_FAILED_TEXT, DEVICE_NO_ANSWER_TEXT, DeviceCalendarSource, DeviceUnread, matches, wordsOf, type PhoneEvent } from './deviceCalendar.js';
import { openCalendarSource } from './sources.js';

export const NOT_FOUND_TEXT = '그 일정을 찾지 못했어요';
export const ATTENDEES_TEXT = '참석자가 있는 일정은 캘린더 앱에서 바꿔 주세요';
export const GOOGLE_ONLY_TEXT = '그 일정은 Google 캘린더 앱에서 바꿔 주세요';
export const PICK_TEXT = '일정이 여러 개예요. 맞는 일정의 단추를 눌러 주세요.';
export const UNDOABLE_TEXT = '되돌릴 수 없어요';
const PICK_MAX = 5;
const DAY = 24 * 60 * 60_000;
const SEARCH_DAYS = 90;

interface Search {
  query: string;
  date: string | null;
}

const searchOf = (input: unknown): Search => {
  const i = (input ?? {}) as Record<string, unknown>;
  const date = typeof i.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(i.date) && wall(i.date) !== null ? i.date : null;
  return { query: oneLine(i.query, 100), date };
};

function rangeOf(deps: FeatureDeps, s: Search, timeZone: string): { from: Date; to: Date } {
  if (s.date) {
    const day = wall(s.date)!;
    return { from: instantOf(new Date(day), timeZone), to: instantOf(new Date(day + DAY), timeZone) };
  }
  const now = deps.now().getTime();
  return { from: new Date(now - SEARCH_DAYS * DAY), to: new Date(now + SEARCH_DAYS * DAY) };
}

/** 휴대폰에는 없고 구글 연결에만 있는가. */
async function inGoogle(deps: FeatureDeps, userId: string, s: Search, timeZone: string): Promise<boolean> {
  const rows = await deps.db
    .select({ id: connections.id })
    .from(connections)
    .where(and(eq(connections.userId, userId), eq(connections.provider, 'google'), eq(connections.status, 'connected'), eq(connections.calendarOn, true)));
  for (const { id } of rows) {
    try {
      const source = await openCalendarSource(deps, { userId, connectionId: id, context: '일정 찾기' });
      const found = await source.list({ ...rangeOf(deps, s, timeZone), text: s.query || undefined, limit: 50, timeZone });
      if (found.some((ev) => matches(ev, wordsOf(s.query)))) return true;
    } catch (e) {
      console.warn('[worker] 일정 찾기 실패', { error: (e as Error).name });
    }
  }
  return false;
}

/** 휴대폰 일정을 사용자 시간대의 벽시계 꼴로. 카드에 보인다. */
export function shownEvent(ev: PhoneEvent, timeZone: string): ProposedEvent {
  const two = (at: Date) => wallTime(at, timeZone).toISOString().slice(0, 16);
  const start = ev.allDay ? ev.raw.start.slice(0, 10) : two(ev.start);
  const end = ev.allDay ? new Date(wall(ev.raw.end.slice(0, 10))! - DAY).toISOString().slice(0, 10) : two(ev.end);
  return { title: oneLine(ev.title, TITLE_MAX) || '(제목 없음)', start, end: end < start ? start : end, place: oneLine(ev.place, PLACE_MAX) || null };
}

/** 말한 것만 바꾼 새 일정. 시작만 말하면 길이는 그대로다. 바뀌는 것이 없으면 null. */
export function changed(old: ProposedEvent, input: unknown): ProposedEvent | null {
  const i = (input ?? {}) as Record<string, unknown>;
  const title = oneLine(i.title, TITLE_MAX) || old.title;
  const place = typeof i.place === 'string' ? oneLine(i.place, PLACE_MAX) || null : old.place;
  const date = (v: unknown) => typeof v === 'string' && v.length === 10;
  let { start, end } = old;
  if (wall(i.start) !== null) {
    start = i.start as string;
    const to = wall(i.end);
    if (to !== null && date(i.end) === date(start) && (date(start) ? to >= wall(start)! : to > wall(start)!)) end = i.end as string;
    else {
      const length = date(old.start) === date(start) ? wall(old.end)! - wall(old.start)! : date(start) ? 0 : 60 * 60_000;
      end = new Date(wall(start)! + length).toISOString().slice(0, date(start) ? 10 : 16);
    }
  } else if (wall(i.end) !== null && date(i.end) === date(old.start) && wall(i.end)! > wall(old.start)!) {
    end = i.end as string;
  }
  const next = { title, start, end, place };
  return title === old.title && start === old.start && end === old.end && place === old.place ? null : next;
}

const say = (text: string): Made => ({ ok: false, text, say: true });

export async function editOne(deps: FeatureDeps, op: 'update' | 'delete', o: { userId: string; taskId?: string; said: string[]; input: unknown }): Promise<Made> {
  if (!quoted(o.input, o.said)) return { ok: false, text: NOT_QUOTED_TEXT };
  const search = searchOf(o.input);
  if (!search.query && !search.date) return { ok: false, text: 'query(일정 제목의 낱말)나 date(YYYY-MM-DD)가 있어야 찾는다. 모르면 사용자에게 묻는다.' };
  const timeZone = await timeZoneOf(deps, o.userId);
  const source = new DeviceCalendarSource(deps, o.userId);
  let found: PhoneEvent[];
  try {
    found = await source.list({ ...rangeOf(deps, search, timeZone), text: search.query, limit: PICK_MAX + 1, timeZone });
  } catch (e) {
    if (!(e instanceof DeviceUnread)) throw e;
    return say(e.reason === 'failed' ? DEVICE_FAILED_TEXT : DEVICE_NO_ANSWER_TEXT);
  }
  if (found.length === 0) return say((await inGoogle(deps, o.userId, search, timeZone)) ? GOOGLE_ONLY_TEXT : NOT_FOUND_TEXT);
  const writable = found.filter((ev) => ev.raw.writable);
  if (writable.length === 0) return say(READONLY_TEXT);
  const mine = writable.filter((ev) => !ev.raw.hasAttendees);
  if (mine.length === 0) return say(ATTENDEES_TEXT);
  if (mine.length > PICK_MAX) return { ok: false, text: '맞는 일정이 너무 많다. 어느 날의 일정인지 사용자에게 묻는다.' };

  const year = deps.now().getUTCFullYear();
  const cards = [];
  for (const ev of mine) {
    const old = shownEvent(ev, timeZone);
    const next = op === 'update' ? changed(old, o.input) : old;
    if (!next) return { ok: false, text: '바뀌는 것이 없다. 무엇을 어떻게 바꿀지 사용자에게 묻는다.' };
    const before: CalendarWriteValues = { title: ev.title, start: ev.raw.start, end: ev.raw.end, allDay: ev.allDay, location: ev.place };
    // 바꾸지 않은 값은 카드에 줄여 보인 것이 아니라 앞 값을 그대로 쓴다.
    const values = () => {
      const made = writeValues(next, timeZone);
      const sameTime = next.start === old.start && next.end === old.end;
      return {
        ...made,
        ...(sameTime ? { start: before.start, end: before.end, allDay: before.allDay } : {}),
        title: next.title === old.title ? before.title : next.title,
        location: next.place === old.place ? before.location : next.place,
        memo: null,
      };
    };
    const line = (label: string, a: string, b: string) => ({ label, value: a === b ? a : `${a} → ${b}` });
    cards.push({
      payload: {
        device: { deviceId: source.deviceId!, calendarId: ev.raw.calendarId, eventId: ev.raw.id, before, values: op === 'update' ? values() : null },
        event: next,
        timeZone,
        sender: null,
      },
      rows: [
        { label: '캘린더', value: ev.raw.calendar },
        line('제목', old.title, next.title),
        line('시각', whenText(old, year), whenText(next, year)),
        ...(old.place || next.place ? [line('장소', old.place ?? '없음', next.place ?? '없음')] : []),
        ...(ev.raw.recurring ? [{ label: '반복', value: '이번 한 번만' }] : []),
        { label: '주의', value: UNDOABLE_TEXT },
      ],
    });
  }
  if (cards.length > 1) await postMessage(deps.db, deps.redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: PICK_TEXT }, clientId: `calendar-pick:${crypto.randomUUID()}` });
  for (const card of cards) {
    await insertCalendarCard(deps, {
      userId: o.userId,
      taskId: o.taskId,
      kind: op === 'update' ? 'calendar_change' : 'calendar_delete',
      title: op === 'update' ? '일정을 바꿀까요?' : '일정을 지울까요?',
      approveLabel: op === 'update' ? '일정 바꾸기' : '일정 지우기',
      ...card,
    });
  }
  return { ok: true };
}
