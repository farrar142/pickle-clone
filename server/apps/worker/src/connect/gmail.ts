// 지메일·구글 캘린더 읽기 어댑터(명세 06 §12). 조회만 한다. 응답 본문과 검색어는 로그에 남기지 않는다.
import { instantOf } from '@pickle/protocol';
import type { CalendarEvent, CalendarSource, MailMessage, MailQuery, MailSource, MailSummary } from './mail.js';

const TIMEOUT_MS = 20_000;
const SNIPPET = 200;
const PARALLEL = 5;

/** 구글 API 가 거절했거나 닿지 않았다. `status` 는 상태 코드(0 은 닿지 않음)뿐이다. */
export class GoogleApiError extends Error {
  constructor(readonly status: number) {
    super(`google api ${status}`);
    this.name = 'GoogleApiError';
  }
}

/** 구글 API 실패는 종류와 상태 코드만 남긴다. 404 는 지워진 메일·지난 이력이라 정상 흐름이다. */
export function apiFailed(api: 'gmail' | 'calendar', status: number): void {
  if (status !== 404) console.warn('[worker] 구글 API 실패', { api, status });
}

export async function get<T>(url: URL, accessToken: string): Promise<T> {
  const api = url.pathname.includes('calendar') ? 'calendar' : 'gmail';
  let res: Response;
  try {
    res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    apiFailed(api, 0);
    throw new GoogleApiError(0);
  }
  if (!res.ok) {
    apiFailed(api, res.status);
    throw new GoogleApiError(res.status);
  }
  return (await res.json()) as T;
}

export const withQuery = (base: string, query: Array<[string, string]>): URL => {
  const url = new URL(base);
  for (const [k, v] of query) url.searchParams.append(k, v);
  return url;
};

export interface Part {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { data?: string };
  parts?: Part[];
}
export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: Part;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" };
export const unescape = (s: string): string => s.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, k: string) => ENTITIES[k]!);
const htmlText = (html: string): string =>
  unescape(html.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n').replace(/<[^>]*>/g, ' ')).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n');

/** 첨부가 아닌 첫 글 조각. 글 조각이 없으면 HTML 을 글로 바꾼다. */
export function bodyOf(payload: Part | undefined): string {
  const all: Part[] = [];
  const walk = (p: Part) => (all.push(p), p.parts?.forEach(walk));
  if (payload) walk(payload);
  const of = (mime: string) => all.find((p) => p.mimeType === mime && !p.filename && p.body?.data);
  const plain = of('text/plain');
  const found = plain ?? of('text/html');
  if (!found) return '';
  const text = Buffer.from(found.body!.data!, 'base64url').toString('utf8');
  return (plain ? text : htmlText(text)).trim();
}

export const header = (m: GmailMessage, name: string): string => m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';

const summaryOf = (m: GmailMessage): MailSummary => ({
  id: m.id,
  from: header(m, 'From'),
  subject: header(m, 'Subject'),
  snippet: unescape(m.snippet ?? '').slice(0, SNIPPET),
  date: new Date(Number(m.internalDate ?? 0)),
  // 쓰다 만 것(DRAFT)도 내 것이다.
  fromMe: m.labelIds?.some((l) => l === 'SENT' || l === 'DRAFT') ?? false,
  threadKey: m.threadId,
  replyTo: [],
});

const seconds = (d: Date) => String(Math.floor(d.getTime() / 1000));

function searchOf(q: MailQuery): string {
  return [
    q.box === 'inbox' ? 'in:inbox' : q.box === 'sent' ? 'in:sent' : '',
    q.since ? `after:${seconds(q.since)}` : '',
    q.until ? `before:${seconds(q.until)}` : '',
    q.excludeBulk ? '-category:promotions -category:social' : '',
    // 검색 연산자는 사용자의 낱말에서 벗겨 낸다.
    q.text?.replace(/[:"(){}]/g, ' ').replace(/(^|\s)-+/g, '$1').trim() ?? '',
  ].filter(Boolean).join(' ');
}

export function gmailSource(baseUrl: string, accessToken: string): MailSource {
  const api = `${baseUrl.replace(/\/+$/, '')}/gmail/v1/users/me`;
  const one = async (id: string, format: 'metadata' | 'full'): Promise<GmailMessage | null> => {
    const query: Array<[string, string]> = [['format', format]];
    if (format === 'metadata') for (const h of ['From', 'Subject']) query.push(['metadataHeaders', h]);
    try {
      return await get<GmailMessage>(withQuery(`${api}/messages/${encodeURIComponent(id)}`, query), accessToken);
    } catch (e) {
      if (e instanceof GoogleApiError && e.status === 404) return null;
      throw e;
    }
  };
  const list = async (q: MailQuery): Promise<string[]> => {
    if (q.thread) {
      const t = await get<{ messages?: GmailMessage[] }>(withQuery(`${api}/threads/${encodeURIComponent(q.thread)}`, [['format', 'minimal']]), accessToken);
      return (t.messages ?? []).map((m) => m.id).reverse().slice(0, q.limit);
    }
    const ids: string[] = [];
    let page: string | undefined;
    do {
      const got = await get<{ messages?: Array<{ id: string }>; nextPageToken?: string }>(
        withQuery(`${api}/messages`, [['q', searchOf(q)], ['maxResults', String(Math.min(q.limit - ids.length, 500))], ...(page ? [['pageToken', page] as [string, string]] : [])]),
        accessToken,
      );
      ids.push(...(got.messages ?? []).map((m) => m.id));
      page = got.nextPageToken;
    } while (page && ids.length < q.limit);
    return ids.slice(0, q.limit);
  };
  const position = async (): Promise<string> => (await get<{ historyId: string }>(new URL(`${api}/profile`), accessToken)).historyId;

  return {
    list,
    async summaries(ids) {
      const out: MailSummary[] = [];
      for (let n = 0; n < ids.length; n += PARALLEL) {
        const got = await Promise.all(ids.slice(n, n + PARALLEL).map((id) => one(id, 'metadata')));
        out.push(...got.flatMap((m) => (m ? [summaryOf(m)] : [])));
      }
      return out;
    },
    async message(id): Promise<MailMessage | null> {
      const m = await one(id, 'full');
      return m ? { ...summaryOf(m), body: bodyOf(m.payload) } : null;
    },
    async changes(cursor, limit) {
      if (cursor === null) return { ids: [], cursor: await position() };
      const ids: string[] = [];
      try {
        let page: string | undefined;
        let latest = cursor;
        do {
          const got = await get<{ history?: Array<{ messagesAdded?: Array<{ message: { id: string; labelIds?: string[] } }> }>; historyId: string; nextPageToken?: string }>(
            withQuery(`${api}/history`, [['startHistoryId', cursor], ['historyTypes', 'messageAdded'], ['labelId', 'INBOX'], ...(page ? [['pageToken', page] as [string, string]] : [])]),
            accessToken,
          );
          for (const h of got.history ?? []) for (const a of h.messagesAdded ?? []) if (!ids.includes(a.message.id)) ids.push(a.message.id);
          latest = got.historyId;
          page = got.nextPageToken;
        } while (page);
        return { ids: ids.reverse().slice(0, limit), cursor: latest };
      } catch (e) {
        if (!(e instanceof GoogleApiError) || e.status !== 404) throw e;
        const next = await position();
        return { ids: await list({ box: 'inbox', since: new Date(Date.now() - 2 * 24 * 3_600_000), limit }), cursor: next };
      }
    },
    close: async () => {},
  };
}

interface GoogleEvent {
  id: string;
  status?: string;
  recurringEventId?: string;
  attendees?: Array<{ email?: string; self?: boolean; responseStatus?: string }>;
  summary?: string;
  location?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
}

export function googleCalendarSource(baseUrl: string, accessToken: string): CalendarSource {
  const api = `${baseUrl.replace(/\/+$/, '')}/calendars/primary/events`;
  return {
    async list({ from, to, text, limit, timeZone }) {
      const at = (v: { date?: string; dateTime?: string }) => (v.dateTime ? new Date(v.dateTime) : instantOf(new Date(`${v.date}T00:00:00Z`), timeZone));
      const out: CalendarEvent[] = [];
      let page: string | undefined;
      do {
        const got = await get<{ items?: GoogleEvent[]; nextPageToken?: string }>(
          withQuery(api, [
            ['timeMin', from.toISOString()],
            ['timeMax', to.toISOString()],
            ['singleEvents', 'true'],
            ['orderBy', 'startTime'],
            ['maxResults', String(Math.min(limit - out.length, 250))],
            // 설명은 받지 않는다. 참석자는 카드 없이 고쳐도 되는지와 초대 응답에만 쓴다.
            ['fields', 'nextPageToken,items(id,status,summary,location,start,end,recurringEventId,attendees(email,self,responseStatus))'],
            ...(text ? [['q', text] as [string, string]] : []),
            ...(page ? [['pageToken', page] as [string, string]] : []),
          ]),
          accessToken,
        );
        for (const e of got.items ?? []) {
          if (e.status === 'cancelled' || !e.start || !e.end) continue;
          out.push({ id: e.id, title: e.summary ?? '(제목 없음)', start: at(e.start), end: at(e.end), allDay: !!e.start.date, place: e.location ?? null, ...(e.attendees?.length ? { attendees: e.attendees.map((a) => ({ email: a.email ?? '', self: !!a.self, response: a.responseStatus ?? null })) } : {}), ...(e.recurringEventId ? { seriesId: e.recurringEventId } : {}) });
        }
        page = got.nextPageToken;
      } while (page && out.length < limit);
      return out.slice(0, limit);
    },
  };
}
