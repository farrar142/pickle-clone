// 가짜 일정 쓰기(명세 06 §15, 21 §7). 프로세스 메모리에만 있다. 넣은 것은 `GET /__dev/events` 로 본다.
import type { ServerResponse } from 'node:http';
import type { DevGoogleHandler } from './index.js';
import { devGoogleAccount } from './oauth.js';
import { etagOf, findEvent, saveEvent } from './read.js';

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned';
const added = new Map<string, Record<string, unknown>>();

const json = (res: ServerResponse, status: number, body: object) => void res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));

export const handleEvents: DevGoogleHandler = async (req, res, url) => {
  if (req.method === 'GET' && url.pathname === '/__dev/events') return json(res, 200, { events: [...added.values()] }), true;
  const path = /^\/calendar\/v3\/calendars\/primary\/events(?:\/([^/]+))?$/.exec(url.pathname);
  const [, id] = path ?? [];
  if (!path || !((req.method === 'POST' && !id) || (id && (req.method === 'PATCH' || req.method === 'DELETE')))) return false;
  const account = devGoogleAccount(req);
  if (!account) return json(res, 401, { error: 'unauthorized' }), true;
  if (!account.scopes.includes(CALENDAR_SCOPE)) return json(res, 403, { error: 'insufficient_scope' }), true;
  let body = '';
  for await (const chunk of req) body += String(chunk);
  const event = (body ? JSON.parse(body) : {}) as { id?: string };

  if (id) {
    const old = findEvent(account.email, id);
    if (!old) return json(res, 404, { error: 'notFound' }), true;
    const match = req.headers['if-match'];
    if (match && match !== etagOf(old)) return json(res, 412, { error: 'conditionNotMet' }), true;
    if (req.method === 'DELETE' && old.status === 'cancelled') return json(res, 410, { error: 'deleted' }), true;
    const saved = saveEvent(account.email, req.method === 'DELETE' ? { id, status: 'cancelled' } : { ...pruned(event), id });
    const key = `${account.sub}:${id}`;
    if (added.has(key)) added.set(key, { ...added.get(key), ...saved, account: account.email });
    if (req.method === 'DELETE') return res.writeHead(204).end(), true;
    return json(res, 200, { ...saved, etag: etagOf(saved) }), true;
  }
  // 구글의 이벤트 id 는 base32hex 다.
  if (!event.id || !/^[a-v0-9]{5,1024}$/.test(event.id)) return json(res, 400, { error: 'invalid_id' }), true;
  const key = `${account.sub}:${event.id}`;
  if (added.has(key)) return json(res, 409, { error: 'duplicate' }), true;
  added.set(key, { ...event, account: account.email });
  const saved = saveEvent(account.email, pruned(event) as { id: string });
  return json(res, 200, { ...event, etag: etagOf(saved) }), true;
};

/** 시각 칸에서 null 로 지운 것은 없앤다. */
const pruned = (v: object): { [k: string]: unknown } =>
  Object.fromEntries(Object.entries(v).map(([k, x]) => [k, (k === 'start' || k === 'end') && x ? Object.fromEntries(Object.entries(x as object).filter(([, y]) => y !== null)) : x]));
