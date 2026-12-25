import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { pipeline } from 'node:stream';
import { createBrotliDecompress, createUnzip } from 'node:zlib';
import type { PageFetchReason, PageFetchRequest, PageFetchResult } from '@pickle/protocol';
import { isPublicAddress } from './address.js';
import type { HostRate } from './rate.js';
import type { Transport } from './transport.js';

export const MAX_BYTES = 2 * 1024 * 1024;
export const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const MAX_URL = 2048;
const HEADERS = {
  'user-agent': 'Pickle-Fetcher/1.0 (automated page check)',
  accept: 'text/html,text/plain,application/json',
  'accept-encoding': 'gzip, deflate, br',
  'accept-language': 'ko,en;q=0.8',
};

export interface FetchDeps {
  /** 이름이 풀리는 모든 주소. */
  resolve: (hostname: string) => Promise<string[]>;
  transport: Transport;
  rate: HostRate;
  /** 넘겨짚기까지 합친 전체 시간의 끝. */
  deadline: () => AbortSignal;
  now: () => number;
  /**
   * 스테이징의 가짜 가게(`host[:port]`). 이 호스트만 `http`·다른 포트·사설 주소를 받는다. 지켜보기는 `https` 주소만
   * 만들 수 있어 여기의 `https` 는 `http` 로 접속하고, 확인이 시각을 당겨 잇달아 받으므로 잦기를 세지 않는다.
   */
  allowHosts: ReadonlySet<string>;
}

class Refused extends Error {
  constructor(
    readonly reason: PageFetchReason,
    readonly retryAfterSeconds?: number,
  ) {
    super(reason);
  }
}

function checkUrl(raw: string, base: URL | undefined, allow: ReadonlySet<string>): URL {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw new Refused('url');
  }
  if (url.href.length > MAX_URL || url.username || url.password) throw new Refused('url');
  if (url.protocol === 'https:' && url.port === '') return url;
  if ((url.protocol === 'https:' || url.protocol === 'http:') && allow.has(url.host)) return url;
  throw new Refused('url');
}

/** 접속할 주소 하나. 풀린 주소가 하나라도 공인이 아니면 거절한다. 망에 IPv6 가 없어 IPv4 로만 접속한다. */
async function address(url: URL, deps: FetchDeps, signal: AbortSignal): Promise<string> {
  const name = url.hostname.replace(/^\[|\]$/g, '');
  let found: string[];
  if (isIP(name)) found = [name];
  else {
    const late = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(new Refused('timeout'));
      signal.addEventListener('abort', () => reject(new Refused('timeout')), { once: true });
    });
    const looked = deps.resolve(name).catch(() => Promise.reject(new Refused('dns')));
    found = await Promise.race([late, looked]);
  }
  if (found.length === 0) throw new Refused('dns');
  if (!deps.allowHosts.has(url.host) && !found.every(isPublicAddress)) throw new Refused('blocked');
  const v4 = found.find((a) => isIP(a) === 4);
  if (!v4) throw new Refused('network');
  return v4;
}

const textual = (type: string) => type === 'text/html' || type === 'text/plain' || type === 'application/json' || /^application\/[\w.-]+\+json$/.test(type);

/** 압축을 푼 크기가 상한을 넘으면 끊는다. */
async function body(res: IncomingMessage): Promise<Buffer> {
  const encoding = (res.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  const inflate = encoding === 'br' ? createBrotliDecompress() : encoding === 'gzip' || encoding === 'deflate' ? createUnzip() : undefined;
  if (!inflate && encoding !== 'identity') throw new Refused('type');
  const stream = inflate ? pipeline(res, inflate, () => {}) : res;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Refused('size');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function decode(bytes: Buffer, header: string): string {
  const label =
    /charset\s*=\s*"?([\w-]+)/i.exec(header)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(bytes.subarray(0, 2048).toString('latin1'))?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function retryAfter(value: string | undefined, now: number): number | undefined {
  if (!value) return undefined;
  const seconds = /^\d+$/.test(value.trim()) ? Number(value) : Math.ceil((Date.parse(value) - now) / 1000);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

export async function fetchPage({ url: raw, client }: PageFetchRequest, deps: FetchDeps): Promise<PageFetchResult> {
  const signal = deps.deadline();
  const counted = new Set<string>();
  try {
    let url = checkUrl(raw, undefined, deps.allowHosts);
    for (let redirects = 0; ; redirects++) {
      const to = await address(url, deps, signal);
      // 잦기는 한 번의 확인이 닿는 호스트마다 한 번 센다(같은 호스트 안의 넘겨짚기는 다시 세지 않는다).
      const host = url.hostname.replace(/\.$/, '');
      const fake = deps.allowHosts.has(url.host);
      if (!fake && !counted.has(host)) {
        const wait = deps.rate.take(host, client);
        if (wait > 0) throw new Refused('rate', wait);
        counted.add(host);
      }
      const wire = fake ? new URL(url.href.replace(/^https:/, 'http:')) : url;
      const res = await deps.transport(wire, to, HEADERS, signal);
      try {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && location) {
          if (redirects >= MAX_REDIRECTS) throw new Refused('redirects');
          url = checkUrl(location, url, deps.allowHosts);
          continue;
        }
        const header = res.headers['content-type'] ?? '';
        const contentType = header.split(';')[0]!.trim().toLowerCase();
        const page = { ok: true as const, status, url: url.href, contentType };
        if (status < 200 || status >= 300) {
          const after = retryAfter(res.headers['retry-after'], deps.now());
          return { ...page, text: '', ...(after ? { retryAfterSeconds: after } : {}) };
        }
        if (!textual(contentType)) throw new Refused('type');
        return { ...page, text: decode(await body(res), header) };
      } finally {
        res.destroy();
      }
    }
  } catch (e) {
    if (e instanceof Refused) return { ok: false, reason: e.reason, ...(e.retryAfterSeconds ? { retryAfterSeconds: e.retryAfterSeconds } : {}) };
    return { ok: false, reason: signal.aborted ? 'timeout' : 'network' };
  }
}
