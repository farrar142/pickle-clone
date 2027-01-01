// 가짜 동의 화면·토큰·회수(명세 06 §15). 상태는 프로세스 메모리에만 있다.
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GOOGLE_SHARED_CALENDAR_SCOPES } from '@pickle/protocol';
import type { DevGoogleHandler } from './index.js';

const MAIL = 'https://www.googleapis.com/auth/gmail.modify';
/** 읽기만 하던 때의 동의. 시험이 `grant=mail_read` 로 만든다. */
const MAIL_READ = 'https://www.googleapis.com/auth/gmail.readonly';
const CALENDAR = 'https://www.googleapis.com/auth/calendar.events.owned';
const DRIVE = 'https://www.googleapis.com/auth/drive';
export const DEV_ACCOUNT = 'me@example.com';

export interface DevGoogleAccount {
  sub: string;
  email: string;
  scopes: string[];
}

interface Code extends DevGoogleAccount {
  redirectUri: string;
  challenge: string;
}

const codes = new Map<string, Code>();
const refreshTokens = new Map<string, DevGoogleAccount>();
const accessTokens = new Map<string, DevGoogleAccount>();
const hits = { revoke: 0, revokedBy: {} as Record<string, number> };

/** Gmail·Calendar 길(`read`·`events`)이 쓴다: `Authorization: Bearer` 의 계정. 없거나 만료면 null. */
export function devGoogleAccount(req: IncomingMessage): DevGoogleAccount | null {
  const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
  return (m && accessTokens.get(m[1]!)) || null;
}

const token = () => randomBytes(24).toString('base64url');
const json = (res: ServerResponse, status: number, body: object) => void res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = '';
  for await (const chunk of req) body += String(chunk);
  return new URLSearchParams(body);
}

function consentPage(q: URLSearchParams): string {
  const hidden = ['client_id', 'redirect_uri', 'state', 'code_challenge'].map((k) => `<input type="hidden" name="${k}" value="${escape(q.get(k) ?? '')}">`).join('');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>가짜 Google(시험용)</title></head>
<body><h1>가짜 Google</h1><p>시험용 · Test only · テスト用</p><form method="get" action="/o/oauth2/approve">${hidden}
<p><label>계정 <input name="account" type="email" value="${DEV_ACCOUNT}"></label></p>
<p><label><input type="checkbox" name="grant" value="mail" checked> 메일 읽기·보내기·정리</label></p>
<p><label><input type="checkbox" name="grant" value="calendar" checked> 캘린더 일정</label></p>
${q.get('scope')?.split(' ').includes(DRIVE) ? '<p><label><input type="checkbox" name="grant" value="drive" checked> 드라이브 파일</label></p>\n' : ''}<p><button name="decision" value="allow">허용</button> <button name="decision" value="deny">거절</button></p></form></body></html>`;
}

function issue(res: ServerResponse, account: DevGoogleAccount, refresh: string | null): void {
  const access = `access-${token()}`;
  accessTokens.set(access, account);
  const claims = Buffer.from(JSON.stringify({ sub: account.sub, email: account.email })).toString('base64url');
  json(res, 200, { access_token: access, expires_in: 3600, token_type: 'Bearer', scope: account.scopes.join(' '), id_token: `dev.${claims}.dev`, ...(refresh ? { refresh_token: refresh } : {}) });
}

function forget(sub: string): void {
  for (const map of [refreshTokens, accessTokens]) for (const [k, v] of map) if (v.sub === sub) map.delete(k);
}

export const handleOauth: DevGoogleHandler = async (req, res, url) => {
  const q = url.searchParams;
  switch (`${req.method} ${url.pathname}`) {
    case 'GET /o/oauth2/v2/auth':
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(consentPage(q));
      return true;
    case 'GET /o/oauth2/approve': {
      const redirectUri = q.get('redirect_uri') ?? '';
      const back = new URL(redirectUri);
      back.searchParams.set('state', q.get('state') ?? '');
      if (q.get('decision') === 'deny') back.searchParams.set('error', 'access_denied');
      else {
        const email = q.get('account') || DEV_ACCOUNT;
        const grants = q.getAll('grant');
        const code = `code-${token()}`;
        codes.set(code, {
          sub: `dev-${createHash('sha256').update(email).digest('hex').slice(0, 16)}`,
          email,
          scopes: ['openid', 'email', ...(grants.includes('mail') ? [MAIL] : grants.includes('mail_read') ? [MAIL_READ] : []), ...(grants.includes('calendar') ? [CALENDAR, ...GOOGLE_SHARED_CALENDAR_SCOPES] : []), ...(grants.includes('drive') ? [DRIVE] : [])],
          redirectUri,
          challenge: q.get('code_challenge') ?? '',
        });
        back.searchParams.set('code', code);
      }
      res.writeHead(302, { location: back.toString() }).end();
      return true;
    }
    case 'POST /token': {
      const f = await form(req);
      if (f.get('grant_type') === 'authorization_code') {
        const code = codes.get(f.get('code') ?? '');
        codes.delete(f.get('code') ?? '');
        const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
        if (!code || code.redirectUri !== f.get('redirect_uri') || code.challenge !== challenge) json(res, 400, { error: 'invalid_grant' });
        else {
          const account = { sub: code.sub, email: code.email, scopes: code.scopes };
          const refresh = `refresh-${token()}`;
          refreshTokens.set(refresh, account);
          issue(res, account, refresh);
        }
      } else {
        const account = refreshTokens.get(f.get('refresh_token') ?? '');
        if (account) issue(res, account, null);
        else json(res, 400, { error: 'invalid_grant' });
      }
      return true;
    }
    case 'POST /revoke': {
      const value = (await form(req)).get('token') ?? '';
      const account = refreshTokens.get(value) ?? accessTokens.get(value);
      if (!account) json(res, 400, { error: 'invalid_token' });
      else {
        hits.revoke += 1;
        hits.revokedBy[account.email] = (hits.revokedBy[account.email] ?? 0) + 1;
        forget(account.sub);
        json(res, 200, {});
      }
      return true;
    }
    case 'GET /__hits':
      json(res, 200, hits);
      return true;
    // 시험·스테이징: access token 만료, refresh token 끊기(`invalid_grant`).
    case 'POST /__dev/expire':
      accessTokens.clear();
      json(res, 200, {});
      return true;
    // `?account=` 를 주면 그 계정만 끊는다.
    case 'POST /__dev/invalid_grant': {
      const only = q.get('account');
      for (const map of [refreshTokens, accessTokens]) for (const [k, v] of map) if (!only || v.email === only) map.delete(k);
      json(res, 200, {});
      return true;
    }
    default:
      return false;
  }
};
