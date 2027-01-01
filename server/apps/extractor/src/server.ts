// `POST /v1/{일}?name=…` 에 파일 바이트를 싣는다. 로그에는 이름과 내용을 남기지 않는다.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { OPS, type Op, type OpRequest } from './ops.js';
import type { Outcome } from './runner.js';

export const SERVER_LIMITS = { bytes: 100 * 1024 * 1024, concurrent: 2, queued: 10, waitMs: 60_000 };

export interface ServerDeps {
  run: (request: OpRequest) => Promise<Outcome>;
  log: (line: string) => void;
  limits?: typeof SERVER_LIMITS;
}

/** 동시에 여는 수와 기다리는 줄. 자리가 없으면 null. */
function slots(concurrent: number, queued: number, waitMs: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (): Promise<(() => void) | null> => {
    const release = () => {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    };
    if (running < concurrent) {
      running += 1;
      return release;
    }
    if (waiting.length >= queued) return null;
    return new Promise((resolve) => {
      const enter = () => {
        clearTimeout(timer);
        resolve(release);
      };
      const timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(enter), 1);
        resolve(null);
      }, waitMs);
      waiting.push(enter);
    });
  };
}

async function readBody(req: IncomingMessage, max: number): Promise<Uint8Array | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= max) chunks.push(chunk);
  }
  return size > max ? null : new Uint8Array(Buffer.concat(chunks));
}

export function createExtractorServer(deps: ServerDeps): Server {
  const limits = deps.limits ?? SERVER_LIMITS;
  const take = slots(limits.concurrent, limits.queued, limits.waitMs);
  // 만들기·고치기는 동시에 1건만(명세 18 §3).
  const takeMake = slots(1, limits.queued, limits.waitMs);
  return createServer((req, res) => {
    const send = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (req.method === 'GET' && req.url === '/healthz') return void send(200, { ok: true });
    const url = new URL(req.url ?? '/', 'http://extractor');
    const op = url.pathname.slice('/v1/'.length) as Op;
    if (req.method !== 'POST' || !url.pathname.startsWith('/v1/') || !OPS.includes(op)) return void send(404, {});
    void (async () => {
      // 본문을 받기 전에 자리를 잡는다: 기다리는 요청의 파일이 메모리에 쌓이지 않는다.
      const releaseMake = op === 'make' || op === 'edit' ? await takeMake() : () => {};
      const releaseSlot = releaseMake && (await take());
      if (!releaseMake || !releaseSlot) {
        releaseMake?.();
        req.resume();
        return send(503, { code: 'busy' });
      }
      const release = () => {
        releaseSlot();
        releaseMake();
      };
      const started = performance.now();
      try {
        const bytes = await readBody(req, limits.bytes);
        if (!bytes) return send(422, { code: 'too_big' });
        const number = (key: string) => (url.searchParams.has(key) ? Number(url.searchParams.get(key)) : undefined);
        const outcome = await deps.run({ op, name: url.searchParams.get('name') ?? '', bytes, offset: number('offset'), limit: number('limit'), n: number('n'), from: number('from'), to: number('to') });
        deps.log(JSON.stringify({ event: 'extract', op, size: bytes.byteLength, ms: Math.round(performance.now() - started), ...('ok' in outcome ? {} : 'code' in outcome ? { code: outcome.code } : { failed: outcome.failed }) }));
        if ('code' in outcome) return send(422, { code: outcome.code });
        if ('failed' in outcome) return send(503, { code: outcome.failed });
        if ('json' in outcome.ok) return send(200, outcome.ok.json);
        res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(outcome.ok.bytes);
      } finally {
        release();
      }
    })().catch(() => res.destroy());
  });
}
