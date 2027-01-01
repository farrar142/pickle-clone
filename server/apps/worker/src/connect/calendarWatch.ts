// 일정 확인 어댑터 `CalendarWatch`(명세 11 §8·§16): 구글 `primary` 캘린더의 증분 동기, 기간 목록, id 로 다시 읽기.
// 설명·장소·참석자 이름은 받지 않는다. 조회만 한다.
import type { AuthedFetch } from '@pickle/core/connect/authed.js';
import { instantOf } from '@pickle/protocol';
import { get, GoogleApiError, withQuery } from './gmail.js';

export interface WatchedEvent {
  id: string;
  /** 되풀이 일정의 회차·예외면 묶음의 id. */
  seriesId?: string;
  /** Outlook 만. 넣을 때 적은 요청 id. */
  origin?: string;
  title: string;
  /** 종일이면 사용자 시간대의 첫날 0시. 지운 일정은 시각이 없을 수 있다. */
  start: Date | null;
  end: Date | null;
  allDay: boolean;
  updated: Date;
  /** 일정이 생긴 때. 지운 일정에는 없을 수 있다(그러면 0). */
  created: Date;
  /** 되풀이 묶음 자체다. 시각은 첫 회차의 것이다. */
  recurring: boolean;
  cancelled: boolean;
  declined: boolean;
}

export interface CalendarWatch {
  /** [token] 뒤에 바뀐 것(지운 것 포함)과 다음 token. [token] 이 없거나 못 쓰게 됐으면 `events` 는 비고, 전체를 읽은 것이 `all` 에 온다. */
  changes(token: string | null): Promise<{ events: WatchedEvent[]; token: string; all?: WatchedEvent[] }>;
  /** [from, to) 에 걸친 일정. 되풀이는 회차마다. */
  list(from: Date, to: Date): Promise<WatchedEvent[]>;
  /** 지워져 없으면 null. */
  get(id: string): Promise<WatchedEvent | null>;
}

interface Item {
  id: string;
  status?: string;
  summary?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  updated?: string;
  created?: string;
  recurringEventId?: string;
  recurrence?: string[];
  attendees?: Array<{ self?: boolean; responseStatus?: string }>;
}

interface Page {
  items?: Item[];
  nextPageToken?: string;
  nextSyncToken?: string;
}

const ITEM = 'id,status,summary,start,end,created,updated,recurringEventId,recurrence,attendees(self,responseStatus)';
const PAGE = '2500';

export function googleCalendarWatch(baseUrl: string, call: AuthedFetch, timeZone: string): CalendarWatch {
  const api = `${baseUrl.replace(/\/+$/, '')}/calendars/primary/events`;
  const at = (v: Item['start']) => (v?.dateTime ? new Date(v.dateTime) : v?.date ? instantOf(new Date(`${v.date}T00:00:00Z`), timeZone) : null);
  const event = (i: Item): WatchedEvent => ({
    id: i.id,
    ...(i.recurringEventId ? { seriesId: i.recurringEventId } : {}),
    title: i.summary ?? '',
    start: at(i.start),
    end: at(i.end),
    allDay: !!i.start?.date,
    updated: new Date(i.updated ?? 0),
    created: new Date(i.created ?? 0),
    recurring: !!i.recurrence,
    cancelled: i.status === 'cancelled',
    declined: !!i.attendees?.some((a) => a.self && a.responseStatus === 'declined'),
  });

  const pages = async (query: Array<[string, string]>): Promise<{ events: WatchedEvent[]; next?: string }> => {
    const events: WatchedEvent[] = [];
    let page: string | undefined;
    for (;;) {
      const got = await get<Page>(withQuery(api, [...query, ['maxResults', PAGE], ['fields', `nextPageToken,nextSyncToken,items(${ITEM})`], ...(page ? [['pageToken', page] as [string, string]] : [])]), call);
      events.push(...(got.items ?? []).map(event));
      page = got.nextPageToken;
      if (!page) return { events, next: got.nextSyncToken };
    }
  };

  return {
    async changes(since) {
      // 증분 요청에는 거르는 조건·정렬을 붙이지 않는다.
      if (since) {
        try {
          const got = await pages([['syncToken', since]]);
          return { events: got.events, token: got.next ?? since };
        } catch (e) {
          if (!(e instanceof GoogleApiError && e.status === 410)) throw e;
        }
      }
      const full = await pages([]);
      if (!full.next) throw new Error('calendar_sync_token_missing');
      return { events: [], token: full.next, all: full.events };
    },
    async list(from, to) {
      return (await pages([['timeMin', from.toISOString()], ['timeMax', to.toISOString()], ['singleEvents', 'true']])).events;
    },
    async get(id) {
      try {
        return event(await get<Item>(withQuery(`${api}/${encodeURIComponent(id)}`, [['fields', ITEM]]), call));
      } catch (e) {
        if (e instanceof GoogleApiError && (e.status === 404 || e.status === 410)) return null;
        throw e;
      }
    },
  };
}
