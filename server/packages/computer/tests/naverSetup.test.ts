import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BrowserSession } from '../src/browser.js';
import { isNaverSecurityPage, type NaverSetupUrls } from '../src/naverSetup.js';
import { ComputerTools } from '../src/tools.js';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';
import { html, redirect, startFakeWeb, type Route } from './fakeWeb.js';

const exe = findChromium();
const urls: NaverSetupUrls = { mailSettingsUrl: 'https://mail.naver.com/v2/settings/smtp/imap', securityUrl: 'https://nid.naver.com/user2/help/myInfoV2?lang=ko_KR' };
// 누가 봐도 가짜인 값
const APP_PASSWORD = 'FAKE APPP WDZZ';

const site = { loggedIn: true, twoFactor: true, changed: false, saved: '', named: '', account: true };

const route: Route = (_req, res, u) => {
  if (u.pathname === '/go') return redirect(res, urls.securityUrl);
  if (u.pathname === '/save') {
    site.saved = u.searchParams.get('imap') ?? '';
    return html(res, '');
  }
  if (u.pathname === '/made') {
    site.named = u.searchParams.get('name') ?? '';
    return html(res, '');
  }
  if (!site.loggedIn) return html(res, '<label>아이디 <input></label><label>비밀번호 <input type="password"></label>');
  if (site.changed) return html(res, '<h1>새 설정 화면</h1>');
  if (u.hostname === 'mail.naver.com') {
    return html(
      res,
      `<p>other.person@naver.com 님이 보낸 메일</p>${site.account ? '<div aria-label="로그인한 계정">내 계정 fake.user@naver.com</div>' : ''}<fieldset><legend>IMAP/SMTP 설정</legend><label><input type="radio" name="imap" id="on"> 사용함</label><label><input type="radio" name="imap" checked> 사용 안 함</label></fieldset>
      <button onclick="fetch('/save?imap=' + on.checked).then(() => done.textContent = '저장했어요')">저장</button><p role="status" id="done"></p>`,
    );
  }
  return html(
    res,
    `<fieldset><legend>2단계 인증</legend><p>${site.twoFactor ? '사용 중' : '사용 안 함'}</p></fieldset>
    <fieldset><legend>애플리케이션 비밀번호</legend><input aria-label="이름" id="name"><button onclick="fetch('/made?name=' + name_.value).then(() => made.textContent = '${APP_PASSWORD}')">생성하기</button></fieldset>
    <output id="made" aria-label="생성된 비밀번호"></output><script>const name_ = document.getElementById('name');</script>`,
  );
};

describe('네이버 보안 설정 화면 판정', () => {
  it('퍼센트 인코딩한 주소도 같은 화면이다', () => {
    const encoded = ['https://nid.naver.com/user2%2Fhelp/myInfoV2', 'https://nid.naver.com/user2/h%65lp', 'https://nid.naver.com//user2//help', 'https://nid%2Enaver.com/USER2/%48ELP'];
    expect(encoded.filter((u) => !isNaverSecurityPage(u))).toEqual([]);
  });

  it.each(['browser_read', 'browser_screenshot'])('%s 중에 보안 설정 화면으로 옮겨 가면 원문을 남기지 않는다', async (tool) => {
    const kept: string[] = [];
    let url = 'https://fake.example/';
    const moving = async <T>(value: T): Promise<T> => ((url = urls.securityUrl), value);
    const browser = {
      info: async () => ({ url, title: '' }),
      read: () => moving({ url: 'https://fake.example/', title: '', snapshot: APP_PASSWORD, pendingFrames: 0, refused: false }),
      screenshot: () => moving(new TextEncoder().encode(APP_PASSWORD)),
      blank: async () => {},
      takeTabMoved: () => false,
      vault: { redact: async (t: string) => t },
    } as unknown as BrowserSession;
    const moved = new ComputerTools({ taskId: 'task-1', browser, guardNaverSecurity: true, outputs: { put: async () => (kept.push('put'), 'ref') }, fs: {} as never });
    const r = await moved.execute(tool, {}, { seq: 1 });
    expect(r).toMatchObject({ ok: false });
    expect(r.image).toBeUndefined();
    expect(r.text).not.toContain(APP_PASSWORD);
    expect(kept).toEqual([]);
  });
});

describe.skipIf(!exe)('네이버 메일 설정 스크립트 — 실제 Chromium 과 가짜 설정 페이지', () => {
  let chrome: RunningChromium;
  let web: Awaited<ReturnType<typeof startFakeWeb>>;
  let session: BrowserSession;
  let tools: ComputerTools;

  beforeAll(async () => {
    web = await startFakeWeb(route);
    chrome = await launchChromium(exe!, web.args);
    session = await BrowserSession.connect(chrome.cdpUrl, { actionTimeoutMs: 3000 });
    tools = new ComputerTools({ taskId: 'task-1', browser: session, guardNaverSecurity: true, outputs: { put: async () => 'ref' }, fs: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }), writeFile: async () => {}, readFile: async () => new Uint8Array() } });
  });
  beforeEach(() => void Object.assign(site, { loggedIn: true, twoFactor: true, changed: false, saved: '', named: '', account: true }));
  afterAll(async () => {
    await session?.close();
    await chrome?.stop();
    await web?.stop();
  });

  it('IMAP 을 켜고 2단계 인증을 확인한 뒤 앱 비밀번호를 만들고 화면을 닫는다', async () => {
    const script = session.setup(urls);
    expect(await script.enableMail()).toEqual({ email: 'fake.user@naver.com' });
    // 계정 자리가 없으면 본문의 다른 주소를 집지 않는다.
    site.account = false;
    expect(await script.enableMail()).toEqual({ email: null });
    site.account = true;
    expect(site.saved).toBe('true');
    expect(await script.twoFactor()).toBe('on');
    const named: string[] = [];
    expect(await script.createAppPassword('Pickle', async () => void named.push(site.named))).toEqual({ password: APP_PASSWORD.replaceAll(' ', '') });
    // 누르기 전에 알린다.
    expect(named).toEqual(['']);
    expect(site.named).toBe('Pickle');
    await script.leave();
    expect((await session.info()).url).toBe('about:blank');
  });

  it('로그인 화면이면 사용자의 차례, 2단계 인증이 꺼져 있으면 off, 화면이 다르면 mismatch', async () => {
    const script = session.setup(urls);
    site.loggedIn = false;
    expect(await script.enableMail()).toBe('needs_user');
    expect(await script.createAppPassword('Pickle', async () => {})).toBe('needs_user');
    site.loggedIn = true;
    site.twoFactor = false;
    expect(await script.twoFactor()).toBe('off');
    site.changed = true;
    expect(await session.setup(urls).twoFactor()).toBe('mismatch');
  }, 40_000);

  it('모델의 브라우저 도구는 설정 화면을 열지도 읽지도 않는다', async () => {
    const opened = await tools.execute('browser_open', { url: urls.securityUrl }, { seq: 1 });
    expect(opened.text).toContain('설정 맡기기');
    const moved = await tools.execute('browser_open', { url: 'https://fake.example/go' }, { seq: 2 });
    expect(moved.text).toContain('설정 맡기기');
    expect((await session.info()).url).toBe('about:blank');
    // 사람이 화면을 연 채로 넘겨도 읽지 않는다.
    await session.open(urls.securityUrl);
    const read = await tools.execute('browser_read', {}, { seq: 3 });
    expect(read.text).toContain('설정 맡기기');
    expect(read.text).not.toContain('애플리케이션 비밀번호</');
    expect(read.text).not.toContain('2단계 인증');
  });

  it('애플리케이션 비밀번호 화면만 가린다', () => {
    expect([urls.securityUrl, 'https://nid.naver.com./mobile/user2/help/myInfoV2'].map(isNaverSecurityPage)).toEqual([true, true]);
    expect([urls.mailSettingsUrl, 'https://nid.naver.com/nidlogin.login', 'https://search.naver.com/user2/help', 'not a url'].map(isNaverSecurityPage)).toEqual([false, false, false, false]);
  });
});
