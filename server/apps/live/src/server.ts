// live 의 공개 면: `GET /s/`, 정적 파일, `WS /s/ws`. 그 밖은 없다.
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { networkInterfaces } from 'node:os';
import { LIVE_PAGE_PATH, LIVE_SOCKET_PATH } from '@pickle/protocol';
import { WebSocketServer } from 'ws';
import { MAX_MESSAGE_BYTES } from './filter.js';
import type { Hub } from './hub.js';

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

const STATIC = new URL('../static/', import.meta.url);
/** 페이지의 모듈은 빌드 결과다. 시험은 `dist` 없이 돈다. */
const SCRIPTS = new URL('../dist/page/', import.meta.url);
const FILES = new Map<string, [base: URL, file: string, type: string]>([
  ['', [STATIC, 'index.html', 'text/html; charset=utf-8']],
  ['style.css', [STATIC, 'style.css', 'text/css; charset=utf-8']],
  ...['main', 'input', 'keys', 'text', 'view', 'wire'].map((n): [string, [URL, string, string]] => [`${n}.js`, [SCRIPTS, `${n}.js`, 'text/javascript; charset=utf-8']]),
]);

const plain = (address: string | undefined): string => (address ?? '').replace(/^::ffff:/, '');

/**
 * 뜰 때 있던 주소로 온 연결만 받는다. 넘기는 동안 붙는 작업 네트워크는 나중에 생기므로 거기서 온 연결은 끊긴다.
 */
export function startupAddresses(interfaces = networkInterfaces()): Set<string> {
  return new Set(Object.values(interfaces).flatMap((list) => list?.map((a) => a.address) ?? []));
}

export function createLiveServer(o: { hub: Hub; publicOrigin: string; addresses?: Set<string> }): Server {
  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0]!;
    const entry = req.method === 'GET' && path.startsWith(LIVE_PAGE_PATH) ? FILES.get(path.slice(LIVE_PAGE_PATH.length)) : undefined;
    const reply = (status: number, type: string, body: string | Buffer): void => {
      res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': type });
      res.end(body);
    };
    if (path === '/healthz') return reply(200, 'text/plain', 'ok');
    if (!entry) return reply(404, 'text/plain', '');
    const [base, file, type] = entry;
    readFile(new URL(file, base)).then(
      (body) => reply(200, type, body),
      () => reply(404, 'text/plain', ''),
    );
  });
  const addresses = o.addresses;
  if (addresses) {
    server.on('connection', (socket) => {
      if (!addresses.has(plain(socket.localAddress))) socket.destroy();
    });
  }

  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== LIVE_SOCKET_PATH || req.headers.origin !== o.publicOrigin) {
      socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const session = o.hub.accept({ send: (m) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m)), close: () => ws.close() });
      ws.on('message', (raw, binary) => !binary && session.message(String(raw)));
      // 너무 큰 말·깨진 프레임은 내용 없이 끊는다.
      ws.on('error', () => ws.terminate());
      ws.on('close', () => session.closed());
    });
  });
  return server;
}
