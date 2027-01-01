// 가짜 Microsoft(명세 21 §16.34): 동의·토큰과 Graph 의 메일·캘린더 일부. 상태는 프로세스 메모리에만 있다.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { MICROSOFT_SCOPES } from '@pickle/protocol';

export interface DevMail {
  id: string;
  folder: string;
  subject: string;
  from: { emailAddress: { name?: string; address: string } };
  toRecipients: Array<{ emailAddress: { address: string } }>;
  body: string;
  receivedDateTime: string;
  isRead: boolean;
  flag: { flagStatus: string };
  importance: string;
  categories: string[];
  conversationId: string;
  inferenceClassification: string;
  internetMessageId: string;
  isDraft?: boolean;
  attachments?: Array<{ id: string; name: string; contentType: string; data: Buffer }>;
}

export interface DevEvent {
  id: string;
  subject: string;
  location?: { displayName?: string };
  body?: { contentType: string; content: string };
  start: { dateTime: string; timeZone?: string };
  end: { dateTime: string; timeZone?: string };
  isAllDay?: boolean;
  isCancelled?: boolean;
  isOrganizer?: boolean;
  attendees?: Array<{ emailAddress: { address: string }; type?: string; status?: { response: string } }>;
  responseStatus?: { response: string };
  recurrence?: object | null;
  transactionId?: string;
  createdDateTime: string;
  lastModifiedDateTime: string;
  etag: number;
}

export interface DevMailbox {
  mails: DevMail[];
  events: DevEvent[];
  categories: Array<{ id: string; displayName: string }>;
  /** 보낸 MIME 글. */
  sent: string[];
  /** 지운 일정의 id. */
  removed: string[];
}

interface Account {
  sub: string;
  email: string;
  scopes: string[];
}

const boxes = new Map<string, DevMailbox>();
const codes = new Map<string, Account & { redirectUri: string; challenge: string }>();
const refreshTokens = new Map<string, Account>();
const accessTokens = new Map<string, Account>();

const token = () => randomBytes(24).toString('base64url');
const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export const devMail = (m: Partial<DevMail> & { subject: string }): DevMail => {
  const mailId = m.id ?? randomUUID();
  return {
    id: mailId,
    folder: 'inbox',
    from: { emailAddress: { name: '김하늘', address: 'sky@example.com' } },
    toRecipients: [],
    body: '',
    receivedDateTime: stamp(Date.now()),
    isRead: false,
    flag: { flagStatus: 'notFlagged' },
    importance: 'normal',
    categories: [],
    conversationId: `c-${mailId}`,
    inferenceClassification: 'focused',
    internetMessageId: `<${mailId}@example.com>`,
    ...m,
  };
};

/** 계정의 편지함. 처음 읽을 때 메일 한 통이 있다. */
export function devOutlook(email: string): DevMailbox {
  let box = boxes.get(email);
  if (!box) boxes.set(email, (box = { mails: [devMail({ id: 'm1', subject: '회의 일정', body: '금요일 3시에 만나요.', receivedDateTime: stamp(Date.now() - 3_600_000) })], events: [], categories: [], sent: [], removed: [] }));
  return box;
}

const json = (res: ServerResponse, status: number, body?: object) => void res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(body ? JSON.stringify(body) : undefined);

async function read(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function issue(res: ServerResponse, account: Account): void {
  const access = `access-${token()}`;
  const refresh = `refresh-${token()}`;
  accessTokens.set(access, account);
  refreshTokens.set(refresh, account);
  const claims = Buffer.from(JSON.stringify({ sub: account.sub, preferred_username: account.email })).toString('base64url');
  json(res, 200, { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: 'Bearer', scope: account.scopes.filter((s) => s !== 'offline_access').join(' '), id_token: `dev.${claims}.dev` });
}

async function oauth(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const q = url.searchParams;
  switch (`${req.method} ${url.pathname}`) {
    case 'GET /authorize': {
      const hidden = ['redirect_uri', 'state', 'code_challenge'].map((k) => `<input type="hidden" name="${k}" value="${(q.get(k) ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}">`).join('');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(
        `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>가짜 Microsoft(시험용)</title></head><body><h1>가짜 Microsoft</h1><form method="get" action="/approve">${hidden}<p><label>계정 <input name="account" type="email" value="me@outlook.example"></label></p><p><button name="decision" value="allow">허용</button> <button name="decision" value="deny">거절</button></p></form></body></html>`,
      );
      return true;
    }
    case 'GET /approve': {
      const redirectUri = q.get('redirect_uri') ?? '';
      const back = new URL(redirectUri);
      back.searchParams.set('state', q.get('state') ?? '');
      if (q.get('decision') === 'deny') back.searchParams.set('error', 'access_denied');
      else {
        const email = q.get('account') || 'me@outlook.example';
        const code = `code-${token()}`;
        codes.set(code, { sub: `ms-${createHash('sha256').update(email).digest('hex').slice(0, 16)}`, email, scopes: MICROSOFT_SCOPES, redirectUri, challenge: q.get('code_challenge') ?? '' });
        back.searchParams.set('code', code);
      }
      res.writeHead(302, { location: back.toString() }).end();
      return true;
    }
    case 'POST /token': {
      const f = new URLSearchParams((await read(req)).toString());
      if (f.get('grant_type') === 'authorization_code') {
        const code = codes.get(f.get('code') ?? '');
        codes.delete(f.get('code') ?? '');
        const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
        if (!code || code.redirectUri !== f.get('redirect_uri') || code.challenge !== challenge) json(res, 400, { error: 'invalid_grant' });
        else issue(res, { sub: code.sub, email: code.email, scopes: code.scopes });
      } else {
        const account = refreshTokens.get(f.get('refresh_token') ?? '');
        if (account) issue(res, account);
        else json(res, 400, { error: 'invalid_grant' });
      }
      return true;
    }
    default:
      return false;
  }
}

const wire = (m: DevMail) => ({
  ...m,
  folder: undefined,
  attachments: undefined,
  parentFolderId: m.folder,
  hasAttachments: !!m.attachments?.length,
  bodyPreview: m.body.slice(0, 200),
  body: { contentType: 'text', content: m.body },
  ccRecipients: [],
  replyTo: [],
  internetMessageHeaders: [],
});

/** 어댑터가 쓰는 `$filter` 의 조건만 안다. */
function matches(m: DevMail, filter: string): boolean {
  return filter.split(' and ').every((part) => {
    const [, field, op, raw] = /^(\w+) (eq|ge|le) (.+)$/.exec(part)!;
    const value = raw!.replace(/^'|'$/g, '').replace(/''/g, "'");
    if (field === 'receivedDateTime') return op === 'ge' ? Date.parse(m.receivedDateTime) >= Date.parse(value) : Date.parse(m.receivedDateTime) <= Date.parse(value);
    if (field === 'hasAttachments') return !!m.attachments?.length;
    return String(m[field as 'conversationId' | 'internetMessageId']) === value;
  });
}

function searched(m: DevMail, search: string): boolean {
  return search.replace(/^"|"$/g, '').split(/\s+/).every((word) => {
    const lower = word.toLowerCase();
    if (lower.startsWith('from:')) return `${m.from.emailAddress.name} ${m.from.emailAddress.address}`.toLowerCase().includes(lower.slice(5));
    if (lower.startsWith('subject:')) return m.subject.toLowerCase().includes(lower.slice(8));
    if (lower.startsWith('received') || lower === 'hasattachments:true') return true;
    return `${m.subject} ${m.body}`.toLowerCase().includes(lower);
  });
}

const eventWire = (e: DevEvent) => ({ ...e, etag: undefined, '@odata.etag': `W/"${e.etag}"`, type: e.recurrence ? 'seriesMaster' : 'singleInstance', seriesMasterId: null });

/** 받은 시각을 UTC 로. 시험은 `UTC` 와 `Asia/Seoul` 만 보낸다. */
const utc = (t: { dateTime: string; timeZone?: string }) => ({
  dateTime: new Date(Date.parse(`${t.dateTime.slice(0, 19)}Z`) - (t.timeZone === 'Asia/Seoul' ? 9 * 3_600_000 : 0)).toISOString().slice(0, 19),
  timeZone: 'UTC',
});

async function graph(req: IncomingMessage, res: ServerResponse, url: URL, base: string): Promise<void> {
  const account = accessTokens.get(/^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '');
  if (!account) return json(res, 401, { error: { code: 'InvalidAuthenticationToken' } });
  const box = devOutlook(account.email);
  const q = url.searchParams;
  const path = url.pathname.slice('/v1.0/me'.length).split('/').filter(Boolean).map(decodeURIComponent);
  const raw = req.method === 'GET' ? Buffer.alloc(0) : await read(req);
  const body = () => JSON.parse(raw.toString() || '{}') as Record<string, never>;
  const method = req.method!;
  const page = (list: object[]) => {
    const top = Number(q.get('$top') ?? 100);
    const skip = Number(q.get('$skip') ?? 0);
    const next = new URL(url.pathname + url.search, base);
    next.searchParams.set('$skip', String(skip + top));
    json(res, 200, { value: list.slice(skip, skip + top), ...(list.length > skip + top ? { '@odata.nextLink': next.toString() } : {}) });
  };
  const mails = (folder: string | null) => {
    const order = q.get('$orderby');
    const filter = q.get('$filter');
    const search = q.get('$search');
    const found = box.mails
      .filter((m) => (folder === null || m.folder === folder) && (!filter || matches(m, filter)) && (!search || searched(m, search)))
      .sort((a, b) => (order?.endsWith('asc') ? 1 : -1) * (Date.parse(a.receivedDateTime) - Date.parse(b.receivedDateTime)));
    page(found.map(wire));
  };

  if (path[0] === 'mailFolders') return path[2] === 'messages' ? mails(path[1]!) : json(res, 200, { id: path[1] });
  if (path[0] === 'sendMail') {
    const mime = Buffer.from(raw.toString(), 'base64').toString();
    box.sent.push(mime);
    return json(res, 202);
  }
  if (path[0] === 'outlook') {
    if (method === 'GET') return json(res, 200, { value: box.categories });
    if (method === 'POST') box.categories.push({ id: randomUUID(), displayName: String(body().displayName) });
    else box.categories = box.categories.filter((c) => c.id !== path[2]);
    return json(res, method === 'POST' ? 201 : 204);
  }
  if (path[0] === 'messages') {
    if (path.length === 1) {
      if (method === 'GET') return mails(null);
      const b = body() as unknown as { subject: string; body: { content: string }; toRecipients: DevMail['toRecipients'] };
      const made = devMail({ folder: 'drafts', isDraft: true, subject: b.subject, body: b.body.content, toRecipients: b.toRecipients });
      box.mails.push(made);
      return json(res, 201, wire(made));
    }
    const m = box.mails.find((x) => x.id === path[1]);
    if (!m) return json(res, 404, {});
    if (path[2] === 'move') {
      m.folder = String(body().destinationId);
      return json(res, 201, wire(m));
    }
    if (path[2] === 'send') {
      Object.assign(m, { folder: 'sentitems', isDraft: false });
      return json(res, 202);
    }
    if (path[2] === 'createReply') {
      const made = devMail({ folder: 'drafts', isDraft: true, subject: `RE: ${m.subject}`, conversationId: m.conversationId });
      box.mails.push(made);
      return json(res, 201, wire(made));
    }
    if (path[2] === 'attachments') {
      if (path[3] === 'createUploadSession') {
        const item = (body() as unknown as { AttachmentItem: { name: string; contentType: string; size: number } }).AttachmentItem;
        const file = { id: randomUUID(), name: item.name, contentType: item.contentType, data: Buffer.alloc(item.size) };
        (m.attachments ??= []).push(file);
        return json(res, 201, { uploadUrl: `${base}/upload/${m.id}/${file.id}` });
      }
      if (path[3]) return void res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(m.attachments?.find((a) => a.id === path[3])?.data);
      return json(res, 200, { value: (m.attachments ?? []).map((a) => ({ id: a.id, name: a.name, contentType: a.contentType, size: a.data.byteLength, isInline: false })) });
    }
    if (method === 'PATCH') {
      const b = body() as unknown as Partial<DevMail> & { body?: { content: string } };
      Object.assign(m, b, b.body ? { body: b.body.content } : {});
    }
    // 메일을 완전히 지우는 길은 두지 않는다.
    if (method === 'DELETE') return json(res, 405, {});
    return json(res, 200, wire(m));
  }

  const within = () => {
    const from = Date.parse(q.get('startDateTime')!);
    const to = Date.parse(q.get('endDateTime')!);
    return box.events.filter((e) => Date.parse(`${e.end.dateTime}Z`) > from && Date.parse(`${e.start.dateTime}Z`) < to).sort((a, b) => a.start.dateTime.localeCompare(b.start.dateTime));
  };
  if (path[0] === 'calendars') return path.length === 1 ? json(res, 200, { value: [{ id: 'default', isDefaultCalendar: true }] }) : page([]);
  if (path[0] === 'calendarView') {
    if (path[1] !== 'delta') return page(within().map(eventWire));
    const since = Number(q.get('$deltatoken') ?? 0);
    const changed = since ? box.events.filter((e) => Date.parse(e.lastModifiedDateTime) >= since) : within();
    const removed = since ? box.removed.map((removedId) => ({ id: removedId, '@removed': { reason: 'deleted' } })) : [];
    const link = new URL(url.pathname, base);
    link.search = new URLSearchParams({ startDateTime: q.get('startDateTime') ?? '', $deltatoken: String(Date.now()) }).toString();
    return json(res, 200, { value: [...changed.map(eventWire), ...removed], '@odata.deltaLink': link.toString() });
  }
  if (path[0] === 'events') {
    const touch = (e: DevEvent, patch: Record<string, unknown>) => {
      const { start, end, ...rest } = patch as { start?: DevEvent['start']; end?: DevEvent['end'] };
      Object.assign(e, rest, start ? { start: utc(start) } : {}, end ? { end: utc(end) } : {}, { etag: e.etag + 1, lastModifiedDateTime: new Date().toISOString() });
      return e;
    };
    if (path.length === 1) {
      const b = body() as unknown as DevEvent;
      const same = box.events.find((e) => b.transactionId && e.transactionId === b.transactionId);
      if (same) return json(res, 201, eventWire(same));
      const now = new Date().toISOString();
      const made: DevEvent = { ...b, id: `evt-${randomUUID()}`, start: utc(b.start), end: utc(b.end), isOrganizer: true, createdDateTime: now, lastModifiedDateTime: now, etag: 1 };
      box.events.push(made);
      return json(res, 201, eventWire(made));
    }
    const e = box.events.find((x) => x.id === path[1]);
    if (!e) return json(res, 404, {});
    if (path[2]) {
      touch(e, { responseStatus: { response: path[2] === 'accept' ? 'accepted' : path[2] === 'decline' ? 'declined' : 'tentativelyAccepted' } });
      return json(res, 202);
    }
    if (method === 'GET') return json(res, 200, eventWire(e));
    if (req.headers['if-match'] && req.headers['if-match'] !== `W/"${e.etag}"`) return json(res, 412, {});
    if (method === 'DELETE') {
      box.events = box.events.filter((x) => x !== e);
      box.removed.push(e.id);
      return json(res, 204);
    }
    return json(res, 200, eventWire(touch(e, body())));
  }
  return json(res, 404, {});
}

export async function startDevMicrosoft(o: { host: string; port: number; publicUrl?: string }): Promise<{ server: Server; url: string }> {
  let base = '';
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', base);
      if (await oauth(req, res, url)) return;
      const up = /^\/upload\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (up && req.method === 'PUT') {
        const file = [...boxes.values()].flatMap((b) => b.mails).find((m) => m.id === up[1])?.attachments?.find((a) => a.id === up[2]);
        const from = Number(/bytes (\d+)-/.exec(req.headers['content-range'] ?? '')?.[1] ?? 0);
        if (file) (await read(req)).copy(file.data, from);
        return json(res, file ? 200 : 404, {});
      }
      if (url.pathname.startsWith('/v1.0/me/')) return graph(req, res, url, base);
      json(res, 404, {});
    })().catch(() => json(res, 500, {}));
  });
  await new Promise<void>((resolve) => server.listen(o.port, o.host, resolve));
  const address = server.address() as { port: number };
  base = o.publicUrl ?? `http://${o.host}:${address.port}`;
  return { server, url: base };
}
