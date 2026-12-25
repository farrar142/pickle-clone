import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserSession } from '../src/browser.js';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';
import { html, redirect, startFakeWeb, type Route } from './fakeWeb.js';

const exe = findChromium();
const PASSWORD = 'fake-password-000';

const PAGES: Record<string, string> = {
  '/login': `<form action="/done" method="get"><input name="userid"><input type="password" name="pw"><button>로그인</button></form>`,
  '/first': `<form action="/second"><label>이메일 <input type="email" name="email"></label><button>다음</button></form>`,
  '/second': `<form action="/done"><input type="password"><button type="submit">로그인</button></form>`,
  '/spa': `<div id="box"><input type="password" id="pw"><button type="button" onclick="box.innerHTML='<h1>내 계정</h1>'">로그인</button></div>`,
  '/otp': `<form><input autocomplete="one-time-code"><button>확인</button></form>`,
  '/sms': `<p>휴대전화로 보낸 인증번호를 입력하세요</p><form><input name="n"><button>확인</button></form>`,
  '/captcha': `<p>보안문자를 입력하세요</p><form><input type="password"><img alt="captcha"><button>로그인</button></form>`,
  '/shop': `<h1>가게</h1><p>값 12,000원</p><form><input type="text" name="q" placeholder="상품 검색"><button>검색</button></form>`,
  '/done': `<h1>내 계정</h1>`,
};

const route: Route = (_req, res, u) => (u.pathname === '/to-login' ? redirect(res, '/login') : html(res, PAGES[u.pathname] ?? '<p>없음</p>'));

describe.skipIf(!exe)('코드가 여는 확인 — 실제 Chromium', () => {
  let chrome: RunningChromium;
  let web: Awaited<ReturnType<typeof startFakeWeb>>;
  let session: BrowserSession;

  beforeAll(async () => {
    web = await startFakeWeb(route);
    chrome = await launchChromium(exe!, web.args);
    session = await BrowserSession.connect(chrome.cdpUrl);
  });
  afterAll(async () => {
    await session?.close();
    await chrome?.stop();
    await web?.stop();
  });

  const at = async (path: string) => {
    await session.probe.open(`https://shop.example${path}`);
    return session.probe.loginScreen();
  };

  it('로그인 화면의 칸을 잡아 채우고 넘어간다', async () => {
    const screen = await at('/to-login');
    expect(screen).toMatchObject({ kind: 'password', username: expect.any(String), submit: expect.any(String) });
    if (screen.kind !== 'password') return;
    await session.probe.typeUsername(screen.username!, 'fake-user');
    const held = await session.vault.hold({ refs: [screen.password], field: 'password', sites: ['shop.example'], allowPlain: false });
    await held.fill(PASSWORD);
    await held.dispose();
    await session.probe.submit({ button: screen.submit, field: screen.password });
    const read = await session.probe.read();
    expect(read.url).toContain('/done');
    expect(read.html).not.toContain(PASSWORD);
    expect(await session.probe.loginScreen()).toEqual({ kind: 'none' });
  });

  it('아이디를 먼저 받는 두 화면', async () => {
    const first = await at('/first');
    expect(first.kind).toBe('username');
    if (first.kind !== 'username') return;
    await session.probe.typeUsername(first.username, 'fake@shop.example');
    await session.probe.submit({ button: first.submit, field: first.username });
    expect((await session.probe.loginScreen()).kind).toBe('password');
  });

  it('주소가 그대로인 로그인도 칸이 사라지면 넘어간 것이다', async () => {
    const screen = await at('/spa');
    if (screen.kind !== 'password') throw new Error(screen.kind);
    await session.probe.submit({ button: screen.submit, field: screen.password });
    expect((await session.probe.loginScreen()).kind).toBe('none');
  });

  it('인증번호·캡차 화면은 묻는 화면이다', async () => {
    for (const path of ['/otp', '/sms', '/captcha']) expect(await at(path), path).toEqual({ kind: 'challenge' });
  });

  it('검색 칸이 있는 보통 페이지는 로그인 화면이 아니다', async () => {
    expect(await at('/shop')).toEqual({ kind: 'none' });
  });
});
