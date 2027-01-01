// 구글 기본 캘린더에 쓰기(명세 21 §7). 넣기·고치기·지우기·초대 응답과 그 반대 동작.
import { instantOf } from '@pickle/protocol';
import type { AuthedFetch } from '@pickle/core/connect/authed.js';

const TIMEOUT_MS = 20_000;

/** 구글의 시각 칸. 종일과 시각 있는 것을 오갈 때는 안 쓰는 칸을 null 로 지운다. */
export type GoogleTime = { date?: string | null; dateTime?: string | null; timeZone?: string | null };

export interface GoogleBody {
  summary?: string;
  location?: string | null;
  description?: string;
  start?: GoogleTime;
  end?: GoogleTime;
  recurrence?: string[];
  status?: 'confirmed';
  attendees?: GoogleEventFull['attendees'];
}

export type GoogleChange =
  | { op: 'insert'; eventId: string; body: GoogleBody; notify: boolean }
  /** [back] 은 되돌릴 때 쓰는 앞 값. [etag] 가 있으면 그 사이에 바뀐 일정은 두고 만다. */
  | { op: 'patch'; eventId: string; body: GoogleBody; back: GoogleBody | null; etag?: string; notify: boolean }
  | { op: 'remove'; eventId: string; etag?: string; notify: boolean }
  | { op: 'respond'; eventId: string; response: 'accepted' | 'declined' | 'tentative' | 'needsAction' };

export interface GoogleEventFull {
  id: string;
  etag?: string;
  status?: string;
  summary?: string;
  location?: string;
  start?: GoogleTime;
  end?: GoogleTime;
  recurrence?: string[];
  attendees?: Array<{ email?: string; self?: boolean; responseStatus?: string }>;
}

/** 앞서 본 일정이 그 사이에 바뀌었거나 없어졌다. */
export class EventChanged extends Error {}

const momentKey = (t: GoogleTime | undefined): string | number | undefined => {
  if (!t) return undefined;
  if (t.date) return t.date;
  const local = t.dateTime!;
  return (/(Z|[+-]\d\d:?\d\d)$/.test(local) ? new Date(local) : instantOf(new Date(`${local}Z`), t.timeZone ?? 'UTC')).getTime();
};

/** 고치려는 값이 이미 그대로인가. 앞선 시도의 답을 잃고 다시 할 때 남이 바꾼 것과 가른다. */
export function alreadyPatched(current: GoogleEventFull, want: GoogleBody): boolean {
  const { summary, location, start, end, ...rest } = want;
  // 견줄 수 없는 칸이 있으면 같다고 하지 않는다.
  if (Object.keys(rest).length) return false;
  return (
    (summary === undefined || (current.summary ?? '') === summary) &&
    (location === undefined || (current.location ?? '') === (location ?? '')) &&
    (start === undefined || momentKey(current.start) === momentKey(start)) &&
    (end === undefined || momentKey(current.end) === momentKey(end))
  );
}

export function googleCalendarWriter(baseUrl: string, authed: AuthedFetch) {
  const api = `${baseUrl.replace(/\/+$/, '')}/calendars/primary/events`;
  const call = async (method: string, path: string, o: { body?: object; etag?: string; notify?: boolean; ok?: number[] } = {}): Promise<GoogleEventFull | null> => {
    const res = await authed(`${api}${path}${o.notify ? '?sendUpdates=all' : ''}`, {
      method,
      headers: { ...(o.body ? { 'content-type': 'application/json' } : {}), ...(o.etag ? { 'if-match': o.etag } : {}) },
      ...(o.body ? { body: JSON.stringify(o.body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (o.ok?.includes(res.status)) return null;
    if (res.status === 412 || res.status === 404) throw new EventChanged();
    if (!res.ok) throw new Error(`calendar ${res.status}`);
    return res.status === 204 ? null : ((await res.json()) as GoogleEventFull);
  };
  const get = async (id: string) => (await call('GET', `/${encodeURIComponent(id)}`))!;

  return {
    get,
    /** 하고 나서 그 반대 동작을 돌려준다. 되돌릴 것이 없으면 null. */
    async apply(change: GoogleChange): Promise<GoogleChange | null> {
      const path = `/${encodeURIComponent(change.eventId)}`;
      switch (change.op) {
        case 'insert': {
          // 이벤트 id 가 요청 id 라 두 번 넣어도 한 건이다(409 는 성공).
          const made = await call('POST', '', { body: { id: change.eventId, ...change.body }, notify: change.notify, ok: [409] });
          // 그 사이에 지운 일정의 id 도 409 다.
          if (!made && (await get(change.eventId)).status === 'cancelled') throw new EventChanged();
          return { op: 'remove', eventId: change.eventId, etag: made?.etag, notify: change.notify };
        }
        case 'patch': {
          const made = await call('PATCH', path, { body: change.body, etag: change.etag, notify: change.notify }).catch(async (e: unknown) => {
            if (!(e instanceof EventChanged)) throw e;
            const now = await get(change.eventId);
            if (!alreadyPatched(now, change.body)) throw e;
            return now;
          });
          return change.back && { op: 'patch', eventId: change.eventId, body: change.back, back: null, etag: made?.etag, notify: change.notify };
        }
        case 'remove':
          await call('DELETE', path, { etag: change.etag, notify: change.notify, ok: [410] });
          return { op: 'patch', eventId: change.eventId, body: { status: 'confirmed' }, back: null, notify: change.notify };
        case 'respond': {
          const now = await get(change.eventId);
          const me = now.attendees?.find((a) => a.self);
          if (!me) throw new EventChanged();
          const prior = (me.responseStatus ?? 'needsAction') as Extract<GoogleChange, { op: 'respond' }>['response'];
          // 참석자 목록은 통째로 바뀌므로 남의 칸은 읽은 그대로 보낸다.
          const attendees = now.attendees!.map((a) => (a.self ? { ...a, responseStatus: change.response } : a));
          await call('PATCH', path, { body: { attendees }, etag: now.etag, notify: true });
          return { op: 'respond', eventId: change.eventId, response: prior };
        }
      }
    },
  };
}
