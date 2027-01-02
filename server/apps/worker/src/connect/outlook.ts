// Outlook 메일·캘린더 어댑터(명세 21 §16.34). Microsoft Graph 를 지메일·구글 캘린더 어댑터와 같은 모양으로 붙인다.
// 모든 요청에 바뀌지 않는 id 를 달라고 한다. 편지함을 옮겨도 id 가 같다. 메일은 지우지 않고 옮기기만 한다.
import { randomUUID } from 'node:crypto';
import type { AuthedFetch } from '@pickle/core/connect/authed.js';
import { ConnectionClosed } from '@pickle/core/connect/closed.js';
import { instantOf, type MailAction } from '@pickle/protocol';
import type { CalendarWatch, WatchedEvent } from './calendarWatch.js';
import { GoogleApiError, unescape } from './gmail.js';
import { alreadyPatched, EventChanged, type GoogleBody, type GoogleChange, type GoogleEventFull, type GoogleTime } from './googleCalendar.js';
import { sentNothing } from '@pickle/vault';
import { MailNotSent, type CalendarEvent, type CalendarSource, type MailMessage, type MailQuery, type MailSink, type MailSource, type MailSummary, type OutgoingMail } from './mail.js';
import type { MailWatch, WatchedMail } from './mailWatch.js';
import { rfc822 } from './mime.js';

const TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 60_000;
const SNIPPET = 200;
const PARALLEL = 5;
const PAGE = 100;
/** 이보다 큰 메일은 MIME 한 번에 보내지 못해 임시보관에 만들고 첨부를 나눠 올린다. */
const MIME_MAX = 2_500_000;
const CHUNK = 10 * 327_680;
/** 한 번에 읽는 다른 캘린더의 수. */
const OTHER_CALENDARS_MAX = 10;
const DAY = 24 * 3_600_000;

const ID_TYPE = 'IdType="ImmutableId"';
const UTC = 'outlook.timezone="UTC"';

interface Send {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';
  /** 객체는 JSON 으로, 글은 `type` 의 글로 보낸다. */
  body?: object | string;
  type?: string;
  prefer?: string;
  etag?: string;
  timeout?: number;
}

interface Graph {
  /** 응답을 그대로. 닿지 않으면 던진다. */
  raw(path: string, o?: Send): Promise<Response>;
  /** 성공한 응답만. */
  send(path: string, o?: Send): Promise<Response>;
  get<T>(path: string, prefer?: string): Promise<T>;
  /** `@odata.nextLink` 를 따라 [max] 개까지. */
  all<T>(path: string, max: number, prefer?: string): Promise<T[]>;
}

/** 실패는 구글 어댑터와 같은 오류로 던진다. 부르는 쪽이 상태 코드만 본다. */
/** 요청이 나가기 전에 거절됐다. */
class NotSent extends GoogleApiError {
  constructor() {
    super(0);
  }
}

function failed(status: number): GoogleApiError {
  if (status !== 404) console.warn('[worker] Microsoft API 실패', { status });
  return new GoogleApiError(status);
}

function graph(baseUrl: string, call: AuthedFetch): Graph {
  const base = baseUrl.replace(/\/+$/, '');
  const raw: Graph['raw'] = async (path, o = {}) => {
    const json = typeof o.body === 'object';
    try {
      // `path` 가 통째 주소인 것은 Graph 가 준 다음 쪽·변경 주소뿐이고, 같은 곳인 것만 따른다.
      const url = path.startsWith('http') ? path : `${base}${path}`;
      if (!url.startsWith(`${base}/`)) throw new Error('foreign_url');
      return await call(url, {
        method: o.method ?? 'GET',
        headers: { prefer: [ID_TYPE, o.prefer].filter(Boolean).join(', '), ...(o.body !== undefined ? { 'content-type': json ? 'application/json' : (o.type ?? 'text/plain') } : {}), ...(o.etag ? { 'if-match': o.etag } : {}) },
        ...(o.body !== undefined ? { body: json ? JSON.stringify(o.body) : (o.body as string) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(o.timeout ?? TIMEOUT_MS),
      });
    } catch (e) {
      if (e instanceof ConnectionClosed) throw e;
      if (sentNothing(e)) throw new NotSent();
      throw failed(0);
    }
  };
  const send: Graph['send'] = async (path, o) => {
    const res = await raw(path, o);
    if (!res.ok) throw failed(res.status);
    return res;
  };
  const get = async <T>(path: string, prefer?: string): Promise<T> => (await (await send(path, { prefer })).json()) as T;
  return {
    raw,
    send,
    get,
    async all<T>(path: string, max: number, prefer?: string): Promise<T[]> {
      const out: T[] = [];
      let next: string | undefined = path;
      while (next && out.length < max) {
        const got: { value?: T[]; '@odata.nextLink'?: string } = await get(next, prefer);
        out.push(...(got.value ?? []));
        next = got['@odata.nextLink'];
      }
      return out.slice(0, max);
    },
  };
}

const query = (q: Record<string, string>): string => `?${Object.entries(q).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
const id = encodeURIComponent;
const quoted = (v: string): string => `'${v.replace(/'/g, "''")}'`;
const missing = (e: unknown): boolean => e instanceof GoogleApiError && e.status === 404;
const orNull = async <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((e: unknown) => {
    if (missing(e)) return null;
    throw e;
  });

async function inParallel<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let n = 0; n < items.length; n += PARALLEL) out.push(...(await Promise.all(items.slice(n, n + PARALLEL).map(run))));
  return out;
}

// ---- 메일 ----

interface Address {
  emailAddress?: { name?: string; address?: string };
}

interface Message {
  id: string;
  subject?: string;
  from?: Address;
  replyTo?: Address[];
  toRecipients?: Address[];
  ccRecipients?: Address[];
  bodyPreview?: string;
  body?: { content?: string };
  receivedDateTime?: string;
  isDraft?: boolean;
  isRead?: boolean;
  importance?: string;
  flag?: { flagStatus?: string };
  categories?: string[];
  parentFolderId?: string;
  conversationId?: string;
  inferenceClassification?: string;
  hasAttachments?: boolean;
  internetMessageId?: string;
  internetMessageHeaders?: Array<{ name: string; value: string }>;
}

const SUMMARY = 'id,subject,from,bodyPreview,receivedDateTime,isDraft,parentFolderId,conversationId,inferenceClassification';

const addressText = (a: Address | undefined): string => {
  const { name, address = '' } = a?.emailAddress ?? {};
  return name && name !== address ? `${name} <${address}>` : address;
};
const addressList = (list: Address[] | undefined): string => (list ?? []).map(addressText).join(', ');

type WellKnown = 'inbox' | 'sentitems' | 'deleteditems' | 'junkemail' | 'drafts' | 'archive';

/** 이름으로 아는 편지함의 id. 어댑터를 연 동안 한 번씩만 읽는다. */
function folders(g: Graph): (name: WellKnown) => Promise<string | null> {
  const known = new Map<WellKnown, Promise<string | null>>();
  return (name) => {
    let got = known.get(name);
    if (!got) known.set(name, (got = orNull(g.get<{ id: string }>(`/me/mailFolders/${name}?$select=id`)).then((f) => f?.id ?? null)));
    return got;
  };
}

const FOLDER_OF: Record<MailQuery['box'], string> = { inbox: '/me/mailFolders/inbox/messages', sent: '/me/mailFolders/sentitems/messages', trash: '/me/mailFolders/deleteditems/messages', all: '/me/messages' };

/** 검색 연산자는 사용자의 낱말에서 벗겨 낸다. */
const plain = (words: string): string => words.replace(/[:"(){}\\*]/g, ' ').replace(/(^|\s)-+/g, '$1').trim();
const day = (d: Date): string => d.toISOString().slice(0, 10);
const instant = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

export function outlookSource(baseUrl: string, call: AuthedFetch): MailSource {
  const g = graph(baseUrl, call);
  const folder = folders(g);

  const one = (mailId: string, select: string, prefer?: string): Promise<Message | null> => orNull(g.get<Message>(`/me/messages/${id(mailId)}?$select=${select}`, prefer));
  const summaryOf = async (m: Message): Promise<MailSummary> => ({
    id: m.id,
    from: addressText(m.from),
    subject: m.subject ?? '',
    snippet: unescape(m.bodyPreview ?? '').slice(0, SNIPPET),
    date: new Date(m.receivedDateTime ?? 0),
    fromMe: !!m.isDraft || (!!m.parentFolderId && m.parentFolderId === (await folder('sentitems'))),
    threadKey: m.conversationId ?? m.id,
    replyTo: [],
  });

  const list = async (q: MailQuery): Promise<string[]> => {
    const words = [q.from ? `from:${plain(q.from)}` : '', q.subject ? `subject:${plain(q.subject)}` : '', q.text ? plain(q.text) : ''].filter(Boolean);
    const params: Record<string, string> = { $select: SUMMARY, $top: String(Math.min(q.limit, PAGE)) };
    // `$search` 는 `$filter`·`$orderby` 와 함께 쓰지 못한다.
    if (q.thread) params.$filter = `conversationId eq ${quoted(q.thread)}`;
    else if (words.length) {
      if (q.since) words.push(`received>=${day(q.since)}`);
      if (q.until) words.push(`received<=${day(q.until)}`);
      if (q.attachment) words.push('hasattachments:true');
      params.$search = `"${words.join(' ')}"`;
    } else {
      // 정렬하는 값은 거르는 조건의 맨 앞에 있어야 한다.
      params.$filter = [
        `receivedDateTime ge ${q.since ? instant(q.since) : '1900-01-01T00:00:00Z'}`,
        ...(q.until ? [`receivedDateTime le ${instant(q.until)}`] : []),
        ...(q.attachment ? ['hasAttachments eq true'] : []),
      ].join(' and ');
      params.$orderby = 'receivedDateTime desc';
    }
    // 모든 편지함에는 휴지통·스팸·임시보관도 있다.
    const hidden: Array<string | null> = q.box === 'all' || q.thread ? await Promise.all([folder('deleteditems'), folder('junkemail')]) : [];
    const path = q.thread ? FOLDER_OF.all : FOLDER_OF[q.box];
    const out: Message[] = [];
    let next: string | undefined = `${path}${query(params)}`;
    while (next && (out.length < q.limit || q.thread)) {
      const got: { value?: Message[]; '@odata.nextLink'?: string } = await g.get(next);
      out.push(
        ...(got.value ?? []).filter((m) => {
          const at = new Date(m.receivedDateTime ?? 0);
          return !hidden.includes(m.parentFolderId ?? '') && !(q.excludeBulk && m.inferenceClassification === 'other') && !(q.since && at < q.since) && !(q.until && at > q.until);
        }),
      );
      next = got['@odata.nextLink'];
    }
    return out.sort((a, b) => Date.parse(b.receivedDateTime ?? '') - Date.parse(a.receivedDateTime ?? '')).slice(0, q.limit).map((m) => m.id);
  };

  const newest = async (): Promise<string> => {
    const [m] = (await g.get<{ value?: Message[] }>(`${FOLDER_OF.inbox}${query({ $select: 'id,receivedDateTime', $orderby: 'receivedDateTime desc', $top: '1' })}`)).value ?? [];
    return JSON.stringify(m ? { t: m.receivedDateTime, ids: [m.id] } : { t: instant(new Date()), ids: [] });
  };

  return {
    list,
    async summaries(ids) {
      const got = await inParallel(ids, (mailId) => one(mailId, SUMMARY));
      return Promise.all(got.flatMap((m) => (m ? [summaryOf(m)] : [])));
    },
    async message(mailId): Promise<MailMessage | null> {
      const m = await one(mailId, `${SUMMARY},body`, 'outlook.body-content-type="text"');
      return m ? { ...(await summaryOf(m)), body: (m.body?.content ?? '').replace(/\r\n/g, '\n').trim() } : null;
    },
    async attachments(mailId) {
      const got = await orNull(g.get<{ value?: Array<{ '@odata.type'?: string; id: string; name?: string; contentType?: string; size?: number; isInline?: boolean }> }>(`/me/messages/${id(mailId)}/attachments?$select=id,name,contentType,size,isInline`));
      return (got?.value ?? [])
        .filter((a) => !a.isInline && (!a['@odata.type'] || a['@odata.type'].endsWith('fileAttachment')))
        .map((a) => ({
          name: a.name ?? 'attachment',
          mime: a.contentType ?? 'application/octet-stream',
          size: a.size ?? 0,
          load: async () => new Uint8Array(await (await g.send(`/me/messages/${id(mailId)}/attachments/${id(a.id)}/$value`)).arrayBuffer()),
        }));
    },
    async headers(mailId) {
      const m = await one(mailId, 'from,replyTo,toRecipients,ccRecipients,subject,internetMessageId,conversationId,internetMessageHeaders');
      if (!m) return null;
      const references = m.internetMessageHeaders?.find((h) => h.name.toLowerCase() === 'references')?.value ?? '';
      return { from: addressText(m.from), replyTo: addressList(m.replyTo), to: addressList(m.toRecipients), cc: addressList(m.ccRecipients), subject: m.subject ?? '', messageId: m.internetMessageId ?? '', references, threadKey: m.conversationId ?? mailId };
    },
    async changes(cursor, limit) {
      if (cursor === null) return { ids: [], cursor: await newest() };
      let at: { t: string; ids: string[] };
      try {
        at = JSON.parse(cursor) as { t: string; ids: string[] };
        if (Number.isNaN(Date.parse(at.t))) throw new Error('cursor');
      } catch {
        const next = await newest();
        return { ids: await list({ box: 'inbox', since: new Date(Date.now() - 2 * DAY), limit }), cursor: next };
      }
      const got = await since(g, at, limit);
      return { ids: got.mails.map((m) => m.id), cursor: JSON.stringify(got.at) };
    },
    close: async () => {},
  };
}

/** [at] 뒤에 받은편지함에 온 것을 오래된 것부터 [max] 개. 같은 초에 온 것은 id 로 가른다. */
async function since(g: Graph, at: { t: string; ids: string[] }, max: number): Promise<{ mails: Message[]; at: { t: string; ids: string[] } }> {
  const path = `${FOLDER_OF.inbox}${query({ $select: SUMMARY, $filter: `receivedDateTime ge ${at.t}`, $orderby: 'receivedDateTime asc', $top: String(Math.min(max + at.ids.length, PAGE)) })}`;
  const mails = (await g.all<Message>(path, max + at.ids.length)).filter((m) => !at.ids.includes(m.id)).slice(0, max);
  const last = mails.at(-1)?.receivedDateTime;
  if (!last) return { mails, at };
  const same = mails.filter((m) => m.receivedDateTime === last).map((m) => m.id);
  return { mails, at: { t: last, ids: last === at.t ? [...at.ids, ...same] : same } };
}

const recipients = (list: string[]) => list.map((entry) => {
  const named = /^\s*"?(.*?)"?\s*<([^<>]*)>\s*$/.exec(entry);
  return { emailAddress: named ? { name: named[1]!, address: named[2]! } : { address: entry.trim() } };
});

export function outlookSink(baseUrl: string, call: AuthedFetch): MailSink {
  const g = graph(baseUrl, call);
  const folder = folders(g);

  /** 첨부가 큰 메일과 임시보관. 답장이면 원래 메일의 답장으로 만들어 같은 대화에 둔다. */
  const draft = async (mail: OutgoingMail): Promise<{ id: string; conversationId?: string }> => {
    const message = {
      subject: mail.subject,
      body: { contentType: 'Text', content: mail.body },
      toRecipients: recipients(mail.to),
      ccRecipients: recipients(mail.cc),
      bccRecipients: recipients(mail.bcc),
    };
    const original = mail.inReplyTo && mail.threadKey ? (await g.get<{ value?: Message[] }>(`/me/messages${query({ $filter: `internetMessageId eq ${quoted(mail.inReplyTo)}`, $select: 'id', $top: '1' })}`)).value?.[0] : undefined;
    let made: Message;
    if (original) {
      made = (await (await g.send(`/me/messages/${id(original.id)}/createReply`, { method: 'POST' })).json()) as Message;
      await g.send(`/me/messages/${id(made.id)}`, { method: 'PATCH', body: message });
    } else made = (await (await g.send('/me/messages', { method: 'POST', body: message })).json()) as Message;
    for (const a of mail.attachments) {
      const session = (await (
        await g.send(`/me/messages/${id(made.id)}/attachments/createUploadSession`, { method: 'POST', body: { AttachmentItem: { attachmentType: 'file', name: a.name, size: a.data.byteLength, contentType: a.mime } } })
      ).json()) as { uploadUrl: string };
      await upload(session.uploadUrl, a.data);
    }
    return made;
  };
  /** 올리기 주소는 그 자체에 권한이 있어 토큰을 붙이지 않는다. */
  const upload = async (url: string, data: Uint8Array): Promise<void> => {
    if (new URL(url).protocol !== new URL(baseUrl).protocol) throw failed(0);
    for (let from = 0; from < data.byteLength; from += CHUNK) {
      const chunk = data.slice(from, from + CHUNK);
      const res = await fetch(url, {
        method: 'PUT',
        headers: { 'content-range': `bytes ${from}-${from + chunk.byteLength - 1}/${data.byteLength}` },
        body: chunk,
        redirect: 'error',
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      }).catch(() => {
        throw failed(0);
      });
      if (!res.ok) throw failed(res.status);
    }
  };
  /** 4xx 는 받지 않은 것이다. */
  const deliver = async (path: string, o: Send): Promise<void> => {
    const res = await g.raw(path, { ...o, method: 'POST', timeout: UPLOAD_TIMEOUT_MS }).catch((e: unknown) => {
      if (e instanceof NotSent) throw new MailNotSent('microsoft not sent');
      throw e;
    });
    if (res.ok) return;
    const error = failed(res.status);
    if (res.status < 500 && res.status !== 408) throw new MailNotSent(`microsoft ${res.status}`);
    throw error;
  };

  const categories = async () => (await g.get<{ value?: Array<{ id: string; displayName: string }> }>('/me/outlook/masterCategories')).value ?? [];
  const named = async (name: string) => (await categories()).find((c) => c.displayName.toLowerCase() === name.toLowerCase()) ?? null;
  const create = (name: string) => g.send('/me/outlook/masterCategories', { method: 'POST', body: { displayName: name, color: 'preset0' } });

  return {
    async send(mail) {
      const raw = rfc822(mail);
      // `sendMail` 은 아무것도 돌려주지 않는다. 새 대화의 키가 필요하면 임시보관을 거쳐 보낸다.
      if (raw.byteLength <= MIME_MAX && !(mail.trackThread && !mail.threadKey)) {
        await deliver('/me/sendMail', { body: raw.toString('base64'), type: 'text/plain' });
        return mail.threadKey ?? null;
      }
      let made: { id: string; conversationId?: string };
      try {
        made = await draft(mail);
      } catch (e) {
        if (e instanceof ConnectionClosed) throw e;
        // 보내기를 부르기 전이라 보내지 않은 것이 확실하다.
        throw new MailNotSent((e as Error).message);
      }
      await deliver(`/me/messages/${id(made.id)}/send`, {});
      return mail.threadKey ?? made.conversationId ?? null;
    },
    saveDraft: async (mail) => void (await draft(mail)),
    async change(ids, action, label, from) {
      const none = { changed: [], inbox: [] };
      if (action === 'label_create' || action === 'label_delete') {
        const found = await named(label!);
        if (action === 'label_create') {
          if (found) return none;
          await create(label!);
          return { ...none, created: true };
        }
        if (found) await g.send(`/me/outlook/masterCategories/${id(found.id)}`, { method: 'DELETE' });
        return none;
      }
      const [inbox, trash] = await Promise.all([folder('inbox'), folder('deleteditems')]);
      const have = (await inParallel(ids, (mailId) => orNull(g.get<Message>(`/me/messages/${id(mailId)}?$select=id,parentFolderId,isRead,flag,importance,categories`)))).flatMap((m) => (m ? [m] : []));
      const move = (destinationId: string) => (m: Message) => g.send(`/me/messages/${id(m.id)}/move`, { method: 'POST', body: { destinationId } });
      const patch = (body: (m: Message) => object) => (m: Message) => g.send(`/me/messages/${id(m.id)}`, { method: 'PATCH', body: body(m) });
      const name = label?.toLowerCase();
      const has = (m: Message) => !!m.categories?.some((c) => c.toLowerCase() === name);
      const flagged = (m: Message) => m.flag?.flagStatus === 'flagged';
      const OPS: Partial<Record<MailAction, [todo: (m: Message) => boolean, run: (m: Message) => Promise<unknown>]>> = {
        archive: [(m) => m.parentFolderId === inbox, move('archive')],
        unarchive: [(m) => m.parentFolderId !== inbox && m.parentFolderId !== trash, move('inbox')],
        trash: [(m) => m.parentFolderId !== trash, move('deleteditems')],
        untrash: [(m) => m.parentFolderId === trash, (m) => move(from?.[m.id] ?? 'inbox')(m)],
        read: [(m) => !m.isRead, patch(() => ({ isRead: true }))],
        unread: [(m) => !!m.isRead, patch(() => ({ isRead: false }))],
        star: [(m) => !flagged(m), patch(() => ({ flag: { flagStatus: 'flagged' } }))],
        unstar: [flagged, patch(() => ({ flag: { flagStatus: 'notFlagged' } }))],
        important: [(m) => m.importance !== 'high', patch(() => ({ importance: 'high' }))],
        unimportant: [(m) => m.importance === 'high', patch(() => ({ importance: 'normal' }))],
        label_add: [(m) => !has(m), patch((m) => ({ categories: [...(m.categories ?? []), label] }))],
        label_remove: [has, patch((m) => ({ categories: (m.categories ?? []).filter((c) => c.toLowerCase() !== name) }))],
      };
      const op = OPS[action];
      if (!op) return none;
      if (action === 'label_add' && !(await named(label!))) await create(label!);
      const todo = have.filter(op[0]);
      for (const m of todo) await op[1](m);
      return {
        changed: todo.map((m) => m.id),
        inbox: todo.filter((m) => m.parentFolderId === inbox).map((m) => m.id),
        ...(action === 'trash' ? { from: Object.fromEntries(todo.map((m) => [m.id, m.parentFolderId!])) } : {}),
      };
    },
  };
}

export function outlookMailWatch(baseUrl: string, call: AuthedFetch): MailWatch {
  const g = graph(baseUrl, call);
  const watched = (m: Message): WatchedMail => ({
    id: m.id,
    from: addressText(m.from),
    subject: m.subject ?? '',
    snippet: unescape(m.bodyPreview ?? '').slice(0, SNIPPET),
    date: new Date(m.receivedDateTime ?? 0),
    skip: !!m.isDraft,
    bulk: m.inferenceClassification === 'other',
    thread: m.conversationId ?? m.id,
    body: async () => (await g.get<Message>(`/me/messages/${id(m.id)}?$select=body`, 'outlook.body-content-type="text"')).body?.content ?? '',
  });
  return {
    async read(position, { max }) {
      if (!position?.t) {
        const [m] = (await g.get<{ value?: Message[] }>(`${FOLDER_OF.inbox}${query({ $select: 'id,receivedDateTime', $orderby: 'receivedDateTime desc', $top: '1' })}`)).value ?? [];
        return { mails: [], position: m ? { t: m.receivedDateTime!, ids: [m.id] } : { t: instant(new Date()), ids: [] } };
      }
      const got = await since(g, { t: position.t, ids: position.ids ?? [] }, max);
      return { mails: got.mails.map(watched), position: got.at };
    },
    close: async () => {},
  };
}

// ---- 캘린더 ----

interface Moment {
  dateTime: string;
  timeZone?: string;
}

interface Pattern {
  type: 'daily' | 'weekly' | 'absoluteMonthly' | 'relativeMonthly' | 'absoluteYearly' | 'relativeYearly';
  interval?: number;
  daysOfWeek?: string[];
  dayOfMonth?: number;
  month?: number;
  index?: string;
  firstDayOfWeek?: string;
}

interface Recurrence {
  pattern: Pattern;
  range: { type: 'endDate' | 'noEnd' | 'numbered'; startDate: string; endDate?: string; numberOfOccurrences?: number };
}

export interface OutlookEvent {
  id: string;
  '@odata.etag'?: string;
  '@removed'?: object;
  type?: 'singleInstance' | 'occurrence' | 'exception' | 'seriesMaster';
  seriesMasterId?: string | null;
  transactionId?: string | null;
  subject?: string;
  location?: { displayName?: string };
  body?: { contentType?: string; content?: string };
  start?: Moment;
  end?: Moment;
  isAllDay?: boolean;
  isCancelled?: boolean;
  isOrganizer?: boolean;
  createdDateTime?: string;
  lastModifiedDateTime?: string;
  responseStatus?: { response?: string };
  attendees?: Array<Address & { type?: string; status?: { response?: string } }>;
  recurrence?: Recurrence | null;
}

const EVENT = 'id,type,seriesMasterId,transactionId,subject,location,start,end,isAllDay,isCancelled,isOrganizer,createdDateTime,lastModifiedDateTime,responseStatus,attendees';
const RESPONSE: Record<string, string> = { accepted: 'accepted', declined: 'declined', tentativelyAccepted: 'tentative' };
const responseOf = (e: OutlookEvent): string => RESPONSE[e.responseStatus?.response ?? ''] ?? 'needsAction';

/** UTC 로 받은 시각. 종일 일정의 날짜는 시간대로 밀려 올 수 있어 가장 가까운 날로 맞춘다. */
const utc = (m: Moment): Date => new Date(`${m.dateTime.slice(0, 19)}Z`);
const dateOf = (m: Moment): string => day(new Date(utc(m).getTime() + DAY / 2));
const atOf = (e: OutlookEvent, m: Moment, timeZone: string): Date => (e.isAllDay ? instantOf(new Date(`${dateOf(m)}T00:00:00Z`), timeZone) : utc(m));

const calendarView = (calendarId: string | null, from: Date, to: Date, extra: Record<string, string> = {}) =>
  `${calendarId === null ? '/me/calendarView' : `/me/calendars/${id(calendarId)}/calendarView`}${query({ startDateTime: from.toISOString(), endDateTime: to.toISOString(), $select: EVENT, ...extra })}`;

export function outlookCalendarSource(baseUrl: string, call: AuthedFetch, o: { own?: boolean } = {}): CalendarSource {
  const g = graph(baseUrl, call);
  const others = async (): Promise<string[]> => {
    const got = await g.get<{ value?: Array<{ id: string; isDefaultCalendar?: boolean }> }>(`/me/calendars${query({ $select: 'id,isDefaultCalendar', $top: '50' })}`);
    return (got.value ?? []).filter((c) => !c.isDefaultCalendar).map((c) => c.id).slice(0, OTHER_CALENDARS_MAX);
  };
  return {
    async list({ from, to, text, limit, timeZone }) {
      const words = text?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
      const read = async (calendarId: string | null): Promise<CalendarEvent[]> => {
        const out: CalendarEvent[] = [];
        let next: string | undefined = calendarView(calendarId, from, to, { $orderby: 'start/dateTime', $top: String(PAGE) });
        while (next && out.length < limit) {
          const got: { value?: OutlookEvent[]; '@odata.nextLink'?: string } = await g.get(next, UTC);
          for (const e of got.value ?? []) {
            if (e.isCancelled || !e.start || !e.end) continue;
            const where = `${e.subject ?? ''} ${e.location?.displayName ?? ''}`.toLowerCase();
            if (!words.every((w) => where.includes(w))) continue;
            const event: CalendarEvent = { id: e.id, title: e.subject || '(제목 없음)', start: atOf(e, e.start, timeZone), end: atOf(e, e.end, timeZone), allDay: !!e.isAllDay, place: e.location?.displayName || null, ...(e.seriesMasterId ? { seriesId: e.seriesMasterId } : {}) };
            if (calendarId !== null) event.readonly = true;
            else if (e.attendees?.length) {
              event.attendees = e.attendees.map((a) => ({ email: a.emailAddress?.address ?? '', self: false, response: RESPONSE[a.status?.response ?? ''] ?? 'needsAction' }));
              // 참석자 목록의 어느 것이 나인지는 알려 주지 않는다. 내 응답은 일정에 따로 온다.
              if (e.isOrganizer === false) {
                event.attendees.push({ email: '', self: true, response: responseOf(e) });
                event.invitedByOther = true;
              }
            }
            out.push(event);
          }
          next = got['@odata.nextLink'];
        }
        return out.slice(0, limit);
      };
      const out = await read(null);
      for (const calendarId of o.own ? [] : await others()) {
        try {
          out.push(...(await read(calendarId)).filter((ev) => !out.some((x) => x.id === ev.id)));
        } catch (e) {
          if (!(e instanceof GoogleApiError) || (e.status !== 403 && e.status !== 404)) throw e;
        }
      }
      return out.sort((a, b) => a.start.getTime() - b.start.getTime()).slice(0, limit);
    },
  };
}

/** 지켜보는 기간. 하루 전부터 이만큼 앞까지를 한 번 잡고, 한 달이 지나면 다시 잡는다. */
const WATCH_AHEAD = 400 * DAY;
const WATCH_RENEW = 30 * DAY;

export function outlookCalendarWatch(baseUrl: string, call: AuthedFetch, timeZone: string): CalendarWatch {
  const g = graph(baseUrl, call);
  const event = (e: OutlookEvent): WatchedEvent => ({
    id: e.id,
    ...(e.seriesMasterId ? { seriesId: e.seriesMasterId } : {}),
    ...(e.transactionId ? { origin: e.transactionId } : {}),
    title: e.subject ?? '',
    start: e.start ? atOf(e, e.start, timeZone) : null,
    end: e.end ? atOf(e, e.end, timeZone) : null,
    allDay: !!e.isAllDay,
    // 지운 일정은 id 만 온다.
    updated: new Date(e.lastModifiedDateTime ?? (e['@removed'] ? Date.now() : 0)),
    created: new Date(e.createdDateTime ?? 0),
    recurring: e.type === 'seriesMaster',
    cancelled: !!e.isCancelled || !!e['@removed'],
    declined: e.responseStatus?.response === 'declined',
  });
  const one = async (eventId: string) => orNull(g.get<OutlookEvent>(`/me/events/${id(eventId)}?$select=${EVENT}`, UTC));

  /** 마지막 쪽의 `@odata.deltaLink` 까지 읽는다. */
  const delta = async (path: string): Promise<{ items: OutlookEvent[]; link: string }> => {
    const items: OutlookEvent[] = [];
    let next = path;
    for (;;) {
      const got = await g.get<{ value?: OutlookEvent[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string }>(next, `${UTC}, odata.maxpagesize=${PAGE}`);
      items.push(...(got.value ?? []));
      if (got['@odata.nextLink']) next = got['@odata.nextLink'];
      else if (got['@odata.deltaLink']) return { items, link: got['@odata.deltaLink'] };
      else throw new Error('calendar_sync_token_missing');
    }
  };
  /** 반복의 회차는 제목 없이 오기도 해 다시 읽는다. */
  const filled = async (items: OutlookEvent[]): Promise<WatchedEvent[]> =>
    (await inParallel(items, async (e) => (e['@removed'] || e.subject !== undefined ? e : await one(e.id)))).flatMap((e) => (e ? [event(e)] : []));
  const start = async () => {
    const now = Date.now();
    const got = await delta(`/me/calendarView/delta${query({ startDateTime: new Date(now - DAY).toISOString(), endDateTime: new Date(now + WATCH_AHEAD).toISOString() })}`);
    return { items: got.items, token: JSON.stringify({ at: now, link: got.link }) };
  };

  return {
    async changes(token) {
      if (token) {
        try {
          const saved = JSON.parse(token) as { at: number; link: string };
          const got = await delta(saved.link);
          const next = Date.now() - saved.at > WATCH_RENEW ? (await start()).token : JSON.stringify({ at: saved.at, link: got.link });
          return { events: await filled(got.items), token: next };
        } catch (e) {
          if (!(e instanceof SyntaxError) && !(e instanceof GoogleApiError && e.status === 410)) throw e;
        }
      }
      const full = await start();
      return { events: [], token: full.token, all: await filled(full.items) };
    },
    async list(from, to) {
      return (await g.all<OutlookEvent>(calendarView(null, from, to, { $top: String(PAGE) }), 2_500, UTC)).map(event);
    },
    async get(eventId) {
      const e = await one(eventId);
      return e ? event(e) : null;
    },
  };
}

// ---- 캘린더에 쓰기 ----

const DAYS: Record<string, string> = { SU: 'sunday', MO: 'monday', TU: 'tuesday', WE: 'wednesday', TH: 'thursday', FR: 'friday', SA: 'saturday' };
const CODES = Object.keys(DAYS);
const INDEXES: Record<string, string> = { '1': 'first', '2': 'second', '3': 'third', '4': 'fourth', '5': 'last', '-1': 'last' };

/** `RRULE:…` 을 Graph 의 반복으로. [startDate] 는 첫 회차의 날짜다. */
export function recurrenceOf(rule: string, startDate: string): Recurrence {
  const part = Object.fromEntries(rule.replace(/^RRULE:/, '').split(';').map((p) => p.split('=') as [string, string]));
  const first = new Date(`${startDate}T00:00:00Z`);
  const byDay = part.BYDAY?.split(',') ?? [];
  const days = byDay.map((d) => DAYS[d.slice(-2)]!);
  const ordinal = byDay[0]?.slice(0, -2) || null;
  const interval = Number(part.INTERVAL ?? 1);
  const dayOfMonth = Number(part.BYMONTHDAY ?? first.getUTCDate());
  const month = first.getUTCMonth() + 1;
  const pattern: Pattern =
    part.FREQ === 'DAILY' && !days.length
      ? { type: 'daily', interval }
      : part.FREQ === 'DAILY' || part.FREQ === 'WEEKLY'
        ? { type: 'weekly', interval, daysOfWeek: days.length ? days : [DAYS[CODES[first.getUTCDay()]!]!], firstDayOfWeek: 'monday' }
        : ordinal || dayOfMonth === -1
          ? { type: part.FREQ === 'MONTHLY' ? 'relativeMonthly' : 'relativeYearly', interval, daysOfWeek: days.length ? days : Object.values(DAYS), index: INDEXES[ordinal ?? '-1']!, ...(part.FREQ === 'YEARLY' ? { month } : {}) }
          : { type: part.FREQ === 'MONTHLY' ? 'absoluteMonthly' : 'absoluteYearly', interval, dayOfMonth, ...(part.FREQ === 'YEARLY' ? { month } : {}) };
  const until = part.UNTIL ? `${part.UNTIL.slice(0, 4)}-${part.UNTIL.slice(4, 6)}-${part.UNTIL.slice(6, 8)}` : null;
  const range: Recurrence['range'] = part.COUNT ? { type: 'numbered', startDate, numberOfOccurrences: Number(part.COUNT) } : until ? { type: 'endDate', startDate, endDate: until } : { type: 'noEnd', startDate };
  return { pattern, range };
}

/** Graph 의 반복을 `RRULE:…` 로. */
export function ruleOf({ pattern: p, range }: Recurrence): string {
  const freq = p.type === 'daily' ? 'DAILY' : p.type === 'weekly' ? 'WEEKLY' : p.type.endsWith('Monthly') ? 'MONTHLY' : 'YEARLY';
  const codes = (p.daysOfWeek ?? []).map((d) => CODES.find((c) => DAYS[c] === d)!);
  const index = Object.entries(INDEXES).find(([k, v]) => v === p.index && k !== '5')?.[0];
  const ordinal = p.type.startsWith('relative') ? (index ?? '1') : '';
  return `RRULE:${[
    `FREQ=${freq}`,
    ...((p.interval ?? 1) > 1 ? [`INTERVAL=${p.interval}`] : []),
    ...(range.type === 'numbered' ? [`COUNT=${range.numberOfOccurrences}`] : range.type === 'endDate' ? [`UNTIL=${range.endDate!.replace(/-/g, '')}`] : []),
    ...(codes.length ? [`BYDAY=${codes.map((c) => `${ordinal}${c}`).join(',')}`] : []),
    ...(p.type.startsWith('absolute') && p.dayOfMonth ? [`BYMONTHDAY=${p.dayOfMonth}`] : []),
  ].join(';')}`;
}

const momentOf = (t: GoogleTime): Moment => (t.date ? { dateTime: `${t.date}T00:00:00`, timeZone: 'UTC' } : { dateTime: t.dateTime!.replace(/Z$/, ''), timeZone: t.timeZone ?? 'UTC' });

/** 구글 꼴의 고칠 칸을 Graph 의 칸으로. 확인 카드와 되돌리기 카드는 구글 꼴로 담는다. */
export function eventBody(b: GoogleBody): Partial<OutlookEvent> {
  return {
    ...(b.summary !== undefined ? { subject: b.summary } : {}),
    ...(b.location !== undefined ? { location: { displayName: b.location ?? '' } } : {}),
    ...(b.description !== undefined ? { body: { contentType: 'text', content: b.description } } : {}),
    ...(b.start ? { start: momentOf(b.start), isAllDay: !!b.start.date } : {}),
    ...(b.end ? { end: momentOf(b.end) } : {}),
    ...(b.recurrence?.length && b.start ? { recurrence: recurrenceOf(b.recurrence[0]!, (b.start.date ?? b.start.dateTime!).slice(0, 10)) } : {}),
    ...(b.attendees ? { attendees: b.attendees.filter((a) => a.email).map((a) => ({ emailAddress: { address: a.email! }, type: 'required' })) } : {}),
  };
}

const timeOf = (e: OutlookEvent, m: Moment): GoogleTime => (e.isAllDay ? { date: dateOf(m) } : { dateTime: utc(m).toISOString(), timeZone: 'UTC' });

function fullOf(e: OutlookEvent): GoogleEventFull {
  return {
    id: e.id,
    ...(e['@odata.etag'] ? { etag: e['@odata.etag'] } : {}),
    ...(e.subject !== undefined ? { summary: e.subject } : {}),
    ...(e.location?.displayName ? { location: e.location.displayName } : {}),
    ...(e.start ? { start: timeOf(e, e.start) } : {}),
    ...(e.end ? { end: timeOf(e, e.end) } : {}),
    ...(e.recurrence ? { recurrence: [ruleOf(e.recurrence)] } : {}),
    ...(e.attendees?.length ? { attendees: e.attendees.map((a) => ({ email: a.emailAddress?.address ?? '', responseStatus: RESPONSE[a.status?.response ?? ''] ?? 'needsAction' })) } : {}),
  };
}

const ANSWER = { accepted: 'accept', declined: 'decline', tentative: 'tentativelyAccept' } as const;

/** 기본 캘린더에 쓴다. [GoogleChange] 를 그대로 받는다. 참석자가 있으면 Graph 는 늘 알린다. */
export function outlookCalendarWriter(baseUrl: string, authed: AuthedFetch) {
  const g = graph(baseUrl, authed);
  const call = async (path: string, o: Send, ok: number[] = []): Promise<OutlookEvent | null> => {
    const res = await g.raw(path, { ...o, prefer: UTC });
    if (ok.includes(res.status)) return null;
    if (res.status === 412 || res.status === 404) throw new EventChanged();
    if (!res.ok) throw new Error(`calendar ${res.status}`);
    return res.status === 204 || res.status === 202 ? null : ((await res.json()) as OutlookEvent);
  };
  const read = async (eventId: string) => (await call(`/me/events/${id(eventId)}?$select=${EVENT},recurrence,body`, {}))!;

  return {
    get: async (eventId: string): Promise<GoogleEventFull> => fullOf(await read(eventId)),
    /** 하고 나서 그 반대 동작을 돌려준다. 되돌릴 것이 없으면 null. */
    async apply(change: GoogleChange): Promise<GoogleChange | null> {
      const path = `/me/events/${id(change.eventId)}`;
      switch (change.op) {
        case 'insert': {
          // 같은 `transactionId` 로는 한 번만 만들어진다.
          const made = await call('/me/events', { method: 'POST', body: { ...eventBody(change.body), transactionId: change.eventId } }, [409]);
          return made && { op: 'remove', eventId: made.id, etag: made['@odata.etag'], notify: change.notify };
        }
        case 'patch': {
          const made = await call(path, { method: 'PATCH', body: eventBody(change.body), etag: change.etag }).catch(async (e: unknown) => {
            if (!(e instanceof EventChanged)) throw e;
            const now = await read(change.eventId);
            if (!alreadyPatched(fullOf(now), change.body)) throw e;
            return now;
          });
          return change.back && { op: 'patch', eventId: change.eventId, body: change.back, back: null, etag: made?.['@odata.etag'], notify: change.notify };
        }
        case 'remove': {
          // 지운 일정은 되살릴 수 없어, 되돌리면 읽어 둔 값으로 다시 만든다.
          // 이미 없으면 지우려던 상태다. 읽어 둔 값이 없어 되돌리기는 남기지 않는다.
          const before = await read(change.eventId).catch((e: unknown) => {
            if (e instanceof EventChanged) return null;
            throw e;
          });
          if (!before) return null;
          await call(path, { method: 'DELETE', etag: change.etag }, [404, 410]);
          const full = fullOf(before);
          const body: GoogleBody = {
            summary: full.summary ?? '',
            ...(full.location ? { location: full.location } : {}),
            ...(before.body?.content ? { description: before.body.content } : {}),
            start: full.start,
            end: full.end,
            ...(full.recurrence ? { recurrence: full.recurrence } : {}),
            ...(before.isOrganizer !== false && full.attendees ? { attendees: full.attendees } : {}),
          };
          return { op: 'insert', eventId: randomUUID().replaceAll('-', ''), body, notify: change.notify };
        }
        case 'respond': {
          const now = await read(change.eventId);
          if (now.isOrganizer !== false) throw new EventChanged();
          const prior = responseOf(now) as Extract<GoogleChange, { op: 'respond' }>['response'];
          if (change.response === 'needsAction') return null;
          await call(`${path}/${ANSWER[change.response]}`, { method: 'POST', body: { sendResponse: true } });
          return prior === 'needsAction' ? null : { op: 'respond', eventId: change.eventId, response: prior };
        }
      }
    },
  };
}
