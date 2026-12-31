// 캘린더 확인 카드의 일정 꼴과 카드 만들기(명세 06 §4, 15 §7). 넣기와 고치기·지우기가 함께 쓴다.
import { and, eq, sql } from 'drizzle-orm';
import { pendingActions, users } from '@pickle/db';
import { insertCard, publishEnvelope } from '@pickle/events';
import { CALENDAR_ADD_CARD_REF, DEFAULT_TIME_ZONE, instantOf, type CalendarAddCardState, type CalendarWriteValues } from '@pickle/protocol';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import type { GoogleChange, GoogleTime } from './googleCalendar.js';

export const TITLE_MAX = 40;
export const PLACE_MAX = 30;
const MEMO_MAX = 200;
const CARD_TTL_MS = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;
export const DAY = 24 * HOUR;
export const READONLY_TEXT = '읽기만 되는 캘린더라 바꿀 수 없어요';
export const CALENDAR_KINDS = ['calendar_add', 'calendar_change', 'calendar_delete'] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];
/** 시각은 사용자 시간대의 벽시계 글이다. `YYYY-MM-DD` 면 종일이고 `end` 는 마지막 날이다. */
export interface ProposedEvent {
  title: string;
  start: string;
  end: string;
  place: string | null;
  memo?: string;
  /** 초대할 주소. 구글에만. */
  attendees?: string[];
  /** 반복 규칙(`FREQ=…`). */
  repeat?: string;
}

/** 휴대폰에 쓸 곳과 값. `before` 는 고치기·지우기의 앞 값이다. */
export interface PhoneTarget {
  deviceId: string;
  calendarId: string;
  eventId: string | null;
  before: CalendarWriteValues | null;
  values: (CalendarWriteValues & { memo: string | null }) | null;
  scope?: 'all';
}

/** 캘린더 확인 카드 행의 payload. 끊으면 비운다. */
export interface CalendarAddPayload {
  /** 구글에 쓰는 카드만. */
  connectionId?: string;
  /** 구글에 할 일. 넣기 카드에 없으면 [event] 를 넣는다. */
  google?: GoogleChange;
  /** 카드 없이 한 일을 되돌리는 카드. */
  undo?: true;
  /** 휴대폰에 쓰는 카드만. */
  device?: PhoneTarget;
  event: ProposedEvent;
  timeZone: string;
  /** 메일에서 온 것이면 보낸이. */
  sender: string | null;
  /** api 가 승인하며 적는다. */
  approvedAt?: string;
}

export const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
/** 벽시계 글을 UTC 로 읽은 ms. 없는 날짜(2월 30일)면 null. */
export function wall(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const full = DATE.test(v) ? `${v}T00:00` : DATE_TIME.test(v) ? v : null;
  const ms = full ? Date.parse(`${full}:00Z`) : NaN;
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 16) !== full ? null : ms;
}

export const oneLine = (v: unknown, max: number): string => {
  const line = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return [...line].length > max ? `${[...line].slice(0, max - 1).join('')}…` : line;
};

/** 모델이 낸 값을 정해진 꼴로. 제목이나 시작이 없으면 null. 끝이 없거나 어긋나면 한 시간(종일이면 그날). */
export function parseEvent(input: unknown): ProposedEvent | null {
  const i = (input ?? {}) as Record<string, unknown>;
  const title = oneLine(i.title, TITLE_MAX);
  const from = wall(i.start);
  if (!title || from === null) return null;
  const start = i.start as string;
  const allDay = DATE.test(start);
  const to = typeof i.end === 'string' && DATE.test(i.end) === allDay ? wall(i.end) : null;
  const end = to !== null && (allDay ? to >= from : to > from) ? (i.end as string) : allDay ? start : new Date(from + HOUR).toISOString().slice(0, 16);
  const memo = oneLine(i.memo, MEMO_MAX);
  const repeat = parseRepeat(i.repeat);
  return { title, start, end, place: oneLine(i.place, PLACE_MAX) || null, ...(memo ? { memo } : {}), ...(repeat ? { repeat } : {}) };
}

const RULE = /^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;INTERVAL=[1-9]\d?)?(;(COUNT=[1-9]\d{0,2}|UNTIL=\d{8}(T\d{6}Z)?))?(;BYDAY=([1-5]|-1)?(MO|TU|WE|TH|FR|SA|SU)(,([1-5]|-1)?(MO|TU|WE|TH|FR|SA|SU))*)?(;BYMONTHDAY=([1-9]|[12]\d|3[01]|-1))?$/;
export function parseRepeat(v: unknown): string | undefined {
  const rule = typeof v === 'string' ? v.trim().replace(/^RRULE:/i, '').toUpperCase() : '';
  // 조각의 차례는 정하지 않는다. FREQ 를 앞에 두고 아는 차례로 맞춘다.
  const order = ['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY'];
  const sorted = rule.split(';').filter(Boolean).sort((a, b) => order.indexOf(a.split('=')[0]!) - order.indexOf(b.split('=')[0]!)).join(';');
  return RULE.test(sorted) ? sorted : undefined;
}

/** 카드에 보이는 반복 글. */
export function repeatText(rule: string): string {
  const part = Object.fromEntries(rule.split(';').map((p) => p.split('=') as [string, string]));
  const every = Number(part.INTERVAL ?? 1);
  const unit = ({ DAILY: ['매일', '일'], WEEKLY: ['매주', '주'], MONTHLY: ['매월', '개월'], YEARLY: ['매년', '년'] } as const)[part.FREQ as 'DAILY'];
  const days = part.BYDAY?.split(',').map((d) => `${d.length > 2 ? (d.startsWith('-') ? '마지막 ' : `${d[0]}번째 `) : ''}${({ MO: '월', TU: '화', WE: '수', TH: '목', FR: '금', SA: '토', SU: '일' } as Record<string, string>)[d.slice(-2)]}요일`) ?? [];
  const until = part.UNTIL ? `${Number(part.UNTIL.slice(4, 6))}월 ${Number(part.UNTIL.slice(6, 8))}일까지` : part.COUNT ? `${part.COUNT}번` : '';
  // 마디를 「 · 」로 이어야 마디마다 옮긴다.
  return [every === 1 ? unit[0] : `${every}${unit[1]}마다`, ...days, until].filter(Boolean).join(' · ');
}

const WEEK = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** 반복 전체를 [days] 일 옮길 때 규칙의 요일·날짜도 함께 옮긴다. */
export function shiftRule(rule: string, days: number): string {
  return rule
    .replace(/(BYDAY=)([^;]+)/, (_, key: string, list: string) => key + list.replace(/SU|MO|TU|WE|TH|FR|SA/g, (d) => WEEK[(((WEEK.indexOf(d) + days) % 7) + 7) % 7]!))
    .replace(/(BYMONTHDAY=)(\d+)/, (all, key: string, day: string) => (Number(day) + days >= 1 && Number(day) + days <= 31 ? key + (Number(day) + days) : all));
}

/** 구글 일정의 시작·끝 칸. 종일의 끝은 마지막 날의 다음 날이다. */
export function googleTimes(start: string, end: string, timeZone: string): { start: GoogleTime; end: GoogleTime } {
  const timed = (v: string): GoogleTime => ({ date: null, dateTime: `${v}:00`, timeZone });
  const day = (v: string): GoogleTime => ({ date: v, dateTime: null, timeZone: null });
  return DATE.test(start) ? { start: day(start), end: day(nextDay(end)) } : { start: timed(start), end: timed(end) };
}

/** 사용자가 말한 것만 담은 새 구글 일정. */
export function googleInsert(eventId: string, e: ProposedEvent, timeZone: string): GoogleChange {
  return {
    op: 'insert',
    eventId,
    notify: !!e.attendees?.length,
    body: {
      summary: e.title,
      ...(e.place ? { location: e.place } : {}),
      ...(e.memo ? { description: e.memo } : {}),
      ...googleTimes(e.start, e.end, timeZone),
      ...(e.repeat ? { recurrence: [`RRULE:${e.repeat}`] } : {}),
      ...(e.attendees?.length ? { attendees: e.attendees.map((email) => ({ email })) } : {}),
    },
  };
}

/** 「12월 24일 (목) 15:00 ~ 16:00」. 올해가 아니면 연도를 붙인다. */
export function whenText(e: ProposedEvent, thisYear: number): string {
  const day = (v: string) => {
    const d = new Date(wall(v)!);
    const year = d.getUTCFullYear() === thisYear ? '' : `${d.getUTCFullYear()}년 `;
    return `${year}${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${'일월화수목금토'[d.getUTCDay()]})`;
  };
  if (DATE.test(e.start)) return e.end === e.start ? `${day(e.start)} 종일` : `${day(e.start)} ~ ${day(e.end)} 종일`;
  const time = (v: string) => v.slice(11);
  return e.start.slice(0, 10) === e.end.slice(0, 10) ? `${day(e.start)} ${time(e.start)} ~ ${time(e.end)}` : `${day(e.start)} ${time(e.start)} ~ ${day(e.end)} ${time(e.end)}`;
}

export async function timeZoneOf(deps: FeatureDeps, userId: string): Promise<string> {
  const [u] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1);
  return u?.timezone ?? DEFAULT_TIME_ZONE;
}

export const nextDay = (date: string) => new Date(wall(date)! + DAY).toISOString().slice(0, 10);

/** 사용자 시간대의 벽시계 일정을 휴대폰에 쓰는 값으로. 종일의 끝은 마지막 날의 다음 날이다. */
export function writeValues(e: ProposedEvent, timeZone: string): CalendarWriteValues {
  const allDay = DATE.test(e.start);
  const instant = (v: string) => instantOf(new Date(wall(v)!), timeZone).toISOString();
  return { title: e.title, start: allDay ? e.start : instant(e.start), end: allDay ? nextDay(e.end) : instant(e.end), allDay, location: e.place, ...(e.repeat ? { rrule: e.repeat } : {}) };
}

/** 확인 카드 한 장. 같은 [same] 의 열린 카드가 있으면 더 만들지 않는다. */
export async function insertCalendarCard(
  deps: FeatureDeps,
  o: { userId: string; taskId?: string; kind: CalendarKind; payload: CalendarAddPayload; title: string; rows: CalendarAddCardState['rows']; approveLabel: string; quote?: string | null; source?: string | null; statusText?: string },
): Promise<void> {
  const same = { event: o.payload.event, ...(o.payload.device ? { device: o.payload.device } : {}), ...(o.payload.google ? { google: o.payload.google } : {}) };
  const envs = await deps.db.transaction(async (tx) => {
    const [open] = await tx
      .select({ id: pendingActions.id })
      .from(pendingActions)
      .where(and(eq(pendingActions.userId, o.userId), eq(pendingActions.kind, o.kind), eq(pendingActions.state, 'open'), sql`${pendingActions.payload} @> ${JSON.stringify(same)}::jsonb`))
      .limit(1);
    if (open) return [];
    const [action] = await tx
      .insert(pendingActions)
      .values({ userId: o.userId, kind: o.kind, payload: o.payload, taskId: o.taskId ?? null, expiresAt: new Date(deps.now().getTime() + CARD_TTL_MS) })
      .returning();
    const state: CalendarAddCardState = {
      actionId: action!.id,
      version: 0,
      title: o.title,
      rows: o.rows,
      source: o.source ?? null,
      quote: o.quote ?? null,
      approveLabel: o.approveLabel,
      status: 'open',
      statusText: o.statusText ?? null,
      ...(o.payload.undo ? { undo: true } : {}),
    };
    return (await insertCard(tx, { userId: o.userId, actionId: action!.id, bundleRef: CALENDAR_ADD_CARD_REF, state })).envs;
  });
  for (const env of envs) await publishEnvelope(deps.redis, o.userId, env);
}

/** `say` 는 모델이 옮기지 않고 서버가 말풍선으로 내는 말이다. */
export type Made = { ok: true; done?: boolean; why?: string } | { ok: false; text: string; say?: boolean };

export const NOT_QUOTED_TEXT = 'quote 가 사용자의 최근 말에 없어 실행하지 않았다. 사용자의 말을 그대로 옮긴다.';
export function quoted(input: unknown, said: string[]): boolean {
  const raw = (input as { quote?: unknown } | null)?.quote;
  const quote = typeof raw === 'string' ? raw.trim() : '';
  return quote.length >= 2 && said.some((s) => s.includes(quote));
}

