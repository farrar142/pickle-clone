// 가짜 이름의 `https`·`http` 사이트를 127.0.0.1 에서 낸다. 인증서는 돌 때마다 만들고 저장소에 두지 않는다.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttps } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type Route = (req: IncomingMessage, res: ServerResponse, url: URL) => void;

export const html = (res: ServerResponse, body: string, headers: Record<string, string> = {}): void => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
  res.end(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>시험</title></head><body>${body}</body></html>`);
};

export const redirect = (res: ServerResponse, location: string, status = 302): void => {
  res.writeHead(status, { location });
  res.end();
};

const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
const close = (s: Server): Promise<void> =>
  new Promise((r) => {
    s.close(() => r());
    s.closeAllConnections();
  });

/** `route` 의 `url` 은 요청한 이름을 담는다. 돌려주는 `args` 로 Chromium 을 띄우면 모든 이름이 여기로 온다. */
export async function startFakeWeb(route: Route): Promise<{ args: string[]; stop(): Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'pickle-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=fake.example', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
  const tls = { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) };
  rmSync(dir, { recursive: true, force: true });
  const handle =
    (scheme: string) =>
    (req: IncomingMessage, res: ServerResponse): void =>
      route(req, res, new URL(`${scheme}://${req.headers.host}${req.url}`));
  const secure = createHttps(tls, handle('https'));
  const plain = createHttp(handle('http'));
  const [s, p] = [await listen(secure), await listen(plain)];
  return {
    args: [`--host-resolver-rules=MAP *:443 127.0.0.1:${s},MAP *:80 127.0.0.1:${p}`, '--ignore-certificate-errors'],
    stop: async () => void (await Promise.all([close(secure), close(plain)])),
  };
}
