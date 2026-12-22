import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface DevShopOptions {
  port: number;
  host?: string;
}

export type DevShopEnvResult = { ok: true; options: DevShopOptions } | { ok: false; reason: string };

/** devShopMain 이 읽는 env 를 옵션으로 바꾼다. 운영(NODE_ENV=production)에서는 DEV_SHOP_ALLOW=1 이 있을 때만 허용한다. */
export function devShopOptionsFromEnv(env: NodeJS.ProcessEnv): DevShopEnvResult {
  if (env.NODE_ENV === 'production' && env.DEV_SHOP_ALLOW !== '1') {
    return { ok: false, reason: '개발용 가짜 가게는 운영에서 띄우지 않는다(스테이징은 DEV_SHOP_ALLOW=1)' };
  }
  return { ok: true, options: { host: env.DEV_SHOP_HOST || '127.0.0.1', port: Number(env.DEV_SHOP_PORT || 8091) } };
}

// src/ 와 dist/ 어느 쪽에서 돌아도 같은 자리다.
const file = (name: string) => readFileSync(new URL(`../dev-shop/${name}`, import.meta.url), 'utf8');

const HTML = 'text/html; charset=utf-8';

/**
 * 허락 흐름을 실제 사이트 없이 시험하는 가짜 가게(개발·스테이징 전용). 결제도 외부 요청도 없고 장바구니는 브라우저에만 있다.
 * `GET /__hits` 는 쪽마다 받은 요청 횟수다 — 시험이 「주문 완료까지 갔는가」를 이것으로 본다.
 */
export async function startDevShop(o: DevShopOptions) {
  const pages = new Map([
    ['/', file('index.html')],
    ['/cart', file('cart.html')],
    ['/done', file('done.html')],
  ]);
  const assets = new Map([
    ['/shop.css', { type: 'text/css; charset=utf-8', body: file('shop.css') }],
    ['/shop.js', { type: 'text/javascript; charset=utf-8', body: file('shop.js') }],
  ]);
  const hits: Record<string, number> = Object.fromEntries([...pages.keys()].map((path) => [path, 0]));

  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?', 1)[0]!;
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': "default-src 'self'" });
      res.end(body);
    };
    if (req.method !== 'GET') return send(405, HTML, '');
    if (path === '/__hits') return send(200, 'application/json', JSON.stringify(hits));
    const page = pages.get(path);
    if (page !== undefined) {
      hits[path]!++;
      return send(200, HTML, page.replace('{{orderNumber}}', () => `P-${randomBytes(4).toString('hex').toUpperCase()}`));
    }
    const asset = assets.get(path);
    if (asset) return send(200, asset.type, asset.body);
    send(404, HTML, '');
  });

  const host = o.host ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, host, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`,
    close: () =>
      new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  };
}
