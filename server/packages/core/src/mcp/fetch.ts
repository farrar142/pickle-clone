// MCP·OAuth 요청이 모두 지나는 fetch(명세 18 §9). https 만, 검사를 통과한 IP 에 고정해 접속하고, 리다이렉트는 주소를 다시 검사해 새로 보낸다.
import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { Readable, Transform } from 'node:stream';
import { isPublicAddress } from '../base/publicAddress.js';

export const MCP_TIMEOUT_MS = 30_000;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export class McpBlocked extends Error {
  constructor(why: 'scheme' | 'address' | 'redirect') {
    super(`mcp request blocked: ${why}`);
    this.name = 'McpBlocked';
  }
}

export interface GuardOptions {
  allowHosts: ReadonlySet<string>;
  resolve?: (hostname: string) => Promise<string[]>;
  timeoutMs?: number;
  /** 처음 주소와 옮겨 가는 주소마다 본다. 막으려면 던진다. */
  check?: (url: URL) => void;
}

const resolveAll = async (hostname: string): Promise<string[]> => (await lookup(hostname, { all: true })).map((a) => a.address);

const pinned = (address: string): LookupFunction => (_hostname, options, callback) => {
  const family = isIP(address);
  if (options.all) callback(null, [{ address, family }]);
  else callback(null, address, family);
};

/** 접속할 IP. 검사에서 뺀 호스트는 이름 그대로 접속한다. */
async function addressFor(url: URL, o: GuardOptions): Promise<string | null> {
  if (o.allowHosts.has(url.hostname)) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new McpBlocked('scheme');
    return null;
  }
  if (url.protocol !== 'https:') throw new McpBlocked('scheme');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const found = isIP(host) ? [host] : await (o.resolve ?? resolveAll)(host);
  if (found.length === 0 || !found.every(isPublicAddress)) throw new McpBlocked('address');
  return found[0]!;
}

function send(url: URL, address: string | null, method: string, headers: Headers, body: string | undefined, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = url.protocol === 'http:' ? httpRequest : httpsRequest;
    // agent: false — 앞 접속을 다시 쓰면 고정을 건너뛴다.
    const req = request(url, { method, headers: Object.fromEntries(headers), signal, agent: false, ...(address ? { lookup: pinned(address) } : {}) }, resolve);
    req.on('error', reject);
    req.end(body);
  });
}

function toResponse(res: IncomingMessage): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(name, v);
  }
  const status = res.statusCode ?? 502;
  if (status === 204 || status === 205 || status === 304) {
    res.resume();
    return new Response(null, { status, headers });
  }
  let size = 0;
  const capped = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      done(size > MAX_BYTES ? new Error('mcp response too large') : null, chunk);
    },
  });
  res.on('error', (e) => capped.destroy(e));
  return new Response(Readable.toWeb(res.pipe(capped)) as ReadableStream<Uint8Array>, { status, headers });
}

/** 다른 곳이 대신 보내기 전에 같은 주소 검사를 한다. 막으면 `McpBlocked`. */
export const checkAddress = async (url: string | URL, o: GuardOptions): Promise<void> => void (await addressFor(new URL(url), o));

/** 연결 작업의 브라우저 요청이 가는 곳이 사설·내부 주소인가(명세 23 §7). `allowHosts` 만 예외고, 풀리지 않는 이름도 막는다. */
export async function internalAddress(address: string, o: GuardOptions): Promise<boolean> {
  const url = URL.parse(address);
  if (!url || !/^(https?|wss?):$/.test(url.protocol) || o.allowHosts.has(url.hostname)) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const found = isIP(host) ? [host] : await (o.resolve ?? resolveAll)(host).catch(() => []);
  return found.length === 0 || !found.every(isPublicAddress);
}

export function guardedFetch(o: GuardOptions): (url: string | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init = {}) => {
    let url = new URL(input);
    let method = (init.method ?? 'GET').toUpperCase();
    let body = init.body == null ? undefined : String(init.body);
    const headers = new Headers(init.headers);
    if (init.body instanceof URLSearchParams && !headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded');
    const timeout = AbortSignal.timeout(o.timeoutMs ?? MCP_TIMEOUT_MS);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      o.check?.(url);
      const address = await addressFor(url, o);
      headers.delete('content-length');
      if (body !== undefined) headers.set('content-length', String(Buffer.byteLength(body)));
      const res = await send(url, address, method, headers, body, signal);
      const location = res.headers.location;
      // 옮겨 간 뒤의 주소를 `url` 로 준다(상대 주소를 푸는 기준).
      if (![301, 302, 303, 307, 308].includes(res.statusCode ?? 0) || !location) return Object.defineProperty(toResponse(res), 'url', { value: url.href });
      res.resume();
      const next = new URL(location, url);
      // 다른 곳에는 토큰도 본문(코드·토큰)도 보내지 않는다.
      if (next.origin !== url.origin && (body !== undefined || headers.has('authorization'))) throw new McpBlocked('redirect');
      if (res.statusCode === 303 || ((res.statusCode === 301 || res.statusCode === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
        headers.delete('content-type');
      }
      url = next;
    }
    throw new McpBlocked('redirect');
  };
}
