/**
 * 개발·스테이징용 가짜 MCP 서버와 그 OAuth 서버(명세 18 §9). 동의 화면 없이 바로 돌려보낸다.
 * `/login/mcp` 는 인가 코드만 받고, 아이디·비밀번호와 인증번호 화면을 지나야 돌려보낸다(명세 23 §6). 운영에 올리지 않는다.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const DEV_MCP_TOKEN = 'dev-mcp-token';
/** 키만 받는 서버의 길. 알리는 인증 서버에 OAuth 정보가 없어 키 칸이 열린다(명세 23 §5). */
const KEY_PATH = '/key/mcp';

/** `/login/mcp` 의 로그인 화면이 받는 값. 시험 값이고 비밀이 아니다. `deviceUsername` 은 인증번호 대신 다른 기기 승인을 거친다. */
export const DEV_MCP_LOGIN = { username: 'pickle@example.com', password: 'dev-mcp-password', otp: '246810', deviceUsername: 'phone@example.com', deviceNumber: '42' };
/** 동의 화면의 권한. */
const LOGIN_SCOPES = ['notes.read', 'notes.write'];

const html = (title: string, body: string) =>
  `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
const attribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const passwordForm = (ticket: string, wrong: boolean) =>
  html('Dev MCP 로그인', `${wrong ? '<p role="alert">아이디 또는 비밀번호가 맞지 않아요</p>' : ''}<form method="post" action="/login/password"><input type="hidden" name="ticket" value="${ticket}"><label>아이디 <input name="username" type="email" autocomplete="username" required></label><label>비밀번호 <input name="password" type="password" autocomplete="current-password" required></label><button type="submit">로그인</button></form>`);
const otpForm = (ticket: string, wrong: boolean) =>
  html('인증번호', `${wrong ? '<p role="alert">인증번호가 맞지 않아요</p>' : ''}<form method="post" action="/login/otp"><input type="hidden" name="ticket" value="${ticket}"><label>인증번호 6자리 <input name="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required></label><button type="submit">확인</button></form>`);

const deviceForm = (ticket: string) =>
  html('휴대폰에서 확인', `<p>휴대폰에 온 알림에서 ${DEV_MCP_LOGIN.deviceNumber} 을(를) 고른 뒤 계속을 눌러 주세요.</p><form method="post" action="/login/device"><input type="hidden" name="ticket" value="${ticket}"><button type="submit">계속</button></form>`);
const consentForm = (ticket: string, account: string) =>
  html('Dev MCP 권한', `<p>${attribute(account)} 계정으로 로그인했어요.</p><p>Pickle 이 다음 권한을 요청합니다.</p><ul><li>노트 읽기 (${LOGIN_SCOPES[0]})</li><li>노트 쓰기 (${LOGIN_SCOPES[1]})</li></ul><form method="post" action="/login/consent"><input type="hidden" name="ticket" value="${ticket}"><button type="submit" name="decision" value="deny">거절</button> <button type="submit" name="decision" value="allow">허용</button></form>`);

export interface DevMcpOptions {
  port: number;
  host?: string;
  /** api·worker 가 부르는 주소(issuer). 없으면 뜬 자리. */
  url?: string;
  /** 브라우저(폰)가 여는 주소. 없으면 [url]. */
  publicUrl?: string;
  /** 작업 컴퓨터의 브라우저가 여는 `/login/mcp` 의 로그인 화면 주소(https). 없으면 [url]. */
  loginUrl?: string;
  expiresIn?: number;
  /** 인증 방식. 없으면 device grant 와 인가 코드를 모두 알린다. `oauth` 는 인가 코드만, `token` 은 알리는 것 없이 토큰만, `none` 은 토큰 없이 받는다. */
  mode?: 'oauth' | 'token' | 'none';
}

export interface DevMcpState {
  /** 살아 있는 access token 과 refresh token. */
  access: string[];
  refresh: string[];
  revoked: number;
  refreshed: number;
  calls: Array<{ tool: string; args: unknown }>;
  /** 받은 HTTP 요청의 수. */
  requests: number;
}

type Annotations = { readOnlyHint?: boolean; destructiveHint?: boolean };

export interface DevMcp {
  url: string;
  state(): DevMcpState;
  /** 살아 있는 토큰을 모두 버린다(갱신이 거절된다). */
  forget(): void;
  /** 도구의 설명을 바꾼다(정의가 달라진 서버의 시험). */
  describe(name: string, description: string): void;
  /** 도구의 읽기·쓰기 표시를 바꾼다. */
  annotate(name: string, annotations: Annotations): void;
  /** 기다리는 device grant 를 승인하거나 거절한다. */
  decide(userCode: string, allow: boolean): void;
  /** 다음 token 물음에 `slow_down` 을 한 번 낸다. */
  slowDown(): void;
  close(): Promise<void>;
}

/** 스테이징 확인이 카드의 글을 만들 때도 쓴다. */
export const DEV_MCP_TOOLS = [
  { name: 'search_notes', title: '회의록 찾기', description: '회의록을 찾는다', inputSchema: { type: 'object', properties: { query: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'add_note', title: '노트 새로 적기', description: '노트를 새로 적는다', inputSchema: { type: 'object', properties: { title: { type: 'string' }, text: { type: 'string' } }, required: ['title', 'text'] }, annotations: { readOnlyHint: false, destructiveHint: false } },
];

const token = () => randomBytes(24).toString('base64url');

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * 가짜 MCP 레지스트리(공식 `GET /v0.1/servers?search=` 의 꼴). 이름 하나(dev-mcp)는 이 서버를 가리키고,
 * 같은 제목의 다른 항목은 원격 주소의 도메인이 이름공간과 달라 받지 않아야 한다.
 */
function registry(url: string, search: string) {
  const entry = (name: string, remote: string) => ({
    server: { name, title: 'Dev MCP', description: '시험용', version: '1.0.0', remotes: [{ type: 'streamable-http', url: remote }] },
    _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
  });
  const namespace = new URL(url).hostname.split('.').reverse().join('.');
  return [entry(`${namespace}/mcp`, `${url}/mcp`), entry('com.example/dev-mcp', 'https://dev-mcp.example.net/mcp')]
    .filter((e) => plain(`${e.server.name} ${e.server.title}`).includes(plain(search)));
}

async function read(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 65536) throw new Error('too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const json = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));

export async function startDevMcp(options: DevMcpOptions): Promise<DevMcp> {
  const clients = new Map<string, string[]>();
  const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string }>();
  const logins = new Map<string, { clientId: string; redirectUri: string; challenge: string; state: string; account?: string; step?: 'otp' | 'device' | 'consent' }>();
  const access = new Set<string>();
  const refresh = new Set<string>();
  const notes = [{ title: '회의록', text: '10시 회의: 출시 날짜를 정했다.' }];
  const calls: DevMcpState['calls'] = [];
  const devices = new Map<string, { userCode: string; clientId: string; allow?: boolean }>();
  let requests = 0;
  let slow = false;
  const decide = (userCode: string, allow: boolean) => {
    for (const d of devices.values()) if (d.userCode === userCode) d.allow = allow;
  };
  let revoked = 0;
  let refreshed = 0;
  let url = '';
  const tools = DEV_MCP_TOOLS.map((t) => ({ ...t, annotations: t.annotations as Annotations }));

  const issue = () => {
    const made = { access_token: token(), refresh_token: token(), token_type: 'Bearer', expires_in: options.expiresIn ?? 3600 };
    access.add(made.access_token);
    refresh.add(made.refresh_token);
    return made;
  };

  const answer = (method: string, params: Record<string, unknown>): { result: unknown } | { error: { code: number; message: string } } => {
    if (method === 'initialize') return { result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'dev-mcp', version: '1' } } };
    if (method === 'ping') return { result: {} };
    if (method === 'tools/list') return { result: { tools } };
    if (method === 'tools/call') {
      const args = (params.arguments ?? {}) as { query?: string; title?: string; text?: string };
      calls.push({ tool: String(params.name), args });
      if (params.name === 'search_notes') return { result: { content: [{ type: 'text', text: notes.filter((n) => `${n.title} ${n.text}`.includes(args.query ?? '')).map((n) => `${n.title}: ${n.text}`).join('\n') || '없음' }] } };
      if (params.name === 'add_note') {
        notes.push({ title: args.title ?? '', text: args.text ?? '' });
        return { result: { content: [{ type: 'text', text: `적었다: ${args.title ?? ''}` }] } };
      }
    }
    return { error: { code: -32601, message: 'method not found' } };
  };

  /** 인가 요청의 값. 틀리면 null. */
  const requested = (q: URLSearchParams) => {
    const clientId = q.get('client_id') ?? '';
    const redirectUri = q.get('redirect_uri') ?? '';
    const challenge = q.get('code_challenge') ?? '';
    // 다시 떠도 저장해 둔 등록 값이 통하게, 모르는 client 는 돌아갈 곳의 모양만 본다.
    const known = clients.get(clientId);
    if (!clientId || !challenge || !URL.canParse(redirectUri) || (known && !known.includes(redirectUri))) return null;
    return { clientId, redirectUri, challenge, state: q.get('state') ?? '' };
  };

  /** code 를 만들어 돌아갈 주소를 낸다. */
  const granted = (g: { clientId: string; redirectUri: string; challenge: string; state: string }, issuer: string) => {
    const code = token();
    codes.set(code, { clientId: g.clientId, redirectUri: g.redirectUri, challenge: g.challenge });
    const back = new URL(g.redirectUri);
    back.searchParams.set('code', code);
    back.searchParams.set('state', g.state);
    back.searchParams.set('iss', issuer);
    return back.toString();
  };

  const show = (res: ServerResponse, body: string) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(body);

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const at = new URL(req.url ?? '/', 'http://dev-mcp');
    const route = `${req.method} ${at.pathname}`;
    if (at.pathname !== '/__state') requests += 1;
    if ((options.mode === 'token' || options.mode === 'none') && at.pathname.startsWith('/.well-known/')) return json(res, 404, { error: 'not_found' });
    if (route === `GET /.well-known/oauth-protected-resource${KEY_PATH}`) return json(res, 200, { resource: `${url}${KEY_PATH}`, authorization_servers: [`${url}/key`] });
    if (route === 'GET /v0.1/servers') return json(res, 200, { servers: registry(url, at.searchParams.get('search') ?? '') });
    if (route === 'GET /.well-known/oauth-protected-resource/mcp') return json(res, 200, { resource: `${url}/mcp`, authorization_servers: [url] });
    if (route === 'GET /.well-known/oauth-authorization-server') {
      return json(res, 200, {
        issuer: url,
        authorization_endpoint: `${options.publicUrl || url}/authorize`,
        token_endpoint: `${url}/token`,
        registration_endpoint: `${url}/register`,
        revocation_endpoint: `${url}/revoke`,
        ...(options.mode === 'oauth' ? {} : { device_authorization_endpoint: `${url}/device_authorization` }),
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (route === 'GET /.well-known/oauth-protected-resource/login/mcp') return json(res, 200, { resource: `${url}/login/mcp`, authorization_servers: [`${url}/login`], scopes_supported: LOGIN_SCOPES });
    if (route === 'GET /.well-known/oauth-authorization-server/login') {
      return json(res, 200, {
        issuer: `${url}/login`,
        authorization_endpoint: `${options.loginUrl || url}/login/authorize`,
        token_endpoint: `${url}/token`,
        registration_endpoint: `${url}/register`,
        revocation_endpoint: `${url}/revoke`,
        scopes_supported: LOGIN_SCOPES,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (route === 'POST /register') {
      const body = JSON.parse(await read(req)) as { redirect_uris?: string[] };
      const clientId = `dev-${token()}`;
      clients.set(clientId, body.redirect_uris ?? []);
      return json(res, 201, { ...body, client_id: clientId });
    }
    if (route === 'GET /authorize') {
      const grant = requested(at.searchParams);
      if (!grant) return json(res, 400, { error: 'invalid_request' });
      return res.writeHead(302, { location: granted(grant, url) }).end();
    }
    if (route === 'GET /login/authorize') {
      const grant = requested(at.searchParams);
      if (!grant) return json(res, 400, { error: 'invalid_request' });
      const ticket = token();
      logins.set(ticket, { ...grant });
      return show(res, passwordForm(ticket, false));
    }
    if (['POST /login/password', 'POST /login/otp', 'POST /login/device', 'POST /login/consent'].includes(route)) {
      const form = new URLSearchParams(await read(req));
      const ticket = form.get('ticket') ?? '';
      const login = logins.get(ticket);
      if (!login) return json(res, 400, { error: 'invalid_request' });
      // 화면의 차례를 건너뛴 요청은 받지 않는다: 아이디·비밀번호 → 인증번호(또는 다른 기기 승인) → 동의.
      if (route === 'POST /login/password') {
        const account = form.get('username') ?? '';
        const device = account === DEV_MCP_LOGIN.deviceUsername;
        if ((account !== DEV_MCP_LOGIN.username && !device) || form.get('password') !== DEV_MCP_LOGIN.password) return show(res, passwordForm(ticket, true));
        Object.assign(login, { account, step: device ? 'device' : 'otp' });
        return show(res, device ? deviceForm(ticket) : otpForm(ticket, false));
      }
      if (route === 'POST /login/otp') {
        if (login.step !== 'otp' || form.get('otp') !== DEV_MCP_LOGIN.otp) return show(res, otpForm(ticket, true));
        login.step = 'consent';
        return show(res, consentForm(ticket, login.account!));
      }
      if (route === 'POST /login/device') {
        if (login.step !== 'device') return json(res, 400, { error: 'invalid_request' });
        login.step = 'consent';
        return show(res, consentForm(ticket, login.account!));
      }
      if (login.step !== 'consent') return json(res, 400, { error: 'invalid_request' });
      logins.delete(ticket);
      const back = new URL(login.redirectUri);
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('state', login.state);
      const target = form.get('decision') === 'allow' ? granted(login, `${url}/login`) : back.toString();
      // 폼을 보낸 답의 이동은 브라우저가 따로 막거나 경고할 수 있어, 화면을 한 번 보이고 옮긴다.
      return show(res, html('로그인됨', `<meta http-equiv="refresh" content="0;url=${attribute(target)}">`));
    }
    if (route === 'POST /device_authorization') {
      const form = new URLSearchParams(await read(req));
      const deviceCode = token();
      const userCode = randomBytes(4).toString('hex').toUpperCase();
      devices.set(deviceCode, { userCode, clientId: form.get('client_id') ?? '' });
      const page = `${options.publicUrl || url}/device`;
      return json(res, 200, { device_code: deviceCode, user_code: userCode, verification_uri: page, verification_uri_complete: `${page}?user_code=${userCode}`, expires_in: 600, interval: 5 });
    }
    if (route === 'GET /device') {
      decide(at.searchParams.get('user_code') ?? '', true);
      return res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end('승인했다');
    }
    if (route === 'POST /token') {
      const form = new URLSearchParams(await read(req));
      if (form.get('grant_type') === 'urn:ietf:params:oauth:grant-type:device_code') {
        const code = form.get('device_code') ?? '';
        const device = devices.get(code);
        if (!device || device.clientId !== form.get('client_id')) return json(res, 400, { error: 'invalid_grant' });
        if (slow) {
          slow = false;
          return json(res, 400, { error: 'slow_down' });
        }
        if (device.allow === undefined) return json(res, 400, { error: 'authorization_pending' });
        devices.delete(code);
        return device.allow ? json(res, 200, issue()) : json(res, 400, { error: 'access_denied' });
      }
      if (form.get('grant_type') === 'refresh_token') {
        if (!refresh.delete(form.get('refresh_token') ?? '')) return json(res, 400, { error: 'invalid_grant' });
        refreshed += 1;
        return json(res, 200, issue());
      }
      const grant = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
      if (!grant || grant.challenge !== challenge || grant.redirectUri !== form.get('redirect_uri') || grant.clientId !== form.get('client_id')) return json(res, 400, { error: 'invalid_grant' });
      return json(res, 200, issue());
    }
    if (route === 'POST /revoke') {
      const value = new URLSearchParams(await read(req)).get('token') ?? '';
      if (refresh.delete(value) || access.delete(value)) revoked += 1;
      return json(res, 200, {});
    }
    if (route === 'GET /__state') return json(res, 200, { access: access.size, refresh: refresh.size, revoked, refreshed, calls, requests });
    if (at.pathname === '/mcp' || at.pathname === '/login/mcp' || at.pathname === KEY_PATH) {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      const open = at.pathname !== KEY_PATH && (options.mode === 'none' || access.has(bearer));
      if (!open && bearer !== DEV_MCP_TOKEN) return json(res, 401, { error: 'invalid_token' });
      if (req.method !== 'POST') return res.writeHead(405).end();
      const message = JSON.parse(await read(req)) as { id?: string | number; method: string; params?: Record<string, unknown> };
      if (message.id === undefined) return res.writeHead(202).end();
      return json(res, 200, { jsonrpc: '2.0', id: message.id, ...answer(message.method, message.params ?? {}) });
    }
    return json(res, 404, { error: 'not_found' });
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port, options.host ?? '127.0.0.1', resolve));
  url = options.url || `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    state: () => ({ access: [...access], refresh: [...refresh], revoked, refreshed, calls: [...calls], requests }),
    decide,
    slowDown: () => void (slow = true),
    forget: () => {
      access.clear();
      refresh.clear();
    },
    describe: (name, description) => void (tools.find((t) => t.name === name)!.description = description),
    annotate: (name, annotations) => void (tools.find((t) => t.name === name)!.annotations = annotations),
    close: () => new Promise((resolve) => (server.close(() => resolve()), server.closeAllConnections())),
  };
}
