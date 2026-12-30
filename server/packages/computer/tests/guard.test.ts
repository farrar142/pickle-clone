import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BrowserSession } from '../src/browser.js';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';
import { html, redirect, startFakeWeb, type Route } from './fakeWeb.js';

const exe = findChromium();

/** 감시가 DNS 에 물은 이름. 가짜 사이트 이름을 바깥 DNS 에 물으면 그 답이 늦을 때 시험 한도를 넘긴다(#1207). */
const asked = vi.hoisted((): string[] => []);
vi.mock('node:dns/promises', async (original) => {
  const real = await original<typeof import('node:dns/promises')>();
  return {
    ...real,
    lookup: (host: string, o: { all: true }) => {
      asked.push(host);
      return real.lookup(host, o);
    },
  };
});

/** 세 종류의 worker 가 함께 쓰는 script: 받은 주소로 WebSocket 을 열어 본다. */
const WS_WORKER = `
const open = (url) => new Promise((r) => {
  try { const s = new WebSocket(url); s.onopen = () => r('ok'); s.onclose = () => r('blocked'); } catch { r('blocked'); }
});
const serve = (port) => (port.onmessage = async (e) => (e.source ?? port).postMessage(await open(e.data)));
if ('onconnect' in self) onconnect = (e) => serve(e.ports[0]);
else serve(self);
`;

describe.skipIf(!exe)('요청 감시와 로그인 상태 — 실제 Chromium', () => {
  let chrome: RunningChromium;
  let web: Awaited<ReturnType<typeof startFakeWeb>>;
  let session: BrowserSession;
  let computerApi: Server;
  let api: string;
  /** 컨테이너의 컴퓨터 API 흉내. 여기에 닿은 요청. */
  const reached: string[] = [];
  const cookies: string[] = [];

  const route: Route = (req, res, u) => {
    if (u.pathname === '/cookie') cookies.push(req.headers.cookie ?? '');
    if (u.pathname === '/go') return redirect(res, u.searchParams.get('to')!, Number(u.searchParams.get('status') ?? 302));
    if (u.pathname === '/set') {
      res.setHeader('set-cookie', 'sid=fake-session; Secure; Path=/; Max-Age=600');
      return html(res, `<script>localStorage.setItem('token', 'fake-token')</script>`);
    }
    if (u.pathname === '/w.js') {
      res.setHeader('content-type', 'text/javascript');
      return res.end(`onmessage = (e) => fetch(e.data, { mode: 'no-cors' }).then(() => postMessage('ok'), () => postMessage('blocked'))`);
    }
    if (u.pathname === '/ws.js') {
      res.setHeader('content-type', 'text/javascript');
      return res.end(WS_WORKER);
    }
    if (u.pathname === '/opened') return html(res, `<script>const s = new WebSocket(${JSON.stringify(u.searchParams.get('to'))}); s.onopen = () => (document.title = 'ok'); s.onclose = () => (document.title = 'blocked')</script>`);
    return html(res, `<a href="${u.searchParams.get('to') ?? '/cookie'}">이동</a>`);
  };

  beforeAll(async () => {
    computerApi = createServer((req, res) => {
      reached.push(`${req.method} ${req.url}`);
      res.end('ok');
    });
    computerApi.on('upgrade', (req, socket) => {
      reached.push(`UPGRADE ${req.url}`);
      socket.destroy();
    });
    await new Promise<void>((r) => computerApi.listen(0, '127.0.0.1', r));
    api = `127.0.0.1:${(computerApi.address() as AddressInfo).port}`;
    web = await startFakeWeb(route);
    chrome = await launchChromium(exe!, web.args);
    // 시험의 CDP 주소도 127.0.0.1 이라, 감시는 페이지의 요청에만 걸린다. 가짜 사이트는 판정 없이 지나간다.
    session = await BrowserSession.connect(chrome.cdpUrl, { guard: { allow: (url) => new URL(url).hostname.endsWith('.example') }, actionTimeoutMs: 3000 });
  });
  afterAll(async () => {
    await session?.close();
    await chrome?.stop();
    await web?.stop();
    computerApi?.close();
    computerApi?.closeAllConnections();
  });

  const inner = () => session as unknown as { page: Page; vault: { o: { context: BrowserContext } } };
  const page = () => inner().page;
  const context = () => inner().vault.o.context;

  it('페이지의 fetch·리다이렉트·WebSocket·worker 는 loopback 에 닿지 못한다', async () => {
    await session.open('https://evil.example/');
    const results = await page().evaluate(async (api: string) => {
      const get = (url: string) => fetch(url, { mode: 'no-cors' }).then(() => 'ok', () => 'blocked');
      const socket = new Promise((r) => {
        const ws = new WebSocket(`ws://${api}/ws`);
        ws.onopen = () => r('ok');
        ws.onclose = () => r('blocked');
      });
      const worker = new Promise((r) => {
        const w = new Worker('/w.js');
        w.onmessage = (e) => r(e.data);
        w.postMessage(`http://${api}/worker`);
      });
      return [await get(`http://${api}/direct`), await get(`/go?to=http://${api}/redirect`), await get(`http://localhost:${api.split(':')[1]}/name`), await socket, await worker];
    }, api);
    expect(results).toEqual(['blocked', 'blocked', 'blocked', 'blocked', 'blocked']);
    expect(reached).toEqual([]);
  });

  it('Web·Shared·Service Worker 와 새 창의 WebSocket 은 loopback 에 닿지 못한다', async () => {
    await session.open('https://evil.example/');
    const popup = context().waitForEvent('page');
    const results = await page().evaluate(async (api: string) => {
      const ask = (port: MessagePort | Worker | ServiceWorker, on: MessagePort | Worker | ServiceWorkerContainer, url: string) =>
        new Promise((r) => {
          on.onmessage = (e: MessageEvent) => r(e.data);
          port.postMessage(url);
        });
      const dedicated = new Worker('/ws.js');
      const nested = new Worker(URL.createObjectURL(new Blob([`const w = new Worker('${location.origin}/ws.js'); w.onmessage = (e) => postMessage(e.data); onmessage = (e) => w.postMessage(e.data);`])));
      const shared = new SharedWorker('/ws.js');
      await navigator.serviceWorker.register('/ws.js');
      const service = (await navigator.serviceWorker.ready).active!;
      navigator.serviceWorker.startMessages();
      const out = [
        await ask(dedicated, dedicated, `ws://${api}/dedicated`),
        await ask(nested, nested, `ws://${api}/nested`),
        await ask(shared.port, shared.port, `ws://${api}/shared`),
        await ask(service, navigator.serviceWorker, `ws://${api}/service`),
      ];
      window.open(`/opened?to=ws://${api}/window`);
      return out;
    }, api);
    expect(results).toEqual(['blocked', 'blocked', 'blocked', 'blocked']);
    const opened = await popup;
    await opened.waitForFunction(() => document.title === 'blocked');
    expect(reached).toEqual([]);
    await opened.close();
    await context().pages()[0]!.bringToFront();
    inner().page = context().pages()[0]!;
  });

  it('새 탭의 307 POST 와 browser_open 도 막힌다', async () => {
    await session.open('https://evil.example/');
    const popup = context().waitForEvent('page');
    await page().evaluate((to: string) => {
      const form = Object.assign(document.createElement('form'), { method: 'POST', target: '_blank', action: `/go?status=307&to=http://${to}/process/exec` });
      document.body.append(form);
      form.submit();
    }, api);
    const opened = await popup;
    await opened.waitForLoadState();
    await opened.close();
    await context().pages()[0]!.bringToFront();
    inner().page = context().pages()[0]!;
    await expect(session.open(`http://${api}/open`)).rejects.toThrow('ERR_BLOCKED_BY_CLIENT');
    // 오류 문서가 올라온 뒤에 다음 시험이 이동한다.
    await page().waitForURL(/^chrome-error:/);
    expect(reached).toEqual([]);
  });

  it('탐색 전 훅은 열기·클릭·리다이렉트의 최상위 요청을 보내기 전에 부르고, 거기서 넣은 쿠키가 그 요청에 실린다', async () => {
    const seen: string[] = [];
    session.vault.onBeforeNavigate(async (url) => {
      seen.push(url);
      if (new URL(url).hostname === 'member.example') {
        await session.vault.importLoginState({
          cookies: [{ name: 'sid', value: 'fake-restored', domain: 'member.example', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' }],
          origins: [{ origin: 'https://member.example', localStorage: [{ name: 'token', value: 'fake-restored-token' }] }],
        });
      }
    });
    cookies.length = 0;
    await session.open('https://door.example/go?to=https://member.example/cookie');
    expect(seen).toEqual(['https://door.example/go?to=https://member.example/cookie', 'https://member.example/cookie']);
    expect(cookies).toEqual(['sid=fake-restored']);
    expect(await page().evaluate(() => localStorage.getItem('token'))).toBe('fake-restored-token');
    expect(page().url()).toBe('https://member.example/cookie');

    seen.length = 0;
    await session.open('https://door.example/?to=https://other.example/cookie');
    const link = /link "이동"[^\n]*?\[ref=(\w+)\]/.exec((await session.read()).snapshot)![1];
    await session.click(link);
    await page().waitForURL('https://other.example/cookie');
    expect(seen).toEqual(['https://door.example/?to=https://other.example/cookie', 'https://other.example/cookie']);
    expect(asked.filter((host) => host.endsWith('.example'))).toEqual([]);
    session.vault.onBeforeNavigate(async () => {});
  });

  it('주어진 등록 도메인의 쿠키와 localStorage 만 내보낸다', async () => {
    await session.open('https://www.keep.example/set');
    await session.open('https://drop.example/set');
    const out = await session.vault.exportLoginState(['keep.example', 'none.example']);
    expect(out.map((o) => o.domain)).toEqual(['keep.example']);
    expect(out[0]!.state.cookies.map((c) => `${c.domain} ${c.name}=${c.value}`)).toEqual(['www.keep.example sid=fake-session']);
    expect(out[0]!.state.origins).toEqual([{ origin: 'https://www.keep.example', localStorage: [{ name: 'token', value: 'fake-token' }] }]);
  });

  it('감시가 없으면 로그인 상태를 넣지 않는다', async () => {
    const open = await BrowserSession.connect(chrome.cdpUrl);
    await expect(open.vault.importLoginState({ cookies: [], origins: [] })).rejects.toThrow('넣지 않는다');
    await open.close();
  });
});
