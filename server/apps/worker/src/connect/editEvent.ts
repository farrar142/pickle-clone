// change_event·delete_event·respond_invite: 연결한 Google·Outlook 캘린더와 휴대폰 캘린더에서 서버가 일정을 찾는다(명세 15 §7, 21 §7).
import { hasCalendarDevice, postMessage } from '@pickle/events';
import { instantOf, wallTime, type CalendarWriteValues } from '@pickle/protocol';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { attendeeList, resolveAttendees, variants } from './attendees.js';
import { googleTimes, NOT_QUOTED_TEXT, oneLine, PLACE_MAX, quoted, READONLY_TEXT, shiftRule, TITLE_MAX, timeZoneOf, wall, whenText, writeValues, type Made, type ProposedEvent } from './calendarCard.js';
import { calendarConnections, GOOGLE_NAME, modeOf, openWriter, saidNow, seeded, settle, type LatestSaid, type Plan, type Settled, notifyRow } from './calendarRun.js';
import { DEVICE_FAILED_TEXT, DEVICE_NO_ANSWER_TEXT, DeviceCalendarSource, DeviceUnread, matches, sameEvent, wordsOf, type PhoneEvent } from './deviceCalendar.js';
import { agreesOnWhen, searchInQuote } from './evidence.js';
import type { GoogleBody, GoogleChange, GoogleEventFull } from './googleCalendar.js';
import type { CalendarEvent } from './mail.js';
import { openCalendarSource } from './sources.js';

export const NOT_FOUND_TEXT = '그 일정을 찾지 못했어요';
export const INVITE_NOT_FOUND_TEXT = '그 초대를 찾지 못했어요';
export const UNREAD_TEXT = '캘린더를 읽지 못했어요';
export const ATTENDEES_TEXT = '참석자가 있는 일정은 캘린더 앱에서 바꿔 주세요';
export const INVITE_APP_TEXT = '휴대폰 일정의 초대는 캘린더 앱에서 응답해 주세요';
export const APP_UPDATE_TEXT = '앱을 업데이트해 주세요';
export const PICK_TEXT = '일정이 여러 개예요. 맞는 일정의 단추를 눌러 주세요.';
export const UNDOABLE_TEXT = '되돌릴 수 없어요';
const PICK_MAX = 5;
const DAY = 24 * 60 * 60_000;
const SEARCH_DAYS = 90;

export type EditOp = 'update' | 'delete' | 'respond';

export interface EditRequest {
  userId: string;
  taskId?: string;
  said: string[];
  input: unknown;
  /** 채팅 차례의 가장 최근 말. 작업·예약에는 없다. */
  latest?: LatestSaid;
  /** 같은 호출을 다시 돌려도 한 번만 되게 하는 값. */
  seed?: string;
}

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

/** 일정을 사용자 시간대의 벽시계 꼴로. 카드에 보인다. */
export function shownEvent(ev: CalendarEvent, timeZone: string): ProposedEvent {
  const two = (at: Date) => wallTime(at, timeZone).toISOString().slice(0, 16);
  const raw = (ev as Partial<PhoneEvent>).raw;
  const start = ev.allDay ? (raw?.start.slice(0, 10) ?? two(ev.start).slice(0, 10)) : two(ev.start);
  const last = () => new Date(wall(raw?.end.slice(0, 10) ?? two(ev.end).slice(0, 10))! - DAY).toISOString().slice(0, 10);
  const end = ev.allDay ? last() : two(ev.end);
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

interface Target {
  ev: CalendarEvent;
  /** 구글이면 연결, 아니면 휴대폰이다. */
  connectionId?: string;
  /** 카드에 보이는 캘린더 이름. */
  calendarName?: string;
  phone?: PhoneEvent;
}

interface Found {
  targets: Target[];
  deviceId: string | null;
  /** 앱이 반복 일정 전체를 다룰 줄 안다. */
  series: boolean;
  /** 읽지 못한 곳이 있다: 하나뿐이라고 말할 수 없다. */
  unread: string | null;
}

async function search(deps: FeatureDeps, userId: string, s: Search, timeZone: string, withPhone: boolean): Promise<Found> {
  const range = rangeOf(deps, s, timeZone);
  const words = wordsOf(s.query);
  const out: Found = { targets: [], deviceId: null, series: false, unread: null };
  for (const { id, name } of await calendarConnections(deps, userId)) {
    try {
      const source = await openCalendarSource(deps, { userId, connectionId: id, context: '일정 찾기' });
      const events = await source.list({ ...range, text: s.query || undefined, limit: 50, timeZone });
      out.targets.push(...events.filter((ev) => matches(ev, words)).map((ev) => ({ ev, connectionId: id, calendarName: name })));
    } catch (e) {
      console.warn('[worker] 일정 찾기 실패', { error: (e as Error).name });
      out.unread = UNREAD_TEXT;
    }
  }
  if (withPhone && (await hasCalendarDevice(deps.db, userId))) {
    const source = new DeviceCalendarSource(deps, userId);
    try {
      const events = await source.list({ ...range, text: s.query, limit: 50, timeZone });
      out.deviceId = source.deviceId;
      out.series = source.series;
      // 휴대폰에 동기화된 구글 일정은 구글의 것을 남긴다.
      out.targets.push(...events.filter((ev) => !out.targets.some((t) => sameEvent(t.ev, ev))).map((ev) => ({ ev, phone: ev })));
    } catch (e) {
      if (!(e instanceof DeviceUnread)) throw e;
      out.unread = e.reason === 'failed' ? DEVICE_FAILED_TEXT : DEVICE_NO_ANSWER_TEXT;
    }
  }
  return out;
}

const line = (label: string, a: string, b: string) => ({ label, value: a === b ? a : `${a} → ${b}` });

interface Draft {
  target: Target;
  scope: 'this' | 'all';
  old: ProposedEvent;
  next: ProposedEvent;
  invite: string[];
}

function rowsOf(deps: FeatureDeps, d: Draft, recurring: boolean): Plan['rows'] {
  const year = deps.now().getUTCFullYear();
  const { old, next, target } = d;
  return [
    { label: '캘린더', value: target.phone?.raw.calendar ?? target.calendarName ?? GOOGLE_NAME },
    line('제목', old.title, next.title),
    line('시각', whenText(old, year), whenText(next, year)),
    ...(old.place || next.place ? [line('장소', old.place ?? '없음', next.place ?? '없음')] : []),
    ...(d.invite.length ? [{ label: '초대', value: d.invite.join(', ') }] : []),
    ...(recurring ? [{ label: '반복', value: d.scope === 'all' ? '전체' : '이번 한 번만', ours: true }] : []),
  ];
}

const recurringOf = (t: Target) => !!t.phone?.raw.recurring || !!t.ev.seriesId;
/** 알림을 받는 사람 수. 이미 있는 참석자에 새로 부르는 사람을 더하고 나는 뺀다. */
const notifiedOf = (d: Draft) => {
  const others = (d.target.ev.attendees ?? []).filter((a) => !a.self).map((a) => a.email.toLowerCase());
  const count = new Set([...others, ...d.invite.map((e) => e.toLowerCase())]).size;
  return count || (invitedOf(d.target) ? 1 : 0);
};
const invitedOf = (t: Target) => !!t.phone?.raw.hasAttendees || !!t.ev.invitedByOther || !!t.ev.attendees?.some((a) => !a.self);

/** 휴대폰 회차의 id 는 `일정:시작`(안드로이드)·`일정|시작`(아이폰)이다. */
const seriesKey = (t: Target) => (recurringOf(t) ? `${t.connectionId ?? ''}/${t.ev.seriesId ?? t.phone!.raw.id.replace(/[:|][^:|]*$/, '')}` : null);

/** 같은 반복 일정의 회차들은 하나로 묶는다. 남기는 것은 다음 회차, 없으면 마지막 회차다. */
function oneOfSeries(targets: Target[], now: Date): Target[] {
  return targets.filter((t) => {
    const key = seriesKey(t);
    if (key === null) return true;
    const same = targets.filter((x) => seriesKey(x) === key);
    return t === (same.find((x) => x.ev.start >= now) ?? same.at(-1));
  });
}

/** 원본 일정의 벽시계 시작·끝. */
function seriesTimes(master: GoogleEventFull, timeZone: string): { start: string; end: string } {
  const one = (v: GoogleEventFull['start']) => (v?.date ? v.date : wallTime(new Date(v!.dateTime!), timeZone).toISOString().slice(0, 16));
  const start = one(master.start);
  const end = master.end?.date ? new Date(wall(master.end.date)! - DAY).toISOString().slice(0, 10) : one(master.end);
  return { start, end };
}

/** 바뀐 칸만 담은 고치기와 그 앞 값. 전체면 [base] 가 원본 일정의 값이고 옮긴 만큼 함께 옮긴다. */
function patchOf(d: Draft, base: { start: string; end: string }, timeZone: string, current: GoogleEventFull | null): { body: GoogleBody; back: GoogleBody } {
  const { old, next, target } = d;
  const body: GoogleBody = {};
  const back: GoogleBody = {};
  if (next.title !== old.title) [body.summary, back.summary] = [next.title, target.ev.title];
  if (next.place !== old.place) [body.location, back.location] = [next.place, target.ev.place];
  if (next.start !== old.start || next.end !== old.end) {
    let { start, end } = next;
    if (d.scope === 'all') {
      const length = wall(next.end)! - wall(next.start)!;
      const moved = wall(base.start)! + (wall(next.start)! - wall(old.start)!);
      const cut = start.length;
      start = new Date(moved).toISOString().slice(0, cut);
      end = new Date(moved + length).toISOString().slice(0, cut);
      const days = Math.round((wall(next.start.slice(0, 10))! - wall(old.start.slice(0, 10))!) / DAY);
      if (days !== 0 && current?.recurrence) {
        body.recurrence = current.recurrence.map((r) => shiftRule(r, days));
        back.recurrence = current.recurrence;
      }
    }
    Object.assign(body, googleTimes(start, end, timeZone));
    Object.assign(back, googleTimes(base.start, base.end, timeZone));
  }
  if (d.invite.length) {
    // 참석자 목록은 통째로 바뀌므로 읽은 칸을 그대로 보낸다.
    const before = current?.attendees ?? [];
    body.attendees = [...before, ...d.invite.filter((e) => !before.some((a) => a.email?.toLowerCase() === e)).map((email) => ({ email }))];
    back.attendees = before;
  }
  return { body, back };
}

async function googleChange(deps: FeatureDeps, userId: string, op: 'update' | 'delete', d: Draft, timeZone: string): Promise<GoogleChange> {
  const { ev, connectionId } = d.target;
  const eventId = d.scope === 'all' && ev.seriesId ? ev.seriesId : ev.id;
  const notify = invitedOf(d.target) || d.invite.length > 0;
  if (op === 'delete') return { op: 'remove', eventId, notify };
  // 반복 전체는 원본 일정의 값이, 초대는 지금의 참석자가 있어야 한다.
  const current = d.scope === 'all' || d.invite.length ? await (await openWriter(deps, userId, connectionId!, '일정 읽기')).get(eventId) : null;
  const base = d.scope === 'all' ? seriesTimes(current!, timeZone) : d.old;
  return { op: 'patch', eventId, notify, ...patchOf(d, base, timeZone, current) };
}

function phoneTarget(op: 'update' | 'delete', d: Draft, deviceId: string, timeZone: string): NonNullable<Plan['payload']['device']> {
  const ev = d.target.phone!;
  const before: CalendarWriteValues = { title: ev.title, start: ev.raw.start, end: ev.raw.end, allDay: ev.allDay, location: ev.place };
  // 바꾸지 않은 값은 카드에 줄여 보인 것이 아니라 앞 값을 그대로 쓴다.
  const values = () => {
    const made = writeValues(d.next, timeZone);
    const sameTime = d.next.start === d.old.start && d.next.end === d.old.end;
    return {
      ...made,
      ...(sameTime ? { start: before.start, end: before.end, allDay: before.allDay } : {}),
      title: d.next.title === d.old.title ? before.title : d.next.title,
      location: d.next.place === d.old.place ? before.location : d.next.place,
      memo: null,
    };
  };
  return { deviceId, calendarId: ev.raw.calendarId, eventId: ev.raw.id, before, values: op === 'update' ? values() : null, ...(d.scope === 'all' ? { scope: 'all' as const } : {}) };
}

const RESPONSES = { accept: 'accepted', decline: 'declined', tentative: 'tentative' } as const;
const RESPONSE_TEXT = { accept: ['초대를 수락할까요?', '수락', '초대를 수락했어요'], decline: ['초대를 거절할까요?', '거절', '초대를 거절했어요'], tentative: ['초대에 「미정」으로 답할까요?', '미정으로 답하기', '초대에 「미정」으로 답했어요'] } as const;

const ASKS = '먼저 묻는 설정';

export async function editOne(deps: FeatureDeps, op: EditOp, o: EditRequest): Promise<Made> {
  if (!quoted(o.input, o.said)) return { ok: false, text: NOT_QUOTED_TEXT };
  const s = searchOf(o.input);
  if (!s.query && !s.date) return { ok: false, text: 'query(일정 제목의 낱말)나 date(YYYY-MM-DD)가 있어야 찾는다. 모르면 사용자에게 묻는다.' };
  const i = (o.input ?? {}) as { response?: unknown; scope?: unknown };
  const response = typeof i.response === 'string' && i.response in RESPONSES ? (i.response as keyof typeof RESPONSES) : null;
  if (op === 'respond' && !response) return { ok: false, text: 'response 는 accept·decline·tentative 가운데 하나다.' };
  const timeZone = await timeZoneOf(deps, o.userId);
  const found = await search(deps, o.userId, s, timeZone, true);

  let targets = found.targets;
  if (op === 'respond') {
    const invites = targets.filter((t) => t.connectionId && t.ev.attendees?.some((a) => a.self) && invitedOf(t));
    if (invites.length === 0) return say(found.unread ?? (targets.some((t) => t.phone?.raw.hasAttendees) ? INVITE_APP_TEXT : INVITE_NOT_FOUND_TEXT));
    targets = invites;
  } else {
    if (targets.length === 0) return say(found.unread ?? NOT_FOUND_TEXT);
    targets = targets.filter((t) => !t.ev.readonly && (!t.phone || t.phone.raw.writable));
    if (targets.length === 0) return say(READONLY_TEXT);
    targets = targets.filter((t) => !t.phone?.raw.hasAttendees);
    if (targets.length === 0) return say(ATTENDEES_TEXT);
  }
  targets = oneOfSeries(targets, deps.now());
  if (targets.length > PICK_MAX) return { ok: false, text: '맞는 일정이 너무 많다. 어느 날의 일정인지 사용자에게 묻는다.' };

  const wanted = op === 'update' ? attendeeList(o.input) : [];
  let invites: string[][] = [[]];
  if (wanted.length) {
    if (targets.every((t) => t.phone)) return say(ATTENDEES_TEXT);
    targets = targets.filter((t) => !t.phone);
    const resolved = await resolveAttendees(deps, o.userId, wanted, o.said);
    if (!resolved.ok) return { ok: false, text: resolved.text, say: resolved.say };
    invites = variants(resolved.choices);
  }

  const scope = i.scope === 'all' ? 'all' : i.scope === 'this' ? 'this' : null;
  const drafts: Draft[] = [];
  for (const target of targets) {
    const old = shownEvent(target.ev, timeZone);
    const next = op === 'update' ? (changed(old, o.input) ?? (wanted.length ? old : null)) : old;
    if (!next) return { ok: false, text: '바뀌는 것이 없다. 무엇을 어떻게 바꿀지 사용자에게 묻는다.' };
    // 반복 일정은 이번만·전체를 고른다. 말하지 않았으면 둘 다 올린다.
    const scopes: Array<'this' | 'all'> = op === 'respond' || !recurringOf(target) ? ['this'] : scope ? [scope] : ['this', 'all'];
    if (target.phone && scopes.includes('all') && !found.series) {
      if (scope === 'all') return say(APP_UPDATE_TEXT);
      scopes.splice(scopes.indexOf('all'), 1);
    }
    for (const each of scopes) for (const invite of invites) drafts.push({ target, scope: each, old, next, invite });
  }

  const quote = saidNow(o.latest, o.input);
  const sure = (d: Draft) =>
    !!quote && !found.unread && searchInQuote(quote, s, deps.now(), timeZone) && agreesOnWhen(o.latest!.text, [d.old.start, d.next.start], deps.now(), timeZone);
  const plans: Plan[] = [];
  for (const d of drafts) {
    const { connectionId } = d.target;
    const recurring = recurringOf(d.target);
    const key = op === 'respond' ? 'inviteReply' : op === 'update' ? 'eventChange' : 'eventDelete';
    const forever = op === 'delete' && !!d.target.phone;
    const block =
      drafts.length > 1
        ? recurring
          ? '반복 일정'
          : '여러 건'
        : op !== 'respond' && (invitedOf(d.target) || d.invite.length > 0)
          ? '참석자가 있는 일정'
          : recurring
            ? '반복 일정'
            : forever
              ? UNDOABLE_TEXT
              : (await modeOf(deps, o.userId, connectionId, key)) === 'ask'
                ? ASKS
                : !sure(d)
                  ? '단추로 확인'
                  : null;
    const notified = op === 'respond' ? 0 : notifiedOf(d);
    const rows = [
      ...rowsOf(deps, d, recurring),
      ...(notified ? [notifyRow(notified)] : []),
      ...((d.target.phone && block !== null) || (recurring && d.scope === 'all') ? [{ label: '주의', value: UNDOABLE_TEXT, ours: true }] : []),
    ];
    if (op === 'respond') {
      const [title, approveLabel, done] = RESPONSE_TEXT[response!];
      plans.push({
        kind: 'calendar_change',
        payload: { connectionId: connectionId!, google: { op: 'respond', eventId: d.target.ev.id, response: RESPONSES[response!] }, event: d.next, timeZone, sender: null },
        rows,
        title,
        approveLabel,
        done,
        block,
      });
      continue;
    }
    plans.push({
      kind: op === 'update' ? 'calendar_change' : 'calendar_delete',
      payload: {
        ...(connectionId ? { connectionId, google: await googleChange(deps, o.userId, op, d, timeZone) } : { device: phoneTarget(op, d, found.deviceId!, timeZone) }),
        event: d.next,
        timeZone,
        sender: null,
      },
      rows,
      title: op === 'update' ? '일정을 바꿀까요?' : '일정을 지울까요?',
      approveLabel: op === 'update' ? '일정 바꾸기' : '일정 지우기',
      done: op === 'update' ? '일정을 바꿨어요' : '일정을 지웠어요',
      block,
    });
  }
  if (plans.length > 1) await postMessage(deps.db, deps.redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: PICK_TEXT }, clientId: `calendar-pick:${seeded(o.seed ?? JSON.stringify(o.input))}` });
  let last: Settled | null = null;
  for (const plan of plans) {
    last = await settle(deps, o, plan);
    if (!last.ok) return last;
  }
  return last as Made;
}
