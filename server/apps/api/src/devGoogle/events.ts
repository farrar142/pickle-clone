// 가짜 일정 넣기(명세 06 §15). 넣은 것은 프로세스 메모리에만 있고 `GET /__dev/events` 로 본다.
import type { ServerResponse } from 'node:http';
import type { DevGoogleHandler } from './index.js';
import { devGoogleAccount } from './oauth.js';

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned';
const added = new Map<string, Record<string, unknown>>();

const json = (res: ServerResponse, status: number, body: object) => void res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));

export const handleEvents: DevGoogleHandler = async (req, res, url) => {
  if (req.method === 'GET' && url.pathname === '/__dev/events') return json(res, 200, { events: [...added.values()] }), true;
  if (req.method !== 'POST' || url.pathname !== '/calendar/v3/calendars/primary/events') return false;
  const account = devGoogleAccount(req);
  if (!account) return json(res, 401, { error: 'unauthorized' }), true;
  if (!account.scopes.includes(CALENDAR_SCOPE)) return json(res, 403, { error: 'insufficient_scope' }), true;
  let body = '';
  for await (const chunk of req) body += String(chunk);
  const event = JSON.parse(body) as { id?: string };
  // 구글의 이벤트 id 는 base32hex 다.
  if (!event.id || !/^[a-v0-9]{5,1024}$/.test(event.id)) return json(res, 400, { error: 'invalid_id' }), true;
  const key = `${account.sub}:${event.id}`;
  if (added.has(key)) return json(res, 409, { error: 'duplicate' }), true;
  added.set(key, { ...event, account: account.email });
  return json(res, 200, event), true;
};
