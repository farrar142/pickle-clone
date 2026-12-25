import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { PageFetchRequest, PageFetchResult } from '@pickle/protocol';

const MAX_REQUEST = 8 * 1024;
const MAX_CONCURRENT = 8;

export interface ServerDeps {
  fetch: (request: PageFetchRequest) => Promise<PageFetchResult>;
  log: (line: string) => void;
  now: () => number;
}

async function readRequest(req: IncomingMessage): Promise<PageFetchRequest | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_REQUEST) chunks.push(chunk);
  }
  if (size > MAX_REQUEST) return undefined;
  try {
    const { url, client } = JSON.parse(Buffer.concat(chunks).toString()) as Partial<PageFetchRequest>;
    return typeof url === 'string' && typeof client === 'string' && client.length > 0 && client.length <= 128 ? { url, client } : undefined;
  } catch {
    return undefined;
  }
}

// 로그에는 주소의 호스트 뒤를 남기지 않는다(명세 §13).
const hostOf = (url: string) => URL.parse(url)?.hostname ?? '';

export function createFetcherServer(deps: ServerDeps): Server {
  let running = 0;
  return createServer((req, res) => {
    const send = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (req.method === 'GET' && req.url === '/healthz') return void send(200, { ok: true });
    if (req.method !== 'POST' || req.url !== '/fetch') return void send(404, {});
    void (async () => {
      const request = await readRequest(req);
      if (!request) return send(400, {});
      if (running >= MAX_CONCURRENT) return send(200, { ok: false, reason: 'busy' } satisfies PageFetchResult);
      running++;
      const started = deps.now();
      try {
        const result = await deps.fetch(request);
        const outcome = result.ok ? { status: result.status } : { reason: result.reason };
        deps.log(JSON.stringify({ event: 'fetch', host: hostOf(request.url), ...outcome, ms: deps.now() - started }));
        send(200, result);
      } finally {
        running--;
      }
    })().catch(() => res.destroy());
  });
}
