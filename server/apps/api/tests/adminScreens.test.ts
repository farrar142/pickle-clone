// 관리자 화면을 브라우저로 본다(명세 24 시나리오 13·14): 좁은 폭, 키보드만, 입력칸 이름, 읽는 자리, CSP 와 서버 밖 요청.
import { randomBytes } from 'node:crypto';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { artifacts, authIdentities, mfaSettings, partnerApplications, passwordCredentials, pickles, reports, reviewSubmissions, signupWaitlist, users } from '@pickle/db';
import { sealVerifiedNumber } from '@pickle/events';
import { findChromium, launchChromium, type RunningChromium } from '../../../packages/computer/tests/chromium.js';
import { loadConfig } from '../src/config.js';
import { MemoryMailSender } from '../src/mail/sender.js';
import { newTotpSecret, seal, totpAt, totpStep } from '../src/mfa/totp.js';
import { hashPassword } from '../src/password/passwords.js';
import { createHarness, TEST_ENV, type Harness } from './helpers.js';

const exe = findChromium();
const WIDTH = 390;
const EMAIL = `u${randomBytes(6).toString('hex')}@example.com`;
const PASSWORD = 'correct-horse-battery';
const NAME = '<script>alert(1)</script>';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const MAIL_ENV = { MAIL_PRESET: 'custom', MAIL_HOST: 'mail.test', MAIL_PORT: '25', MAIL_TLS: 'none', MAIL_FROM: 'pickle@pickle.test', MAIL_DAILY_CAP: '100000' };
/** 이름을 읽어 줄 수 없는 입력칸. */
const UNNAMED = `[...document.querySelectorAll('input:not([type=hidden]),select,textarea')].filter((el) => !el.labels.length && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby')).map((el) => el.outerHTML)`;

describe.skipIf(!exe)('관리자 화면 — 실제 Chromium 에서', () => {
  const mails = new MemoryMailSender();
  const admins = new Set<string>();
  /** CSP 를 어겼다는 브라우저의 말과, 같은 서버 밖으로 나간 요청. */
  const violations: string[] = [];
  const outside: string[] = [];
  let h: Harness;
  let chrome: RunningChromium;
  let browser: Browser;
  let page: Page;
  let base = '';
  let secret = '';
  let target = '';
  let report = '';

  async function seed(): Promise<void> {
    const person = async (values: Partial<typeof users.$inferInsert> = {}) => (await h.t.db.insert(users).values({ onboardingStep: 'done', ...values }).returning({ id: users.id }))[0]!.id;
    const admin = await person({ name: '관리자' });
    admins.add(admin);
    await h.t.db.insert(authIdentities).values({ userId: admin, provider: 'password', subject: EMAIL, email: EMAIL });
    await h.t.db.insert(passwordCredentials).values({ userId: admin, passwordHash: await hashPassword(PASSWORD) });
    secret = newTotpSecret();
    await h.t.db.insert(mfaSettings).values({ userId: admin, totpSecret: seal(h.config.sessionJwtSecret, admin, secret) });

    target = await person({ name: NAME });
    await h.t.db.insert(pickles).values({ userId: target, contactId: randomBytes(8).toString('hex') });
    const long = `https://shop.example.com/${'a'.repeat(120)}`;
    const [row] = await h.t.db.insert(reports).values({ userId: target, kind: 'chat', body: `${NAME} ${long}`, createdAt: new Date(h.clock.now) }).returning({ id: reports.id });
    report = row!.id;
    const objectKey = `users/${target}/screen`;
    await h.store.put(objectKey, PNG, 'image/png');
    await h.t.db.insert(artifacts).values({ userId: target, reportId: report, name: `${'화면'.repeat(30)}.png`, mime: 'image/png', size: PNG.length, objectKey, clientId: objectKey });
    const numberHash = randomBytes(32).toString('hex');
    await h.t.db.insert(signupWaitlist).values({ numberHash, record: sealVerifiedNumber({ secret: h.config.phonebookKey!, userId: numberHash, number: '01000000000' }), locale: 'ko', createdAt: new Date(h.clock.now) });
    await h.t.db.insert(reviewSubmissions).values({ userId: target, url: long });
    await h.t.db.insert(partnerApplications).values({ name: NAME, kind: 'gift', method: 'browser', url: long, description: long, contact: long });
  }

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
    process.env.PHONE_NUMBER_HASH_KEY = 'test-hash-key';
    const config = loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,password', ...MAIL_ENV, SMS_PROVIDER: 'stub' });
    h = await createHarness({ loginMethods: config.loginMethods, password: config.password, sms: config.sms, admins }, { mailSender: mails });
    await seed();
    base = await h.app.listen({ port: 0, host: '127.0.0.1' });
    chrome = await launchChromium(exe!);
    browser = await chromium.connectOverCDP(chrome.cdpUrl);
    const context = await browser.newContext({ viewport: { width: WIDTH, height: 844 }, locale: 'ko-KR' });
    page = await context.newPage();
    page.on('console', (m) => {
      if (m.text().includes('Content Security Policy')) violations.push(m.text());
    });
    page.on('request', (r) => {
      if (new URL(r.url()).origin !== base) outside.push(r.url());
    });
    // 브라우저의 첫 이동(렌더러·글꼴 준비)은 준비에서 치른다.
    await page.goto(`${base}/admin`);
  });
  afterAll(async () => {
    delete process.env.PHONE_NUMBER_HASH_KEY;
    await browser?.close().catch(() => {});
    await chrome?.stop();
    await h?.close();
    vi.restoreAllMocks();
  });

  const focused = async (at: Locator): Promise<boolean> => (await at.and(page.locator(':focus')).count()) === 1;

  /** Tab 만으로 그 자리에 간다. 닿은 곳에는 초점 테두리가 보여야 한다. */
  async function tabTo(to: Locator): Promise<void> {
    await to.waitFor();
    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press('Tab');
      if (!(await focused(to))) continue;
      expect(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'), String(to)).not.toBe('none');
      return;
    }
    throw new Error(`Tab 으로 닿지 않는다: ${String(to)}`);
  }

  /** 가로로 넘치지 않고 모든 입력칸에 이름이 있다. */
  async function fits(name: string): Promise<void> {
    expect(await page.evaluate('document.documentElement.scrollWidth'), name).toBeLessThanOrEqual(WIDTH);
    expect(await page.evaluate(UNNAMED), name).toEqual([]);
  }

  /** 결과는 읽는 자리에 나오고 초점이 거기로 간다. */
  async function announced(text: string): Promise<void> {
    const status = page.getByRole('status').filter({ hasText: text });
    await status.waitFor();
    expect(await focused(status), text).toBe(true);
  }

  const press = async (to: Locator) => {
    await tabTo(to);
    await page.keyboard.press('Enter');
  };
  const tab = (name: string) => page.getByRole('navigation').getByRole('link', { name });

  it('키보드만으로 로그인하고 2단계를 지난다', async () => {
    await fits('로그인');
    await tabTo(page.getByLabel('이메일'));
    await page.keyboard.type(EMAIL);
    await tabTo(page.getByLabel('비밀번호'));
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Enter');

    const code = page.getByLabel('확인 코드');
    await tabTo(code);
    await fits('메일 코드');
    const mailed = await vi.waitFor(() => /확인 코드: (\d{4}) (\d{4})/.exec(mails.sent.findLast((m) => m.to === EMAIL)!.text)!.slice(1).join(''));
    await page.keyboard.type(mailed);
    await page.keyboard.press('Enter');

    await tabTo(page.getByLabel('6자리 번호'));
    await fits('2단계');
    await page.keyboard.type(totpAt(secret, totpStep(h.clock.now)));
    await page.keyboard.press('Enter');
    await page.waitForURL(`${base}/admin/reports`);
  });

  it('키보드만으로 칸을 옮겨 한도를 저장하면 결과를 읽어 준다', async () => {
    await press(tab('한도'));
    await tabTo(page.getByRole('textbox', { name: '동시 통화', exact: true }));
    await page.keyboard.type('3');
    await page.keyboard.press('Enter');
    await announced('저장했어요');
    await fits('한도 저장 뒤');
  });

  it('키보드만으로 사용자를 찾아 정지하면 결과를 읽어 준다', async () => {
    await page.goto(`${base}/admin/limits`);
    await press(tab('사용자'));
    await tabTo(page.getByRole('searchbox', { name: '이름·피클 ID 찾기' }));
    await page.keyboard.type('alert');
    await page.keyboard.press('Enter');
    await announced('1명 찾음');
    await press(page.getByRole('link', { name: 'alert' }));
    await page.waitForURL(new RegExp(`/admin/users/${target}`));
    await tabTo(page.getByLabel('까닭(사용자에게 보여요)'));
    await page.keyboard.type('도배');
    await page.keyboard.press('Enter');
    await announced('정지했어요');
  });

  it('폭 390px 에서 다섯 칸과 상세가 넘치지 않고, 상세는 목록 아래다', async () => {
    for (const path of ['reports', 'users', 'approvals', 'phone', 'limits', `reports/${report}`, `users/${target}`]) {
      await page.goto(`${base}/admin/${path}`);
      await fits(path);
      // 사용자가 쓴 글은 글자로 보인다(시나리오 12).
      if (path.includes('/') || path === 'users' || path === 'reports') expect(await page.getByRole('main').innerText(), path).toContain('<script>');
      if (!path.includes('/')) continue;
      const [list, detail] = await Promise.all([page.locator('.two > :first-child').boundingBox(), page.locator('.two > :last-child').boundingBox()]);
      expect(detail!.y, path).toBeGreaterThanOrEqual(list!.y + list!.height);
    }
  });

  it('키보드만으로 로그아웃하면 다시 열리지 않는다', async () => {
    await page.goto(`${base}/admin/limits`);
    await press(page.getByRole('button', { name: '로그아웃' }));
    await page.waitForURL(`${base}/admin`);
    await page.goto(`${base}/admin/users/${target}`);
    expect(page.url()).toBe(`${base}/admin`);
  });

  it('지나온 모든 화면에 CSP 를 어긴 것과 서버 밖 요청이 없다', async () => {
    expect(violations).toEqual([]);
    expect(outside).toEqual([]);
    // 어기면 여기 잡힌다.
    const caught = page.waitForEvent('console', (m) => m.text().includes('Content Security Policy'));
    await page.evaluate(`document.body.appendChild(Object.assign(document.createElement('img'), { src: 'https://example.com/x.png' }))`);
    await caught;
  });
});
