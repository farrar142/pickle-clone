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
    // 로그인 화면 OAuth 를 서버 브라우저로 끝내는 연결 작업은 worker 가 인가 주소를 만든다(명세 23 §6).
    // 돌아오는 것은 주소와 state 뿐이고 PKCE verifier 는 노드가 갖는다.
    'POST /v4/oauth/begin',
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

// 메일·파일의 본문을 나르는 두 길. 첨부 20MB 는 base64 로 약 28MB 가 된다. 모으지 않고 흘려보내며,
// 노드가 메모리에 두는 크기를 막으려 함께 받는 합에도 상한을 둔다.
const CARRIES_BODY: ReadonlySet<string> = new Set(['POST /v4/forward', 'POST /v4/mail/submit']);
const MAX_CARRIED_BYTES = 32 * 1024 * 1024;
const MAX_CARRIED_TOTAL_BYTES = 64 * 1024 * 1024;
// 노드가 받는 가장 긴 시간 제한(120초)보다 길다.
const CARRY_TIMEOUT_MS = 150_000;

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

/** 노드로 보내고 답을 그대로 돌려준다. `body` 가 스트림이면 흘려보낸다. */
function pass(config: GateConfig, req: IncomingMessage, res: ServerResponse, length: number, body: Buffer | IncomingMessage, timeoutMs: number): void {
  const headers: Record<string, string | number> = {};
  if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
  if (req.method === 'POST') headers['content-length'] = length;
  const upstream = request(
    new URL(req.url!, config.nodeUrl),
    { method: req.method, headers, signal: AbortSignal.timeout(timeoutMs) },
    (answer) => {
      const type = answer.headers['content-type'];
      res.writeHead(answer.statusCode ?? 502, type ? { 'content-type': type } : {});
      answer.pipe(res);
      answer.on('error', () => res.destroy());
    },
  );
  upstream.on('error', () => (res.headersSent ? res.destroy() : reply(res, 502, 'node_unreachable')));
  if (Buffer.isBuffer(body)) return void upstream.end(body);
  body.on('error', () => upstream.destroy());
  res.on('close', () => {
    if (!body.complete) upstream.destroy();
  });
  body.pipe(upstream);
}

/** 넘기지 않을 본문도 끝까지 읽어야 답이 부르는 쪽에 닿는다. */
function refuse(req: IncomingMessage, res: ServerResponse, status: number, code: string): void {
  req.on('end', () => reply(res, status, code));
  req.resume();
}

function forwarder(config: GateConfig) {
  let carrying = 0;
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method === 'GET' && req.url === '/healthz') return reply(res, 200, 'ok');
    const caller = callerOf(req.headers.authorization, config);
    // 주소는 받은 글자 그대로 견준다. 정규화하면 허용 목록을 돌아가는 꼴이 생긴다.
    const route = `${req.method} ${req.url}`;
    if (!caller || !ALLOWED[caller].has(route)) return reply(res, 404, 'not_found');

    const length = Number(req.headers['content-length']);
    if (CARRIES_BODY.has(route) && length > MAX_BODY_BYTES) {
      if (length > MAX_CARRIED_BYTES) return refuse(req, res, 413, 'body_too_large');
      // 노드가 자리가 없을 때와 같은 코드다. 보내기 전이라 부르는 쪽은 보내지 않았다고 안다.
      if (carrying + length > MAX_CARRIED_TOTAL_BYTES) return refuse(req, res, 503, 'capacity_unavailable');
      carrying += length;
      res.on('close', () => (carrying -= length));
      return pass(config, req, res, length, req, CARRY_TIMEOUT_MS);
    }

    const body = await readBody(req);
    if (!body) return reply(res, 413, 'body_too_large');
    // 시간 제한은 노드가 요청마다 건다. 이 두 길은 그보다 먼저 끊지 않는다.
    pass(config, req, res, body.length, body, CARRIES_BODY.has(route) ? CARRY_TIMEOUT_MS : UPSTREAM_TIMEOUT_MS);
  };
}

export function createCallerServer(config: GateConfig): Server {
  const forward = forwarder(config);
  return createServer((req, res) => void forward(req, res).catch(() => res.destroy()));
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
