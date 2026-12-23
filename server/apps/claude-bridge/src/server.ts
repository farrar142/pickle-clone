import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { runClaude, UpstreamError, type ClaudeOptions } from './claude.js';
import { createLimit } from './limit.js';
import type { ToolServer } from './mcp.js';
import { BadRequest, parseRequest, type BridgeRequest } from './request.js';

export interface BridgeOptions {
  token: string;
  claude: ClaudeOptions;
  toolServer: ToolServer;
  maxConcurrent?: number;
  queueWaitMs?: number;
  maxQueued?: number;
  timeoutMs?: number;
  maxBodyBytes?: number;
  pingMs?: number;
  /** 요청 하나에 한 줄. 내용(말·도구 값·토큰)은 담지 않는다. */
  log?: (line: string) => void;
}

// 밖에서 온 JSON 조각이라 꼴을 좁히지 않는다.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const digest = (s: string) => createHash('sha256').update(s).digest();

function authorized(req: IncomingMessage, token: string): boolean {
  const given = req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer /, '');
  return typeof given === 'string' && timingSafeEqual(digest(given), digest(token));
}

async function readBody(req: IncomingMessage, max: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new UpstreamError(413, 'request_too_large', '요청이 너무 크다');
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new BadRequest('JSON 이 아니다');
  }
}

/** 스트림 이벤트를 모아 스트리밍이 아닌 응답 하나로 만든다. */
function collect() {
  let message: Json = {};
  const inputs = new Map<number, string>();
  return {
    add(e: Json) {
      if (e.type === 'message_start') message = { ...e.message, content: [] };
      else if (e.type === 'content_block_start') message.content[e.index] = { ...e.content_block };
      else if (e.type === 'content_block_delta') {
        const block = message.content[e.index];
        if (e.delta.type === 'text_delta') block.text += e.delta.text;
        else if (e.delta.type === 'input_json_delta') inputs.set(e.index, (inputs.get(e.index) ?? '') + e.delta.partial_json);
      } else if (e.type === 'message_delta') {
        Object.assign(message, e.delta);
        message.usage = { ...message.usage, ...e.usage };
      }
    },
    result(): Json {
      for (const [index, json] of inputs) if (json) message.content[index].input = JSON.parse(json);
      return message;
    },
  };
}

export function createBridge(o: BridgeOptions): Server {
  const limit = createLimit(o.maxConcurrent ?? 3, o.queueWaitMs ?? 8_000, o.maxQueued ?? 16);
  const log = o.log ?? console.log;

  const sendError = (res: ServerResponse, status: number, type: string, message: string) => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type, message } }));
  };

  async function messages(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const startedAt = Date.now();
    const abort = new AbortController();
    res.on('close', () => abort.abort(new Error('cancelled')));
    let r: BridgeRequest | null = null;
    let stopReason: string | null = null;
    let status = 200;
    let release: (() => void) | null = null;
    let ping: NodeJS.Timeout | undefined;
    let tools: ReturnType<ToolServer['open']> | null = null;
    const timeout = setTimeout(() => abort.abort(new UpstreamError(529, 'overloaded_error', '응답이 너무 오래 걸린다')), o.timeoutMs ?? 300_000);
    const requestId = `req_bridge_${randomUUID()}`;
    const send = (e: Json) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    try {
      r = parseRequest(await readBody(req, o.maxBodyBytes ?? 20 * 1024 * 1024));
      release = await limit(abort.signal);
      if (!release) throw new UpstreamError(429, 'rate_limit_error', '동시에 처리할 수 있는 수를 넘었다');
      if (r.tools.length > 0) tools = o.toolServer.open(r.tools);
      const whole = r.stream ? null : collect();
      await runClaude(o.claude, r, tools?.url ?? null, abort.signal, (e) => {
        if (e.type === 'message_delta') stopReason = e.delta.stop_reason ?? null;
        if (whole) return whole.add(e);
        // 상태 줄은 모델이 답하기 시작한 뒤에 쓴다 — 그 전의 실패(한도 등)는 HTTP 상태로 돌려준다.
        if (!res.headersSent) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': requestId });
          ping = setInterval(() => send({ type: 'ping' }), o.pingMs ?? 5_000);
        }
        send(e);
      });
      if (whole) res.writeHead(200, { 'content-type': 'application/json', 'request-id': requestId }).end(JSON.stringify(whole.result()));
      else res.end();
    } catch (e) {
      const known = e instanceof UpstreamError ? e : e instanceof BadRequest ? new UpstreamError(400, 'invalid_request_error', e.message) : new UpstreamError(500, 'api_error', '다리가 실패했다');
      status = res.destroyed ? 499 : known.status;
      if (res.destroyed) return;
      if (res.headersSent) {
        send({ type: 'error', error: { type: known.errorType, message: known.message } });
        res.end();
      } else sendError(res, known.status, known.errorType, known.message);
    } finally {
      clearTimeout(timeout);
      clearInterval(ping);
      tools?.close();
      release?.();
      log(JSON.stringify({ event: 'bridge_request', requestId, model: r?.model ?? null, status, stopReason, tools: r?.tools.length ?? 0, messages: r?.history.length ?? 0, elapsedMs: Date.now() - startedAt }));
    }
  }

  return createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (req.method === 'GET' && path === '/healthz') return void res.writeHead(200).end('ok');
    if (!authorized(req, o.token)) return sendError(res, 401, 'authentication_error', '토큰이 틀렸다');
    if (req.method !== 'POST' || path !== '/v1/messages') return sendError(res, 404, 'not_found_error', '없는 길이다');
    void messages(req, res);
  });
}
