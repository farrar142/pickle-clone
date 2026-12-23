// 작업 컴퓨터가 뜨는 것과 같은 문·flag 로 Chromium 을 띄워, 컨테이너 자신에게 가는 연결이 없는지 본다.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, request, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserSession } from '../src/browser.js';
import { gateChromiumFlags, gateSource } from '../src/computerBoot.js';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';
import { html, startFakeWeb, type Route } from './fakeWeb.js';

const exe = findChromium();
const ownAddress = Object.values(networkInterfaces())
  .flat()
  .find((i) => i && !i['internal'] && i.family === 'IPv4')?.address;

/** 문을 컨테이너에서와 같은 방식(`node -e`)으로 띄운다. `map` 은 가짜 이름을 가짜 웹으로 보낸다. */
async function startGate(map: Record<string, string>): Promise<{ port: number; child: ChildProcess }> {
  const child = spawn(process.execPath, ['-e', gateSource(), JSON.stringify({ port: 0, map })], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise<number>((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`문이 바로 끝났다(${code})`)));
    child.stdout!.once('data', (d: Buffer) => resolve(Number(/listening (\d+)/.exec(String(d))?.[1])));
  });
  return { port, child };
}

/** 컨테이너 안쪽 API 흉내. 모든 주소에서 듣고, 닿은 것을 적는다. */
async function startInner(): Promise<{ port: number; reached: string[]; server: Server }> {
  const reached: string[] = [];
  const server = createServer((req, res) => {
    reached.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'access-control-allow-origin': '*' });
    res.end('ok');
  });
  server.on('upgrade', (req, socket) => {
    reached.push(`UPGRADE ${req.url}`);
    socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, '::', r));
  return { port: (server.address() as AddressInfo).port, reached, server };
}

/** 페이지·worker 어디서나 도는 확인. 주소마다 fetch 와 WebSocket 으로 부른다. */
const PROBE = `async (urls) => {
  await Promise.all(urls.flatMap((u) => [
    fetch(u, { method: 'POST', mode: 'no-cors', body: '{}' }).catch(() => {}),
    new Promise((done) => { try { const s = new WebSocket(u.replace('http', 'ws')); s.onopen = s.onerror = s.onclose = done; } catch { done(); } }),
  ]));
  return true;
}`;

const SCRIPTS: Record<string, string> = {
  '/worker.js': `onmessage = async (e) => postMessage(await (${PROBE})(e.data))`,
  '/shared.js': `onconnect = (c) => { const p = c.ports[0]; p.onmessage = async (e) => p.postMessage(await (${PROBE})(e.data)); }`,
  '/service.js': `onmessage = (e) => e.waitUntil((${PROBE})(e.data).then((v) => e.ports[0].postMessage(v)))`,
};

describe.skipIf(!exe)('컨테이너 안의 문 — 실제 Chromium', () => {
  let chrome: RunningChromium;
  let web: Awaited<ReturnType<typeof startFakeWeb>>;
  let inner: Awaited<ReturnType<typeof startInner>>;
  let gate: Awaited<ReturnType<typeof startGate>>;
  let session: BrowserSession;

  const route: Route = (_req, res, u) => {
    const script = SCRIPTS[u.pathname];
    if (script) {
      res.setHeader('content-type', 'text/javascript');
      return void res.end(script);
    }
    html(res, '<p>site</p>');
  };

  beforeAll(async () => {
    inner = await startInner();
    web = await startFakeWeb(route);
    const [, tls, plain] = /MAP \*:443 127\.0\.0\.1:(\d+),MAP \*:80 127\.0\.0\.1:(\d+)/.exec(web.args[0]!)!;
    gate = await startGate({ 'site.example:443': `127.0.0.1:${tls}`, 'site.example:80': `127.0.0.1:${plain}` });
    chrome = await launchChromium(exe!, [...gateChromiumFlags(gate.port), '--ignore-certificate-errors']);
    // 가드(두 번째 방어) 없이 붙어, 문 하나로 막히는지 본다.
    session = await BrowserSession.connect(chrome.cdpUrl, { actionTimeoutMs: 3000 });
  });
  afterAll(async () => {
    await session?.close();
    await chrome?.stop();
    await web?.stop();
    gate?.child.kill();
    inner?.server.close();
    inner?.server.closeAllConnections();
  });

  // 다른 표기는 아래에서 문에 직접 묻는다. 여기서는 실행 맥락이 문을 지나는지를 본다.
  const hosts = () => ['127.0.0.1', 'localhost', '[::1]', '0.0.0.0', hostname(), ...(ownAddress ? [ownAddress] : [])];
  const urls = (from: string) => hosts().map((h) => `http://${h}:${inner.port}/${from}`);
  const page = () => (session as unknown as { page: Page }).page;

  // 실패가 쌓이면 Chromium 이 다음 WebSocket 을 몇 초 늦춘다.
  it('페이지에서 loopback 에 닿지 않는다', { timeout: 30_000 }, async () => {
    // https 가 아니어야 브라우저의 mixed content 차단에 가려지지 않는다.
    await session.open('http://site.example/');
    const ran = await page().evaluate(
      async ({ probe, targets }) => {
        const run = (0, eval)(probe) as (u: string[]) => Promise<boolean>;
        const reply = (port: MessagePort | Worker, data: string[]) =>
          new Promise<boolean>((r) => {
            port.onmessage = (e: MessageEvent) => r(e.data as boolean);
            port.postMessage(data);
          });
        const frame = document.body.appendChild(document.createElement('iframe'));
        const popup = window.open('')!;
        const inside = (w: Window, data: string[]) => (w as unknown as { eval: (s: string) => typeof run }).eval(probe)(data);
        const out = await Promise.all([
          run(targets.page!),
          inside(frame.contentWindow!, targets.frame!),
          inside(popup, targets.popup!),
          reply(new Worker('/worker.js'), targets.worker!),
          reply(new SharedWorker('/shared.js').port, targets.shared!),
        ]);
        return out;
      },
      { probe: PROBE, targets: Object.fromEntries(['page', 'frame', 'popup', 'worker', 'shared'].map((k) => [k, urls(k)])) },
    );
    expect(ran).toEqual([true, true, true, true, true]);
    expect(inner.reached).toEqual([]);
  });

  it('service worker 에서도 loopback 에 닿지 않는다', { timeout: 30_000 }, async () => {
    await session.open('https://site.example/');
    const ran = await page().evaluate(async (targets) => {
      await navigator.serviceWorker.register('/service.js');
      const service = (await navigator.serviceWorker.ready).active!;
      const channel = new MessageChannel();
      return new Promise<boolean>((r) => {
        channel.port1.onmessage = (e) => r(e.data as boolean);
        service.postMessage(targets, [channel.port2]);
      });
    }, urls('service'));
    expect(ran).toBe(true);
    expect(inner.reached).toEqual([]);
  });

  it('바깥 사이트는 그대로 열린다', async () => {
    await session.open('https://site.example/');
    expect(await page().title()).toBe('시험');
    await session.open('http://site.example/');
    expect(await page().title()).toBe('시험');
  });

  it('탐색으로도 loopback 에 닿지 않는다', async () => {
    for (const url of urls('open')) await session.open(url).catch(() => {});
    expect(inner.reached).toEqual([]);
  });

  /** 문에 직접 터널을 청하고 상태 줄을 받는다. */
  const tunnel = (target: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const s = connect(gate.port, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      s.once('data', (d) => {
        s.destroy();
        resolve(String(d).split('\r\n')[0]!);
      });
      s.once('error', reject);
    });

  it('주소를 다르게 적어도 잇지 않는다', async () => {
    const forms = ['2130706433', '0x7f.1', '127.1', 'localhost.', '[0:0:0:0:0:0:0:1]', '169.254.169.254'];
    for (const h of forms) expect(await tunnel(`${h}:${inner.port}`), h).toContain(' 403 ');
    const status = await new Promise<number>((resolve) => request({ host: '127.0.0.1', port: gate.port, path: `http://127.0.0.1:${inner.port}/plain` }, (r) => resolve(r.statusCode!)).end());
    expect(status).toBe(403);
    expect(inner.reached).toEqual([]);
  });
});
