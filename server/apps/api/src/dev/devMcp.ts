/** 개발·스테이징용 가짜 MCP 서버와 그 OAuth 서버(명세 18 §9). 동의 화면 없이 바로 돌려보낸다. 운영에 올리지 않는다. */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const DEV_MCP_TOKEN = 'dev-mcp-token';

export interface DevMcpOptions {
  port: number;
  host?: string;
  /** api·worker 가 부르는 주소(issuer). 없으면 뜬 자리. */
  url?: string;
  /** 브라우저(폰)가 여는 주소. 없으면 [url]. */
  publicUrl?: string;
  expiresIn?: number;
}

export interface DevMcpState {
  /** 살아 있는 access token 과 refresh token. */
  access: string[];
  refresh: string[];
  revoked: number;
  refreshed: number;
  calls: Array<{ tool: string; args: unknown }>;
}

export interface DevMcp {
  url: string;
  state(): DevMcpState;
  /** 살아 있는 토큰을 모두 버린다(갱신이 거절된다). */
  forget(): void;
  /** 도구의 설명을 바꾼다(정의가 달라진 서버의 시험). */
  describe(name: string, description: string): void;
  close(): Promise<void>;
}

const TOOLS = [
  { name: 'search_notes', title: '회의록 찾기', description: '회의록을 찾는다', inputSchema: { type: 'object', properties: { query: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'add_note', title: '노트 새로 적기', description: '노트를 새로 적는다', inputSchema: { type: 'object', properties: { title: { type: 'string' }, text: { type: 'string' } }, required: ['title', 'text'] }, annotations: { readOnlyHint: false, destructiveHint: false } },
];

const token = () => randomBytes(24).toString('base64url');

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
  const access = new Set<string>();
  const refresh = new Set<string>();
  const notes = [{ title: '회의록', text: '10시 회의: 출시 날짜를 정했다.' }];
  const calls: DevMcpState['calls'] = [];
  let revoked = 0;
  let refreshed = 0;
  let url = '';
  const tools = TOOLS.map((t) => ({ ...t }));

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

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const at = new URL(req.url ?? '/', 'http://dev-mcp');
    const route = `${req.method} ${at.pathname}`;
    if (route === 'GET /.well-known/oauth-protected-resource/mcp') return json(res, 200, { resource: `${url}/mcp`, authorization_servers: [url] });
    if (route === 'GET /.well-known/oauth-authorization-server') {
      return json(res, 200, {
        issuer: url,
        authorization_endpoint: `${options.publicUrl || url}/authorize`,
        token_endpoint: `${url}/token`,
        registration_endpoint: `${url}/register`,
        revocation_endpoint: `${url}/revoke`,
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
      const q = at.searchParams;
      const clientId = q.get('client_id') ?? '';
      const redirectUri = q.get('redirect_uri') ?? '';
      const challenge = q.get('code_challenge') ?? '';
      // 다시 떠도 저장해 둔 등록 값이 통하게, 모르는 client 는 돌아갈 곳의 모양만 본다.
      const known = clients.get(clientId);
      if (!clientId || !challenge || !URL.canParse(redirectUri) || (known && !known.includes(redirectUri))) return json(res, 400, { error: 'invalid_request' });
      const code = token();
      codes.set(code, { clientId, redirectUri, challenge });
      const back = new URL(redirectUri);
      back.searchParams.set('code', code);
      back.searchParams.set('state', q.get('state') ?? '');
      back.searchParams.set('iss', url);
      return res.writeHead(302, { location: back.toString() }).end();
    }
    if (route === 'POST /token') {
      const form = new URLSearchParams(await read(req));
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
    if (route === 'GET /__state') return json(res, 200, { access: access.size, refresh: refresh.size, revoked, refreshed, calls });
    if (at.pathname === '/mcp') {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      if (bearer !== DEV_MCP_TOKEN && !access.has(bearer)) return json(res, 401, { error: 'invalid_token' });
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
    state: () => ({ access: [...access], refresh: [...refresh], revoked, refreshed, calls: [...calls] }),
    forget: () => {
      access.clear();
      refresh.clear();
    },
    describe: (name, description) => void (tools.find((t) => t.name === name)!.description = description),
    close: () => new Promise((resolve) => (server.close(() => resolve()), server.closeAllConnections())),
  };
}
