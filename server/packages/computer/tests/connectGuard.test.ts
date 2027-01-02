// MCP 연결 작업의 화면(명세 23 §6·§7): 돌아오는 주소는 내보내지 않고 잡고, 사설·내부 주소는 막는다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { BrowserSession } from '../src/browser.js';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';
import { html, redirect, startFakeWeb, type Route } from './fakeWeb.js';

const exe = findChromium();
const CALLBACK = 'https://pickle.example/v1/mcp/callback';
const back = (state: string) => `${CALLBACK}?code=fake-code&state=${state}`;

describe.skipIf(!exe)('연결 작업의 요청 감시 — 실제 Chromium', () => {
  let chrome: RunningChromium;
  let web: Awaited<ReturnType<typeof startFakeWeb>>;
  let session: BrowserSession;
  /** 가짜 사이트에 닿은 요청의 호스트와 경로. */
  const reached: string[] = [];
  const caught: Array<{ url: string; document: boolean }> = [];

  const route: Route = (req, res, u) => {
    reached.push(`${u.hostname}${u.pathname}`);
    if (u.pathname === '/authorize') return redirect(res, back(u.searchParams.get('state')!));
    if (u.pathname === '/meta') return html(res, `<meta http-equiv="refresh" content="0;url=${back('meta').replace('&', '&amp;')}">`);
    return html(res, `<a href="/next?session=fake-secret#part">다음</a><form method="post" action="${back('form')}"><button>보내기</button></form>`);
  };

  beforeAll(async () => {
    web = await startFakeWeb(route);
    chrome = await launchChromium(exe!, web.args);
    session = await BrowserSession.connect(chrome.cdpUrl, {
      bareUrls: true,
      actionTimeoutMs: 3000,
      guard: {
        deny: async (url) => new URL(url).hostname === 'internal.example',
        capture: (url, document) => {
          if (!url.startsWith(`${CALLBACK}?`)) return false;
          caught.push({ url, document });
          return true;
        },
      },
    });
  });
  afterAll(async () => {
    await session?.close();
    await chrome?.stop();
    await web?.stop();
  });

  const page = () => (session as unknown as { page: Page }).page;

  it('리다이렉트·meta refresh·form 으로 돌아오는 주소는 잡고 밖으로 내보내지 않으며, 화면과 방문 기록에 남지 않는다', async () => {
    await session.open('https://login.example/');
    for (const [state, go] of [
      ['redirect', () => page().evaluate(() => (location.href = '/authorize?state=redirect'))],
      ['meta', () => page().evaluate(() => (location.href = '/meta'))],
      ['form', () => page().goto('https://login.example/').then(() => page().click('button'))],
    ] as const) {
      const seen = page().waitForResponse((r) => r.url() === back(state));
      await go();
      expect((await seen).status()).toBe(204);
      expect(page().url()).not.toContain('code=');
    }
    expect(caught.map((c) => [new URL(c.url).searchParams.get('state'), c.document])).toEqual([
      ['redirect', true],
      ['meta', true],
      ['form', true],
    ]);
    expect(reached.filter((r) => r.startsWith('pickle.example'))).toEqual([]);
    expect((await session.read()).url).not.toContain('code=');
  });

  it('모델에게 주는 화면 주소와 링크에는 쿼리·조각이 없다', async () => {
    await session.open('https://login.example/?token=fake-secret');
    const read = await session.read();
    expect(read.url).toBe('https://login.example/');
    expect(read.snapshot).toContain('/url: /next');
    expect(read.snapshot).not.toContain('fake-secret');
  });

  it('사설·내부 주소는 화면 이동도 페이지의 요청도 막는다', async () => {
    await session.open('https://login.example/');
    const results = await page().evaluate(() =>
      Promise.all(['https://internal.example/x', '/next'].map((url) => fetch(url, { mode: 'no-cors' }).then(() => 'ok', () => 'blocked'))),
    );
    expect(results).toEqual(['blocked', 'ok']);
    await expect(session.open('https://internal.example/')).rejects.toThrow();
    expect(reached.filter((r) => r.startsWith('internal.example'))).toEqual([]);
  });
});
