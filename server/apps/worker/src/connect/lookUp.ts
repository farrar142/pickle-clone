// 켠 연결에서 메일·일정을 찾아 읽는 모델에 줄 줄로 만든다(명세 06 §4).
import { and, eq } from 'drizzle-orm';
import { connections, users } from '@pickle/db';
import { material } from '@pickle/agent';
import { DEFAULT_TIME_ZONE, FINANCE_LOOK_KINDS, instantOf, PHONE_LOOK_KINDS, wallTime, type FinanceLookKind, type PhoneLookKind } from '@pickle/protocol';
import { isPhoneShared, phoneLines, readPhone } from '@pickle/core/connect/phoneData.js';
import { financeLines } from '@pickle/core/connect/finance/read.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import type { ConnectedRead } from '@pickle/core/connect/read.js';
import { ConnectionClosed } from '@pickle/core/connect/google.js';
import type { CalendarEvent, CheckableMail, MailMessage } from './mail.js';
import { maskOutside, outsideLine } from '@pickle/core/connect/mask.js';
import { openCalendarSource, openMailSource, providerOf } from './sources.js';
import { hasCalendarDevice } from '@pickle/events';
import { DeviceCalendarSource, DeviceUnread, mergeEvents, nearest, PHONE_UNREAD_TEXT } from './deviceCalendar.js';

export const BODY_LIMIT = 4_000;
/** 본문을 다 합친 상한(로컬 모델의 문맥에 들어가는 크기). */
const BODIES_LIMIT = 16_000;
const DAY = 24 * 60 * 60_000;
const MAIL_DAYS = 90;
const CALENDAR_AHEAD_DAYS = 30;

export interface LookUpArgs {
  kind: 'mail' | 'calendar' | PhoneLookKind | FinanceLookKind;
  query?: string;
  from?: string;
  to?: string;
  /** 메일에서 찾은 것으로 답하지 않고 일정 카드를 띄운다. */
  purpose?: 'add_event';
}

/** 네이버 메일의 찾기는 본문을 보지 않는다. 못 찾은 것을 없다고 말하지 않게 답에 붙인다. */
export const NAVER_SCOPE_TEXT = '네이버 메일은 보낸이·제목·날짜로만 찾았고 본문 낱말로는 찾지 못해요. 보낸이나 제목, 받은 때를 알려 주시면 메일을 읽어 볼게요.';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isFinanceLook = (kind: unknown): kind is FinanceLookKind => FINANCE_LOOK_KINDS.includes(kind as FinanceLookKind);
const isPhoneLook = (kind: unknown): kind is PhoneLookKind => PHONE_LOOK_KINDS.includes(kind as PhoneLookKind);

export function parseLookUp(input: unknown): LookUpArgs | null {
  const i = (input ?? {}) as Record<string, unknown>;
  if (i.kind !== 'mail' && i.kind !== 'calendar' && !isPhoneLook(i.kind) && !isFinanceLook(i.kind)) return null;
  const date = (v: unknown) => (typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined);
  const query = typeof i.query === 'string' ? i.query.trim().slice(0, 100) : '';
  return { kind: i.kind as LookUpArgs['kind'], ...(query ? { query } : {}), ...(date(i.from) ? { from: date(i.from) } : {}), ...(date(i.to) ? { to: date(i.to) } : {}), ...(i.purpose === 'add_event' && i.kind === 'mail' ? { purpose: 'add_event' as const } : {}) };
}

/** 사용자 시간대의 날짜 범위를 시각으로. 비운 쪽은 undefined. */
function rangeOf(args: LookUpArgs, timeZone: string): { from?: Date; to?: Date } {
  const start = (d: string, plus = 0) => instantOf(new Date(Date.parse(`${d}T00:00:00Z`) + plus * DAY), timeZone);
  return { ...(args.from ? { from: start(args.from) } : {}), ...(args.to ? { to: start(args.to, 1) } : {}) };
}

const two = (n: number) => String(n).padStart(2, '0');
function localTime(at: Date, timeZone: string, dayOnly = false): string {
  const w = wallTime(at, timeZone);
  const day = `${w.getUTCFullYear()}-${two(w.getUTCMonth() + 1)}-${two(w.getUTCDate())} (${'일월화수목금토'[w.getUTCDay()]})`;
  return dayOnly ? day : `${day} ${two(w.getUTCHours())}:${two(w.getUTCMinutes())}`;
}

/** 모델에 함께 넣는 메일 [count]통의 본문 하나의 길이. */
export const mailShare = (count: number): number => Math.min(BODY_LIMIT, Math.floor(BODIES_LIMIT / Math.max(1, count)));

export const mailLines = (mails: MailMessage[], timeZone: string): string[] => {
  const each = mailShare(mails.length);
  return mails.map((m, n) => {
    const body = maskOutside(m.body || m.snippet).slice(0, each);
    return `${n + 1}. ${m.fromMe ? '내가 보낸 메일' : '받은 메일'} · ${localTime(m.date, timeZone)}\n${material(`보낸이: ${outsideLine(m.from, 120)}\n제목: ${outsideLine(m.subject, 200)}\n${body}`)}`;
  });
};

export const eventLines = (events: CalendarEvent[], timeZone: string): string[] =>
  events.map((ev) => {
    // 종일 일정의 끝은 다음 날 0시다.
    const when = ev.allDay ? `${localTime(ev.start, timeZone, true)} 종일${ev.end.getTime() - ev.start.getTime() > DAY ? ` ~ ${localTime(new Date(ev.end.getTime() - 1), timeZone, true)}` : ''}` : `${localTime(ev.start, timeZone)} ~ ${localTime(ev.end, timeZone)}`;
    return `- ${when} ${material(`${outsideLine(ev.title, 100)}${ev.place ? ` · 장소: ${outsideLine(ev.place, 100)}` : ''}`)}`;
  });

/**
 * 켠 연결과 휴대폰 캘린더에서 찾는다. 열 수 있는 곳이 하나도 없으면 그 까닭을 던진다.
 * 답 끝에 서버가 붙일 말은 [notes] 에 더한다.
 */
export async function searchConnections(deps: FeatureDeps, userId: string, args: LookUpArgs, timeZone: string, seen?: CheckableMail[], notes: string[] = [], forPeer = false, found?: CalendarEvent[]): Promise<string[]> {
  // 상대의 피클은 `peerFinance` 로만 읽는다.
  if (isFinanceLook(args.kind)) return financeLines(deps, userId, { ...args, kind: args.kind }, forPeer);
  if (isPhoneLook(args.kind)) {
    const got = await readPhone(deps, userId, args.kind, args);
    if (got.status !== 'done') throw new DeviceUnread(got.status, true);
    return phoneLines(args.kind, got.items, timeZone);
  }
  const on = args.kind === 'mail' ? connections.mailOn : connections.calendarOn;
  const rows = await deps.db.select({ id: connections.id }).from(connections).where(and(eq(connections.userId, userId), eq(connections.status, 'connected'), eq(on, true), ...(forPeer ? [eq(connections.peerShare, 'by_level')] : [])));
  // 상대에게는 주인이 「공개 범위에 따라」로 둔 휴대폰 일정만 읽는다.
  const phone = args.kind === 'calendar' && (!forPeer || (await isPhoneShared(deps.db, userId, 'calendar'))) && (await hasCalendarDevice(deps.db, userId));
  if (rows.length === 0 && !phone) throw new ConnectionClosed('gone');
  const now = deps.now();
  const range = rangeOf(args, timeZone);
  const mails: Array<MailMessage & { connectionId: string }> = [];
  const events: CalendarEvent[] = [];
  let closed: unknown;
  let opened = 0;
  let naverQueried = false;
  for (const { id } of rows) {
    const request = { userId, connectionId: id, context: args.kind === 'mail' ? '메일 찾기' : '일정 찾기' };
    try {
      if (args.kind === 'mail') {
        naverQueried ||= !!args.query && (await providerOf(deps, request)) === 'naver';
        const source = await openMailSource(deps, request);
        try {
          const ids = await source.list({ box: 'all', text: args.query, since: range.from ?? new Date(now.getTime() - MAIL_DAYS * DAY), until: range.to, limit: deps.connect.read.lookUpMails });
          for (const mailId of ids) {
            const mail = await source.message(mailId);
            if (mail) mails.push({ ...mail, connectionId: id });
          }
        } finally {
          await source.close();
        }
      } else {
        const source = await openCalendarSource(deps, request);
        const from = range.from ?? (range.to && range.to <= now ? new Date(range.to.getTime() - MAIL_DAYS * DAY) : new Date(now.getTime() - (args.query ? MAIL_DAYS * DAY : 0)));
        const to = range.to ?? new Date(Math.max(now.getTime(), from.getTime()) + (args.query ? MAIL_DAYS : CALENDAR_AHEAD_DAYS) * DAY);
        events.push(...(await source.list({ from, to, text: args.query, limit: deps.connect.read.lookUpEvents, timeZone })));
      }
      opened += 1;
    } catch (e) {
      closed = e;
    }
  }
  let merged = events;
  let truncated = false;
  if (phone) {
    const source = new DeviceCalendarSource(deps, userId);
    const from = range.from ?? new Date(Math.min(now.getTime(), range.to?.getTime() ?? now.getTime()) - MAIL_DAYS * DAY);
    const to = range.to ?? new Date(Math.max(now.getTime(), from.getTime()) + MAIL_DAYS * DAY);
    try {
      // 말한 것이 없으면 읽기는 앞뒤 90일이고, 답에는 앞으로의 것을 먼저 싣는다.
      const found = await source.list({ from, to, text: args.query, limit: Number.MAX_SAFE_INTEGER, timeZone });
      const ahead = !range.from && !range.to && !args.query ? found.filter((ev) => ev.end > now && ev.start.getTime() < now.getTime() + CALENDAR_AHEAD_DAYS * DAY) : found;
      merged = mergeEvents(events, ahead);
      truncated = source.truncated;
      opened += 1;
    } catch (e) {
      if (!(e instanceof DeviceUnread)) throw e;
      if (opened > 0) notes.push(PHONE_UNREAD_TEXT);
      else closed = closed ?? e;
    }
  }
  if (opened === 0) throw closed;
  if (args.kind === 'mail') {
    const shown = mails.sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, deps.connect.read.lookUpMails);
    seen?.push(...shown);
    if (naverQueried && shown.length === 0) notes.push(NAVER_SCOPE_TEXT);
    return mailLines(shown, timeZone);
  }
  found?.push(...merged);
  return [...eventLines(nearest(merged, deps.connect.read.lookUpEvents, now), timeZone), ...(truncated ? ['(일정이 많아 지금에 가까운 것만 봤다)'] : [])];
}

/** 상대와 말하는 피클의 읽기: 공개 범위에 따르는 연결만 본다(명세 21 §4). */
export async function peerLookUp(deps: FeatureDeps, userId: string, args: ConnectedRead): Promise<string[]> {
  const [u] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1);
  const timeZone = u?.timezone ?? DEFAULT_TIME_ZONE;
  const { kind, at, only, ...rest } = args;
  // 휴대폰 연락처는 여기서 읽지 않는다(peer/phoneContacts).
  if (kind === 'contacts') return [];
  if (kind !== 'availability') return searchConnections(deps, userId, { kind, ...rest }, timeZone, undefined, [], true);
  return availability(deps, userId, { at, only, from: rest.from, to: rest.to }, timeZone);
}

/** 되는지를 볼 때 약속 하나가 차지한다고 보는 시간. */
const SLOT_MS = 60 * 60_000;

/** 일정의 내용 없이 차 있는 시간만 낸다. [o.only] 면 [o.at] 이 되는지만 답한다. */
async function availability(deps: FeatureDeps, userId: string, o: { at?: string; only?: 'at'; from?: string; to?: string }, timeZone: string): Promise<string[]> {
  const at = o.at && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(o.at) && !Number.isNaN(Date.parse(`${o.at}Z`)) ? o.at : undefined;
  if (o.only && !at) return ['(at 에 볼 시각을 YYYY-MM-DDTHH:mm 으로 적는다)'];
  const range = at ? { from: at.slice(0, 10), to: at.slice(0, 10) } : { ...(o.from ? { from: o.from } : {}), ...(o.to ? { to: o.to } : {}) };
  const events: CalendarEvent[] = [];
  await searchConnections(deps, userId, { kind: 'calendar', ...range }, timeZone, undefined, [], true, events);
  if (at) {
    const start = instantOf(new Date(Date.parse(`${at}Z`)), timeZone);
    const busy = events.some((ev) => ev.start.getTime() < start.getTime() + SLOT_MS && ev.end > start);
    return [`${localTime(start, timeZone)}: ${busy ? '일정이 있다' : '비어 있다'}`];
  }
  if (!events.length) return ['(그 기간에는 일정이 없다)'];
  return nearest(events, deps.connect.read.lookUpEvents, deps.now()).map((ev) => `- ${ev.allDay ? `${localTime(ev.start, timeZone, true)} 종일` : `${localTime(ev.start, timeZone)} ~ ${localTime(ev.end, timeZone)}`} 일정 있음`);
}
