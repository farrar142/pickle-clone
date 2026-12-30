import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cachedFavicon } from '../src/favicon.js';
import { chromium, findChromium, launchChromium, type Page, type RunningChromium } from './chromium.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const exe = findChromium();

describe.skipIf(!exe)('로그인 페이지의 파비콘', () => {
  let server: Server;
  let running: RunningChromium;
  let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>>;
  let base = '';
  const hits: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url!);
      const [, kind, icon] = req.url!.split('/');
      if (icon === 'icon') {
        const body = kind === 'svg' ? '<svg xmlns="http://www.w3.org/2000/svg"/>' : PNG;
        res.writeHead(200, { 'content-type': kind === 'svg' ? 'image/svg+xml' : 'image/png', 'cache-control': kind === 'nostore' ? 'no-store' : 'max-age=3600' }).end(body);
      } else if (kind === 'favicon.ico') res.writeHead(404).end();
      else res.writeHead(200, { 'content-type': 'text/html' }).end(`<link rel="icon" href="/${kind}/icon"><p>로그인</p>`);
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    running = await launchChromium(exe!);
    browser = await chromium.connectOverCDP(running.cdpUrl);
  }, 30_000);
  afterAll(async () => {
    await browser?.close();
    await running?.stop();
    server?.close();
  });

  /** 페이지를 열고 브라우저가 파비콘을 다 받을 때까지 기다린다. */
  async function open(kind: string): Promise<Page> {
    const page = await browser.contexts()[0]!.newPage();
    const cdp = await browser.contexts()[0]!.newCDPSession(page);
    await cdp.send('Network.enable');
    let id = '';
    const loaded = new Promise<void>((ok) => {
      cdp.on('Network.requestWillBeSent', (e) => void (e.request.url.endsWith('/icon') && (id = e.requestId)));
      cdp.on('Network.loadingFinished', (e) => void (e.requestId === id && ok()));
    });
    await page.goto(`${base}/${kind}`);
    await loaded;
    return page;
  }

  it('캐시의 것을 요청 없이 64×64 PNG 로 다시 그린다. 캐시에 없거나 SVG 거나 다른 호스트면 없다', async () => {
    const page = await open('ok');
    const before = hits.length;
    const icon = Buffer.from((await cachedFavicon(page, '127.0.0.1'))!, 'base64');
    expect([icon.subarray(1, 4).toString(), icon.readUInt32BE(16), icon.readUInt32BE(20)]).toEqual(['PNG', 64, 64]);
    expect(await cachedFavicon(page, 'example.com')).toBeNull();
    expect(hits.slice(before)).toEqual([]);
    for (const kind of ['nostore', 'svg']) {
      const other = await open(kind);
      const seen = hits.length;
      expect(await cachedFavicon(other, '127.0.0.1')).toBeNull();
      expect(hits.slice(seen)).toEqual([]);
    }
  });
});
