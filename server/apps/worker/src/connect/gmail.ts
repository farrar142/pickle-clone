// 지메일·구글 캘린더 읽기 어댑터(명세 06 §12). 조회만 한다. 응답 본문과 검색어는 로그에 남기지 않는다.
import { randomUUID } from 'node:crypto';
import type { AuthedFetch } from '@pickle/core/connect/authed.js';
import { ConnectionClosed } from '@pickle/core/connect/closed.js';
import { instantOf, type MailAction } from '@pickle/protocol';
import type { CalendarEvent, CalendarSource, MailMessage, MailQuery, MailSink, MailSource, MailSummary } from './mail.js';
import { sentNothing } from '@pickle/vault';
import { MailNotSent, type OutgoingMail } from './mail.js';
import { rfc822 } from './mime.js';

const TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 60_000;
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

export async function get<T>(url: URL, call: AuthedFetch): Promise<T> {
  const api = url.pathname.includes('calendar') ? 'calendar' : 'gmail';
  let res: Response;
  try {
    res = await call(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    if (e instanceof ConnectionClosed) throw e;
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
  body?: { data?: string; size?: number; attachmentId?: string };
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

/** 검색 연산자는 사용자의 낱말에서 벗겨 낸다. */
const plain = (words: string): string => words.replace(/[:"(){}]/g, ' ').replace(/(^|\s)-+/g, '$1').trim();

function searchOf(q: MailQuery): string {
  return [
    q.box === 'inbox' ? 'in:inbox' : q.box === 'sent' ? 'in:sent' : q.box === 'trash' ? 'in:trash' : '',
    q.from ? `from:(${plain(q.from)})` : '',
    q.subject ? `subject:(${plain(q.subject)})` : '',
    q.since ? `after:${seconds(q.since)}` : '',
    q.until ? `before:${seconds(q.until)}` : '',
    q.attachment ? 'has:attachment' : '',
    q.excludeBulk ? '-category:promotions -category:social' : '',
    q.text ? plain(q.text) : '',
  ].filter(Boolean).join(' ');
}

export function gmailSource(baseUrl: string, call: AuthedFetch): MailSource {
  const api = `${baseUrl.replace(/\/+$/, '')}/gmail/v1/users/me`;
  const one = async (id: string, format: 'metadata' | 'full'): Promise<GmailMessage | null> => {
    const query: Array<[string, string]> = [['format', format]];
    if (format === 'metadata') for (const h of ['From', 'Subject']) query.push(['metadataHeaders', h]);
    try {
      return await get<GmailMessage>(withQuery(`${api}/messages/${encodeURIComponent(id)}`, query), call);
    } catch (e) {
      if (e instanceof GoogleApiError && e.status === 404) return null;
      throw e;
    }
  };
  const list = async (q: MailQuery): Promise<string[]> => {
    if (q.thread) {
      const t = await get<{ messages?: GmailMessage[] }>(withQuery(`${api}/threads/${encodeURIComponent(q.thread)}`, [['format', 'minimal']]), call);
      return (t.messages ?? []).filter((m) => q.box !== 'sent' || m.labelIds?.includes('SENT')).map((m) => m.id).reverse().slice(0, q.limit);
    }
    const ids: string[] = [];
    let page: string | undefined;
    do {
      const got = await get<{ messages?: Array<{ id: string }>; nextPageToken?: string }>(
        withQuery(`${api}/messages`, [['q', searchOf(q)], ['maxResults', String(Math.min(q.limit - ids.length, 500))], ...(page ? [['pageToken', page] as [string, string]] : [])]),
        call,
      );
      ids.push(...(got.messages ?? []).map((m) => m.id));
      page = got.nextPageToken;
    } while (page && ids.length < q.limit);
    return ids.slice(0, q.limit);
  };
  const position = async (): Promise<string> => (await get<{ historyId: string }>(new URL(`${api}/profile`), call)).historyId;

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
    async attachments(id) {
      const m = await one(id, 'full');
      const found: Part[] = [];
      const walk = (p: Part) => {
        if (p.filename && (p.body?.attachmentId || p.body?.data)) found.push(p);
        p.parts?.forEach(walk);
      };
      if (m?.payload) walk(m.payload);
      return found.map((p) => ({
        name: p.filename!,
        mime: p.mimeType ?? 'application/octet-stream',
        size: p.body!.size ?? Buffer.from(p.body!.data ?? '', 'base64url').byteLength,
        load: async () => {
          const data = p.body!.data ?? (await get<{ data: string }>(new URL(`${api}/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(p.body!.attachmentId!)}`), call)).data;
          return Buffer.from(data, 'base64url');
        },
      }));
    },
    async headers(id) {
      const query: Array<[string, string]> = [['format', 'metadata'], ...['From', 'Reply-To', 'To', 'Cc', 'Subject', 'Message-ID', 'References'].map((h) => ['metadataHeaders', h] as [string, string])];
      let m: GmailMessage;
      try {
        m = await get<GmailMessage>(withQuery(`${api}/messages/${encodeURIComponent(id)}`, query), call);
      } catch (e) {
        if (e instanceof GoogleApiError && e.status === 404) return null;
        throw e;
      }
      return { from: header(m, 'From'), replyTo: header(m, 'Reply-To'), to: header(m, 'To'), cc: header(m, 'Cc'), subject: header(m, 'Subject'), messageId: header(m, 'Message-ID'), references: header(m, 'References'), threadKey: m.threadId };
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
            call,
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

const LABEL_OPS: Partial<Record<MailAction, [add: string[], remove: string[]]>> = {
  archive: [[], ['INBOX']],
  unarchive: [['INBOX'], []],
  read: [[], ['UNREAD']],
  unread: [['UNREAD'], []],
  star: [['STARRED'], []],
  unstar: [[], ['STARRED']],
  important: [['IMPORTANT'], []],
  unimportant: [[], ['IMPORTANT']],
};

export function gmailSink(baseUrl: string, call: AuthedFetch): MailSink {
  const api = `${baseUrl.replace(/\/+$/, '')}/gmail/v1/users/me`;
  const send = async (method: 'POST' | 'DELETE', path: string, body?: object): Promise<Response> => {
    let res: Response;
    try {
      res = await call(`${api}/${path}`, {
        method,
        ...(body ? { headers: { 'content-type': 'application/json' } } : {}),
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      if (e instanceof ConnectionClosed) throw e;
      apiFailed('gmail', 0);
      throw new GoogleApiError(0);
    }
    if (!res.ok) {
      apiFailed('gmail', res.status);
      throw new GoogleApiError(res.status);
    }
    return res;
  };
  const labelId = async (name: string): Promise<string | null> => {
    const got = await get<{ labels?: Array<{ id: string; name: string; type?: string }> }>(new URL(`${api}/labels`), call);
    return got.labels?.find((l) => l.type !== 'system' && l.name.toLowerCase() === name.toLowerCase())?.id ?? null;
  };
  const create = async (name: string): Promise<string> => ((await (await send('POST', 'labels', { name })).json()) as { id: string }).id;
  /** 지금 붙은 라벨. 지워진 메일은 뺀다. */
  const labelsOf = async (ids: string[]): Promise<Array<{ id: string; labels: string[] }>> => {
    const out: Array<{ id: string; labels: string[] }> = [];
    for (let n = 0; n < ids.length; n += PARALLEL) {
      const got = await Promise.all(
        ids.slice(n, n + PARALLEL).map(async (id) => {
          try {
            const m = await get<GmailMessage>(withQuery(`${api}/messages/${encodeURIComponent(id)}`, [['format', 'minimal']]), call);
            return { id, labels: m.labelIds ?? [] };
          } catch (e) {
            if (e instanceof GoogleApiError && e.status === 404) return null;
            throw e;
          }
        }),
      );
      out.push(...got.flatMap((m) => (m ? [m] : [])));
    }
    return out;
  };

  /** 첨부가 20MB 까지라 JSON 본문이 아니라 올리기 주소(multipart/related)로 보낸다. */
  const upload = async (path: string, metadata: object, raw: Buffer): Promise<Response> => {
    const boundary = `up_${randomUUID()}`;
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\ncontent-type: message/rfc822\r\n\r\n`),
      raw,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    let res: Response;
    try {
      res = await call(`${baseUrl.replace(/\/+$/, '')}/upload/gmail/v1/users/me/${path}?uploadType=multipart`, {
        method: 'POST',
        headers: { 'content-type': `multipart/related; boundary=${boundary}` },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
    } catch (e) {
      // 잠김·다시 연결은 요청이 받아들여지기 전이다.
      if (e instanceof ConnectionClosed) throw e;
      apiFailed('gmail', 0);
      if (sentNothing(e)) throw new MailNotSent('gmail not sent');
      throw new GoogleApiError(0);
    }
    if (!res.ok) {
      apiFailed('gmail', res.status);
      // 4xx 는 받지 않은 것이다.
      if (res.status < 500 && res.status !== 408) throw new MailNotSent(`gmail ${res.status}`);
      throw new GoogleApiError(res.status);
    }
    return res;
  };
  const thread = (mail: OutgoingMail) => (mail.threadKey ? { threadId: mail.threadKey } : {});

  return {
    async send(mail) {
      const res = await upload('messages/send', thread(mail), rfc822(mail));
      // 이미 나갔다: 답을 읽지 못해도 실패가 아니다.
      const sent = (await res.json().catch(() => null)) as { threadId?: string } | null;
      return sent?.threadId ?? mail.threadKey ?? null;
    },
    saveDraft: async (mail) => void (await upload('drafts', { message: thread(mail) }, rfc822(mail))),
    async change(ids, action, label) {
      if (action === 'label_create' || action === 'label_delete') {
        const found = await labelId(label!);
        if (action === 'label_create') {
          if (found) return { changed: [], inbox: [] };
          await create(label!);
          return { changed: [], inbox: [], created: true };
        }
        if (found) await send('DELETE', `labels/${encodeURIComponent(found)}`);
        return { changed: [], inbox: [] };
      }
      const have = await labelsOf(ids);
      const done = (changed: typeof have) => ({ changed: changed.map((m) => m.id), inbox: changed.filter((m) => m.labels.includes('INBOX')).map((m) => m.id) });
      if (action === 'trash' || action === 'untrash') {
        const todo = have.filter((m) => m.labels.includes('TRASH') === (action === 'untrash'));
        for (const m of todo) await send('POST', `messages/${encodeURIComponent(m.id)}/${action}`);
        return done(todo);
      }
      let [add, remove] = LABEL_OPS[action] ?? [[], []];
      if (action === 'label_add' || action === 'label_remove') {
        const found = await labelId(label!);
        if (action === 'label_add') add = [found ?? (await create(label!))];
        else if (found) remove = [found];
        else return { changed: [], inbox: [] };
      }
      const todo = have.filter((m) => add.some((l) => !m.labels.includes(l)) || remove.some((l) => m.labels.includes(l)));
      if (todo.length) await send('POST', 'messages/batchModify', { ids: todo.map((m) => m.id), addLabelIds: add, removeLabelIds: remove });
      return done(todo);
    },
  };
}

/** 한 번에 읽는 공유·구독 캘린더의 수. */
const SHARED_CALENDARS_MAX = 10;

interface GoogleEvent {
  id: string;
  status?: string;
  recurringEventId?: string;
  attendees?: Array<{ email?: string; self?: boolean; responseStatus?: string }>;
  organizer?: { self?: boolean };
  summary?: string;
  location?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
}

export function googleCalendarSource(baseUrl: string, call: AuthedFetch, o: { own?: boolean } = {}): CalendarSource {
  const base = baseUrl.replace(/\/+$/, '');

  /** 사용자가 켜 둔 공유·구독 캘린더. 권한 없이 동의한 연결은 없다. */
  const others = async (): Promise<string[]> => {
    try {
      const got = await get<{ items?: Array<{ id: string; primary?: boolean; selected?: boolean; hidden?: boolean; accessRole?: string }> }>(
        withQuery(`${base}/users/me/calendarList`, [['fields', 'items(id,primary,selected,hidden,accessRole)'], ['maxResults', '250']]),
        call,
      );
      // 바쁨만 보이는 캘린더에는 제목이 없다.
      return (got.items ?? []).filter((c) => !c.primary && c.selected && !c.hidden && c.accessRole !== 'freeBusyReader').map((c) => c.id).slice(0, SHARED_CALENDARS_MAX);
    } catch (e) {
      if (e instanceof GoogleApiError && (e.status === 403 || e.status === 404)) return [];
      throw e;
    }
  };

  return {
    async list({ from, to, text, limit, timeZone }) {
      const at = (v: { date?: string; dateTime?: string }) => (v.dateTime ? new Date(v.dateTime) : instantOf(new Date(`${v.date}T00:00:00Z`), timeZone));
      const read = async (calendarId: string | null): Promise<CalendarEvent[]> => {
        const out: CalendarEvent[] = [];
        let page: string | undefined;
        do {
          const got = await get<{ items?: GoogleEvent[]; nextPageToken?: string }>(
            withQuery(`${base}/calendars/${calendarId === null ? 'primary' : encodeURIComponent(calendarId)}/events`, [
              ['timeMin', from.toISOString()],
              ['timeMax', to.toISOString()],
              ['singleEvents', 'true'],
              ['orderBy', 'startTime'],
              ['maxResults', String(Math.min(limit - out.length, 250))],
              // 설명은 받지 않는다. 참석자는 카드 없이 고쳐도 되는지와 초대 응답에만 쓴다.
              ['fields', 'nextPageToken,items(id,status,summary,location,start,end,recurringEventId,organizer(self),attendees(email,self,responseStatus))'],
              ...(text ? [['q', text] as [string, string]] : []),
              ...(page ? [['pageToken', page] as [string, string]] : []),
            ]),
            call,
          );
          for (const e of got.items ?? []) {
            if (e.status === 'cancelled' || !e.start || !e.end) continue;
            const event: CalendarEvent = { id: e.id, title: e.summary ?? '(제목 없음)', start: at(e.start), end: at(e.end), allDay: !!e.start.date, place: e.location ?? null, ...(e.recurringEventId ? { seriesId: e.recurringEventId } : {}) };
            // 남의 캘린더의 참석자는 내 초대가 아니다.
            if (calendarId !== null) event.readonly = true;
            else if (e.attendees?.length) {
              event.attendees = e.attendees.map((a) => ({ email: a.email ?? '', self: !!a.self, response: a.responseStatus ?? null }));
              if (!e.organizer?.self && event.attendees.some((a) => a.self)) event.invitedByOther = true;
            }
            out.push(event);
          }
          page = got.nextPageToken;
        } while (page && out.length < limit);
        return out;
      };
      const out = await read(null);
      for (const id of o.own ? [] : await others()) {
        try {
          // 초대받은 일정은 두 캘린더에 같은 id 로 있다. 내 것을 남긴다.
          out.push(...(await read(id)).filter((ev) => !out.some((x) => x.id === ev.id)));
        } catch (e) {
          // 사이에 구독이 끊긴 캘린더는 건너뛴다.
          if (!(e instanceof GoogleApiError) || (e.status !== 403 && e.status !== 404)) throw e;
        }
      }
      return out.sort((a, b) => a.start.getTime() - b.start.getTime()).slice(0, limit);
    },
  };
}
