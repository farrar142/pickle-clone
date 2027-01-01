// vault-node 앞의 두 문. 부르는 쪽(api·worker)에는 허용한 경로만, 노드에는 기록 저장소만 열어 준다.
// 본문과 토큰은 어디에도 남기지 않는다.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { GateConfig } from './config.js';

export type Caller = 'api' | 'worker';

// 명세 03 §14 표. 여기 없는 것(transfer/*, close, boot, fill/complete, log-store/credentials …)은 누구에게도 넘기지 않는다.
export const ALLOWED: Record<Caller, ReadonlySet<string>> = {
  api: new Set([
    'GET /v4/health',
    'GET /v4/attestation',
    'POST /v4/challenge',
    'POST /v4/commands',
    'POST /v4/delegations/query',
    'POST /v4/log/list',
    // api 는 MCP 토큰을 봉하기만 한다(명세 18 §9). 푸는 `vault/release` 는 worker 만 부른다.
    'POST /v4/store',
    // 연결한 앱의 로그인 주소는 노드가 만든다(명세 03 §11). 노드는 정의를 메모리에만 두어 먼저 줄 수 있어야 한다.
    'POST /v4/definitions',
    'POST /v4/oauth/begin',
    // 더한 앱의 교환은 api 가 바로 답해야 한다. 돌아오는 것은 봉한 기록뿐이고 쓰는 호출은 worker 만 한다.
    'POST /v4/oauth/complete',
  ]),
  // query 는 접근 카드를 띄우기 전에 접근이 켜져 있는지 보는 데 쓴다(#286).
  worker: new Set([
    'GET /v4/attestation',
    'POST /v4/delegations/query',
    'POST /v4/vault/release',
    'POST /v4/vault/discard',
    'POST /v4/store',
    // 연결한 앱의 토큰을 받고, 붙여서 보내고, 회수하는 것은 worker 만 부른다(명세 03 §11).
    'POST /v4/definitions',
    'POST /v4/oauth/complete',
    'POST /v4/refresh',
    'POST /v4/revoke',
    'POST /v4/forward',
    // 네이버 메일은 비밀번호를 든 노드가 확인하고 읽고 보낸다.
    'POST /v4/mail/verify',
    'POST /v4/mail/read',
    'POST /v4/mail/submit',
  ]),
};

const MAX_BODY_BYTES = 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 30_000;

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

function callerOf(header: string | undefined, config: GateConfig): Caller | null {
  if (!header?.startsWith('Bearer ')) return null;
  const given = digest(header.slice('Bearer '.length));
  if (timingSafeEqual(given, digest(config.apiToken))) return 'api';
  if (timingSafeEqual(given, digest(config.workerToken))) return 'worker';
  return null;
}

function reply(res: ServerResponse, status: number, code: string): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ code }));
}

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    // 넘쳐도 끝까지 읽어야 답이 부르는 쪽에 닿는다.
    if (size <= MAX_BODY_BYTES) chunks.push(chunk as Buffer);
  }
  return size <= MAX_BODY_BYTES ? Buffer.concat(chunks) : null;
}

async function forward(config: GateConfig, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method === 'GET' && req.url === '/healthz') return reply(res, 200, 'ok');
  const caller = callerOf(req.headers.authorization, config);
  // 주소는 받은 글자 그대로 견준다. 정규화하면 허용 목록을 돌아가는 꼴이 생긴다.
  if (!caller || !ALLOWED[caller].has(`${req.method} ${req.url}`)) return reply(res, 404, 'not_found');

  const body = await readBody(req);
  if (!body) return reply(res, 413, 'body_too_large');

  const headers: Record<string, string | number> = {};
  if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
  if (req.method === 'POST') headers['content-length'] = body.length;
  const upstream = request(
    new URL(req.url!, config.nodeUrl),
    { method: req.method, headers, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) },
    (answer) => {
      const type = answer.headers['content-type'];
      res.writeHead(answer.statusCode ?? 502, type ? { 'content-type': type } : {});
      answer.pipe(res);
      answer.on('error', () => res.destroy());
    },
  );
  upstream.on('error', () => (res.headersSent ? res.destroy() : reply(res, 502, 'node_unreachable')));
  upstream.end(body);
}

export function createCallerServer(config: GateConfig): Server {
  return createServer((req, res) => void forward(config, req, res).catch(() => res.destroy()));
}

/** 노드의 기록 저장소 요청. SigV4 가 Host 를 서명하므로 헤더를 받은 그대로 넘긴다. */
export function createLogStoreRelay(config: GateConfig): Server {
  return createServer((req, res) => {
    const headers = { ...req.headers };
    delete headers.connection;
    const upstream = request(
      {
        host: config.logStoreUrl.hostname,
        port: config.logStoreUrl.port || 80,
        method: req.method,
        path: req.url,
        headers,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      },
      (answer) => {
        const answered = { ...answer.headers };
        delete answered.connection;
        res.writeHead(answer.statusCode ?? 502, answered);
        answer.pipe(res);
        answer.on('error', () => res.destroy());
      },
    );
    upstream.on('error', () => (res.headersSent ? res.destroy() : reply(res, 502, 'log_store_unreachable')));
    req.on('error', () => upstream.destroy());
    req.pipe(upstream);
  });
}
