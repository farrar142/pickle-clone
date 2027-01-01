// 휴대폰 캘린더 읽기: 켠 기기의 앱에 시키고 답을 받는다(명세 15 §7). 일정은 저장하지 않는다.
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { deviceDeps } from '@pickle/core/connect/phoneData.js';
import { askCalendarDevices, requestDevice } from '@pickle/events';
import { CALENDAR_LIST, DEVICE_EVENT_LIMIT, instantOf, parseCalendarList, type DeviceCalendarEvent, type DeviceCalendarInfo } from '@pickle/protocol';
import type { CalendarEvent, CalendarSource } from './mail.js';

export const DEVICE_NO_ANSWER_TEXT = '휴대폰에서 피클 앱을 열어 주세요';
export const DEVICE_FAILED_TEXT = '휴대폰 캘린더를 읽지 못했어요. 휴대폰의 캘린더 권한을 확인해 주세요.';
export const PHONE_UNREAD_TEXT = '휴대폰 일정은 확인하지 못했어요';
export const PHONE_DATA_FAILED_TEXT = '휴대폰에서 읽지 못했어요. 휴대폰의 권한을 확인해 주세요.';

export { deviceDeps };

export class DeviceUnread extends Error {
  constructor(
    readonly reason: 'no_answer' | 'failed' | 'no_device',
    /** 캘린더가 아닌 휴대폰 데이터를 읽다 난 것. */
    readonly phone = false,
  ) {
    super(reason);
    this.name = 'DeviceUnread';
  }
}

export type PhoneEvent = CalendarEvent & { raw: DeviceCalendarEvent };

/** 종일 일정의 날짜는 사용자 시간대의 그날 0시다. */
const at = (value: string, allDay: boolean, timeZone: string): Date => (allDay ? instantOf(new Date(`${value.slice(0, 10)}T00:00:00Z`), timeZone) : new Date(value));

export class DeviceCalendarSource implements CalendarSource {
  /** 마지막으로 답한 기기와 그 캘린더. */
  deviceId: string | null = null;
  /** 마지막에 읽은 앱이 반복 일정 전체를 다룰 줄 안다. */
  series = false;
  calendars: DeviceCalendarInfo[] = [];
  truncated = false;

  /** [only] 를 주면 그 기기에만 시킨다. */
  constructor(
    private readonly deps: FeatureDeps,
    private readonly userId: string,
    private readonly only?: string,
  ) {}

  async list({ from, to, text, limit, timeZone }: Parameters<CalendarSource['list']>[0]): Promise<PhoneEvent[]> {
    const ask = { userId: this.userId, kind: CALENDAR_LIST, params: { from: from.toISOString(), to: to.toISOString(), limit: DEVICE_EVENT_LIMIT } };
    const got = this.only
      ? { ...(await requestDevice(deviceDeps(this.deps), { ...ask, deviceId: this.only })), deviceId: this.only }
      : await askCalendarDevices(deviceDeps(this.deps), { ...ask, retry: true });
    if (got.status === 'no_device') throw new DeviceUnread('no_device');
    if (got.status !== 'done') throw new DeviceUnread(got.status);
    const parsed = parseCalendarList(got.result);
    if (!parsed) throw new DeviceUnread('failed');
    this.deviceId = got.deviceId;
    this.calendars = parsed.calendars;
    this.series = parsed.series;
    this.truncated = parsed.truncated;
    const words = wordsOf(text ?? '');
    const found = parsed.events
      .map((raw): PhoneEvent => ({ id: raw.id, title: raw.title, start: at(raw.start, raw.allDay, timeZone), end: at(raw.end, raw.allDay, timeZone), allDay: raw.allDay, place: raw.location, raw }))
      .filter((ev) => matches(ev, words));
    return nearest(found, limit, this.deps.now());
  }
}

const squash = (s: string) => s.replace(/\s+/g, '').toLowerCase();
export const wordsOf = (text: string): string[] => text.split(/\s+/).map(squash).filter(Boolean);
export const matches = (ev: CalendarEvent, words: string[]): boolean => words.every((w) => squash(`${ev.title} ${ev.place ?? ''}`).includes(w));

/** 지금에 가까운 것을 남기고 시작 순서로. */
export function nearest<T extends CalendarEvent>(events: T[], limit: number, now: Date): T[] {
  const off = (ev: T) => Math.max(0, ev.start.getTime() - now.getTime(), now.getTime() - ev.end.getTime());
  return [...events]
    .sort((a, b) => off(a) - off(b))
    .slice(0, limit)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** 제목과 시작·끝이 같으면 같은 일정이다. 가리거나 자르기 전 값으로 본다. */
export const sameEvent = (a: CalendarEvent, b: CalendarEvent): boolean =>
  a.title.trim() === b.title.trim() && a.allDay === b.allDay && a.start.getTime() === b.start.getTime() && a.end.getTime() === b.end.getTime();

/** 두 곳의 일정을 하나로. 두 곳에 다 있으면 [first] 의 것을 남긴다. */
export const mergeEvents = (first: CalendarEvent[], second: CalendarEvent[]): CalendarEvent[] => [...first, ...second.filter((b) => !first.some((a) => sameEvent(a, b)))];
