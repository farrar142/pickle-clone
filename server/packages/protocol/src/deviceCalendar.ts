// 휴대폰 캘린더의 기기 요청(명세 15 §7). 앱의 `DeviceCalendar.kt` 와 같은 꼴이다.
export const CALENDAR_LIST = 'calendar.list';
export const CALENDAR_WRITE = 'calendar.write';
export const DEVICE_EVENT_LIMIT = 500;

/** 시각은 ISO 순간이고, 종일이면 `YYYY-MM-DD` 이며 `end` 는 마지막 날의 다음 날이다. */
export interface DeviceCalendarEvent {
  id: string;
  calendarId: string;
  calendar: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  hasAttendees: boolean;
  recurring: boolean;
  writable: boolean;
}

export interface DeviceCalendarInfo {
  id: string;
  name: string;
  writable: boolean;
  primary: boolean;
}

export interface CalendarListParams {
  from: string;
  to: string;
  limit: number;
}

export interface CalendarListResult {
  events: DeviceCalendarEvent[];
  calendars: DeviceCalendarInfo[];
  truncated: boolean;
  /** 앱이 반복 일정 만들기와 전체 고치기·지우기를 안다. 지난 앱에는 없다. */
  series: boolean;
}

export interface CalendarWriteValues {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  /** 만들기의 반복 규칙(`FREQ=…`). */
  rrule?: string;
}

export interface CalendarWriteParams {
  /** 확인 카드의 id. 앱은 쓴 id 를 남겨 두 번 쓰지 않는다. */
  actionId: string;
  op: 'create' | 'update' | 'delete';
  /** 이때가 지났으면 쓰지 않는다. */
  expiresAt: string;
  timeZone: string;
  calendarId: string;
  eventId: string | null;
  /** 고치기·지우기: 카드를 만들 때의 값. 달라졌으면 쓰지 않는다. */
  before: CalendarWriteValues | null;
  values: (CalendarWriteValues & { memo: string | null }) | null;
  /** 반복 일정 전체를 고치거나 지운다. 없으면 그 한 번만. */
  scope?: 'all';
}

/** 쓰지 못한 답의 `result.reason`. */
export const CALENDAR_WRITE_REASONS = ['changed', 'expired', 'readonly', 'attendees', 'denied'] as const;
export type CalendarWriteReason = (typeof CALENDAR_WRITE_REASONS)[number];

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const when = (v: unknown): v is string => str(v) && !Number.isNaN(Date.parse(v));

/** 앱의 답을 확인한다. 꼴이 어긋난 일정은 뺀다. 목록이 아니면 null. */
export function parseCalendarList(result: Record<string, unknown>): CalendarListResult | null {
  if (!Array.isArray(result.events) || !Array.isArray(result.calendars)) return null;
  const events = result.events.slice(0, DEVICE_EVENT_LIMIT).flatMap((raw): DeviceCalendarEvent[] => {
    const v = (raw ?? {}) as Record<string, unknown>;
    if (!str(v.id) || !str(v.calendarId) || !when(v.start) || !when(v.end)) return [];
    return [
      {
        id: v.id,
        calendarId: v.calendarId,
        calendar: str(v.calendar) ? v.calendar : '',
        title: typeof v.title === 'string' ? v.title : '',
        start: v.start,
        end: v.end,
        allDay: v.allDay === true,
        location: str(v.location) ? v.location : null,
        hasAttendees: v.hasAttendees !== false,
        recurring: v.recurring === true,
        writable: v.writable === true,
      },
    ];
  });
  const calendars = result.calendars.flatMap((raw): DeviceCalendarInfo[] => {
    const v = (raw ?? {}) as Record<string, unknown>;
    return str(v.id) && str(v.name) ? [{ id: v.id, name: v.name, writable: v.writable === true, primary: v.primary === true }] : [];
  });
  return { events, calendars, truncated: result.truncated === true, series: result.series === true };
}
