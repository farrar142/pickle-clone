/**
 * 가짜 Google(개발·스테이징·시험 전용, 명세 06 §15). 길은 `oauth`(#469)·`read`(#473)·`events`(#474)에 나눠 넣는다.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { handleDrive } from './drive.js';
import { handleEvents } from './events.js';
import { handleOauth } from './oauth.js';
import { handleRead } from './read.js';

/** 맡은 길이면 답하고 true. */
export type DevGoogleHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;

export interface DevGoogleOptions {
  host: string;
  port: number;
}

export async function startDevGoogle(o: DevGoogleOptions): Promise<{ server: Server; url: string }> {
  const handlers: DevGoogleHandler[] = [handleOauth, handleRead, handleEvents, handleDrive];
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://dev-google');
      if (url.pathname === '/healthz') return void res.writeHead(200).end('ok');
      for (const handle of handlers) if (await handle(req, res, url)) return;
      res.writeHead(404).end();
    })().catch((e) => {
      console.error('[dev-google]', e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(o.port, o.host, resolve));
  const address = server.address();
  return { server, url: `http://${o.host}:${typeof address === 'object' && address ? address.port : o.port}` };
}
