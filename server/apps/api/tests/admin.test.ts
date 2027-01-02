// 관리자 화면의 열림과 로그인·세션(명세 24).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryStore } from '@pickle/storage';
import { localize } from '@pickle/protocol';
import { adminActions, adminSessions, authFlows, authIdentities, authTickets, devices, invites, mfaSettings, passwordCredentials, reports, sessions, trustedDevices, users } from '@pickle/db';
import { recordAdminAction } from '../src/admin/actions.js';
import { moreList, shownOf } from '../src/admin/list.js';
import { registerAdminRoutes } from '../src/admin/routes.js';
import type { AdminTab } from '../src/admin/tab.js';
import type { AppContext } from '../src/app.js';
import { html } from '../src/html.js';
import { loadConfig } from '../src/config.js';
import { MailService } from '../src/mail/service.js';
import { MemoryMailSender } from '../src/mail/sender.js';
import { runAccount } from '../src/password/account.js';
import { newRecoveryCodes } from '../src/password/codes.js';
import { AuthLimits, MINUTE } from '../src/password/limits.js';
import { cutSignIns, setPasswordHash } from '../src/password/cut.js';
import { hashPassword } from '../src/password/passwords.js';
import { limitPasswordIp } from '../src/password/routes.js';
import { Browser as AdminBrowser, newIp } from './adminBrowser.js';
import { appPair, bearer, createHarness, login, newSession, TEST_ENV, type Harness } from './helpers.js';
import type { CodeSpec } from './fakeIdp.js';

const MAIL_ENV = { MAIL_PRESET: 'custom', MAIL_HOST: 'mail.test', MAIL_PORT: '25', MAIL_TLS: 'none', MAIL_FROM: 'pickle@pickle.test', MAIL_DAILY_CAP: '100000' };
const config = loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,password', ...MAIL_ENV });
const PASSWORD = 'correct-horse-battery';
const FAILED = '로그인하지 못했어요. 다시 해 주세요';
const DENIED = '들어갈 수 없는 계정이에요';

const sender = new MemoryMailSender();
/** 시험이 계정을 넣고 뺀다. 설정을 바꿔 다시 띄운 것과 같다. */
const admins = new Set<string>();
let h: Harness;
let off: Harness;
let passwordHash: string;

beforeAll(async () => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  h = await createHarness({ loginMethods: config.loginMethods, password: config.password, accountDeletion: true, admins }, { mailSender: sender, deletionLedger: new MemoryStore() });
  off = await createHarness({ loginMethods: config.loginMethods, password: config.password }, { mailSender: sender });
  passwordHash = await hashPassword(PASSWORD);
});
afterAll(async () => {
  await h.close();
  await off.close();
  vi.restoreAllMocks();
});

/** Redis 는 시험 파일과 실행 사이에 남는다: 주소를 새로 만든다. */
const newEmail = () => `u${randomBytes(6).toString('hex')}@example.com`;
class Browser extends AdminBrowser {
  constructor(app: () => Harness['app'] = () => h.app) {
    super(app);
  }
}

async function account(o: { admin?: boolean; email?: string; name?: string } = {}): Promise<{ id: string; email: string }> {
  const email = o.email ?? newEmail();
  const [user] = await h.t.db.insert(users).values({ onboardingStep: 'done', name: o.name ?? null }).returning({ id: users.id });
  const id = user!.id;
  await h.t.db.insert(authIdentities).values({ userId: id, provider: 'password', subject: email, email });
  await h.t.db.insert(passwordCredentials).values({ userId: id, passwordHash });
  if (o.admin !== false) admins.add(id);
  return { id, email };
}

async function oidcAccount(o: { admin?: boolean } = {}): Promise<{ id: string; sub: string }> {
  const sub = `admin-${randomUUID()}`;
  const [user] = await h.t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id });
  await h.t.db.insert(authIdentities).values({ userId: user!.id, provider: 'oidc', subject: sub, email: `${sub}@example.com` });
  if (o.admin !== false) admins.add(user!.id);
  return { id: user!.id, sub };
}

const codeTo = async (to: string) => {
  await new Promise((r) => setImmediate(r));
  const mail = sender.sent.filter((m) => m.to === to).at(-1);
  return /확인 코드: (\d{4}) (\d{4})/.exec(mail!.text)!.slice(1).join('');
};
const lastMail = (to: string) => sender.sent.filter((m) => m.to === to).at(-1)!;
const mailCount = async (to: string) => {
  await new Promise((r) => setImmediate(r));
  return sender.sent.filter((m) => m.to === to).length;
};

/** 비밀번호를 넣고 코드 화면까지. */
async function toCode(browser: Browser, email: string, password = PASSWORD) {
  const res = await browser.post('/admin/login/password', { email, password });
  const url = new URL(res.headers.location as string, 'https://pickle.test');
  return { res, url, flow: url.searchParams.get('flow')! };
}

async function signInByPassword(browser: Browser, email: string) {
  const { flow } = await toCode(browser, email);
  return browser.post('/admin/login/code', { flow, code: await codeTo(email) });
}

/** 관리자 로그인 시작에서 발급자를 거쳐 callback 까지. */
async function signInByOidc(browser: Browser, sub: string, o: { tamper?: Partial<CodeSpec>; before?: () => void | Promise<void>; query?: (code: string, state: string) => string; callbackAs?: Browser } = {}) {
  const start = await browser.post('/admin/login/oidc', { provider: 'google' });
  const loc = new URL(start.headers.location as string);
  const authorize = new URL(decodeURIComponent(loc.searchParams.get('next')!), 'http://x');
  const state = authorize.searchParams.get('state')!;
  const code = h.idp.issueCode({ sub, nonce: authorize.searchParams.get('nonce')!, challenge: authorize.searchParams.get('code_challenge')!, ...o.tamper });
  await o.before?.();
  return (o.callbackAs ?? browser).get(`/auth/callback?${o.query?.(code, state) ?? `code=${code}&state=${state}`}`);
}

/** 그 브라우저 값 쿠키를 이미 가진 브라우저. */
function withBrowserCookie(value: string): Browser {
  const browser = new Browser();
  browser.jar.set('__Host-pickle_admin_browser', value);
  return browser;
}

const entered = async (browser: Browser) => (await browser.get('/admin/reports')).statusCode === 200;

/** 관리자 로그인이 건드리면 안 되는 표. */
const appTables = async () => ({
  users: await h.t.db.select({ id: users.id }).from(users).orderBy(users.id),
  identities: await h.t.db.select().from(authIdentities).orderBy(authIdentities.userId),
  invites: await h.t.db.select().from(invites),
  devices: await h.t.db.select().from(devices),
  sessions: await h.t.db.select().from(sessions),
  trusted: await h.t.db.select().from(trustedDevices),
  tickets: await h.t.db.select().from(authTickets),
});

describe('열리는 조건', () => {
  it('ADMIN_USERS 가 없으면 /admin 아래가 모두 404 이고 업체 신청과 직원 열람 고지가 꺼진다', async () => {
    const browser = new Browser(() => off.app);
    for (const url of ['/admin', '/admin/', '/admin/reports', '/admin/admin.css', '/partners/apply']) expect((await browser.get(url)).statusCode, url).toBe(404);
    for (const url of ['/admin/login/password', '/admin/login/oidc', '/admin/logout']) expect((await browser.post(url)).statusCode, url).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: '/partners/apply' })).statusCode).toBe(200);
  });

  it('앱의 직원 열람 고지는 ADMIN_USERS 가 있을 때 켠다', async () => {
    const told = async (on: Harness) => (await on.app.inject({ method: 'GET', url: '/v1/privacy', headers: bearer(await newSession(on)) })).json().staffAccess;
    expect([await told(h), await told(off)]).toEqual([true, false]);
  });

  it('옛 직원 길은 없다', async () => {
    for (const url of ['/staff', '/staff/partners']) expect((await h.app.inject({ method: 'GET', url })).statusCode, url).toBe(404);
  });

  it('로그인 화면에는 서버에 켠 방법만 보이고, 끈 방법의 길은 없다', async () => {
    const onlyOn = async (o: Pick<AppContext['config'], 'oidc' | 'password'>) => {
      const app = Fastify();
      registerAdminRoutes(app, { db: h.t.db, config: { ...h.config, ...o, admins }, now: () => h.clock.now } as unknown as AppContext);
      const browser = new Browser(() => app as unknown as Harness['app']);
      const page = (await browser.get('/admin')).body;
      const closed = (await browser.post(o.password ? '/admin/login/oidc' : '/admin/login/password')).statusCode;
      await app.close();
      return [page.includes('Google로 계속하기'), page.includes('name="password"'), closed];
    };
    expect(await onlyOn({ oidc: h.config.oidc, password: null })).toEqual([true, false, 404]);
    expect(await onlyOn({ oidc: [], password: config.password })).toEqual([false, true, 404]);
  });

  it('ADMIN_USERS 를 읽고, 꼴이 틀리거나 들어올 로그인이 없으면 뜨지 않는다', () => {
    const id = '11111111-2222-3333-4444-555555555555';
    expect(loadConfig(TEST_ENV).admins).toBeUndefined();
    expect(loadConfig({ ...TEST_ENV, ADMIN_USERS: ' ' }).admins).toBeUndefined();
    expect([...loadConfig({ ...TEST_ENV, ADMIN_USERS: ` ${id.toUpperCase()}, ` }).admins!]).toEqual([id]);
    expect(() => loadConfig({ ...TEST_ENV, ADMIN_USERS: `${id},admin@example.com` })).toThrow('ADMIN_USERS');
    const phoneOnly = { ...TEST_ENV, LOGIN_METHODS: 'phone', SMS_PROVIDER: 'stub', SMS_STUB_ALLOW: '1', PUBLIC_BASE_URL: 'https://pickle.test' };
    expect(() => loadConfig({ ...phoneOnly, ADMIN_USERS: id })).toThrow('모두 꺼져');
  });

  it('남은 STAFF_ACCESS_KEYS 는 값 없이 알린다', () => {
    const warn = vi.mocked(console.warn);
    warn.mockClear();
    loadConfig({ ...TEST_ENV, STAFF_ACCESS_KEYS: 'someone:0123456789abcdef' });
    const said = warn.mock.calls.flat().join(' ');
    expect(said).toContain('ADMIN_USERS');
    expect(said).not.toContain('0123456789abcdef');
  });
});

describe('비밀번호 로그인', () => {
  it('메일 코드를 넣어야 들어가고, 앱의 계정·기기·세션은 그대로다', async () => {
    const me = await account();
    const before = await appTables();
    const browser = new Browser();
    expect((await browser.get('/admin')).body).toContain('name="password"');
    const { res, url, flow } = await toCode(browser, me.email);
    expect(res.statusCode).toBe(303);
    expect(await entered(browser)).toBe(false);
    const screen = await browser.get(url.pathname + url.search);
    expect(screen.body).toContain('확인 코드를 입력해 주세요');
    expect(screen.body).toContain(`${me.email}로 코드를 보냈어요.`);

    const wrong = await browser.post('/admin/login/code', { flow, code: '00000000' });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.body).toContain('코드를 확인해 주세요.');
    expect(await entered(browser)).toBe(false);

    const code = await codeTo(me.email);
    expect(lastMail(me.email).text).toBe(`확인 코드: ${code.slice(0, 4)} ${code.slice(4)}\n\n10분 안에 관리자 화면에 넣어 주세요. 요청한 적이 없다면 이 메일은 무시해 주세요.`);
    for (const locale of ['en', 'ja', 'zh-Hant', 'tr'] as const) expect(localize(locale, lastMail(me.email).text)).not.toMatch(/[가-힣]/);
    const done = await browser.post('/admin/login/code', { flow, code: `${code.slice(0, 4)} ${code.slice(4)}` });
    expect(done.headers.location).toBe('/admin/reports');
    expect(await entered(browser)).toBe(true);
    expect((await browser.get('/admin')).headers.location).toBe('/admin/reports');
    expect(await appTables()).toEqual(before);
    // 「새 기기」 알림은 보내지 않는다.
    expect(await mailCount(me.email)).toBe(1);

    // 코드는 한 번만 쓴다.
    const again = new Browser();
    again.jar.set('__Host-pickle_admin_browser', browser.jar.get('__Host-pickle_admin_browser')!);
    expect((await again.post('/admin/login/code', { flow, code })).headers.location).toBe('/admin?error=failed');
  });

  it('틀린 비밀번호와 없는 주소는 앱과 같은 말이다', async () => {
    const me = await account();
    for (const email of [me.email, newEmail()]) {
      const res = await new Browser().post('/admin/login/password', { email, password: 'wrong-password' });
      expect(res.statusCode).toBe(401);
      expect(res.body).toContain('이메일이나 비밀번호를 확인해 주세요.');
    }
  });

  it('관리자가 아니거나 정지·삭제·삭제 중인 계정은 들어갈 수 없고 코드도 가지 않는다', async () => {
    const other = await account({ admin: false });
    const suspended = await account();
    const deleted = await account();
    const deleting = await account();
    await h.t.db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, suspended.id));
    await h.t.db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, deleted.id));
    await h.t.db.update(users).set({ deletingAt: new Date() }).where(eq(users.id, deleting.id));
    for (const who of [other, suspended, deleted, deleting]) {
      const browser = new Browser();
      const res = await browser.post('/admin/login/password', { email: who.email, password: PASSWORD });
      expect(res.headers.location).toBe('/admin?error=denied');
      expect((await browser.get('/admin?error=denied')).body).toContain(DENIED);
      expect(await mailCount(who.email)).toBe(0);
      expect(await entered(browser)).toBe(false);
    }
  });

  it('2단계 인증을 켠 계정에는 코드를 넣기 전에 세션이 생기지 않는다', async () => {
    const me = await account();
    await h.t.db.insert(mfaSettings).values({ userId: me.id, totpSecret: 'secret' });
    const browser = new Browser();
    expect((await signInByPassword(browser, me.email)).headers.location).toMatch(/^\/admin\/mfa\?flow=/);
    expect(await h.t.db.select().from(adminSessions).where(eq(adminSessions.userId, me.id))).toEqual([]);
  });

  it('코드를 받는 사이에 비밀번호가 바뀌면 들어가지 않는다', async () => {
    const me = await account();
    const browser = new Browser();
    const { flow } = await toCode(browser, me.email);
    const code = await codeTo(me.email);
    await h.t.db.transaction(async (tx) => {
      await setPasswordHash(tx, me.id, await hashPassword('another-horse-battery'), new Date(h.clock.now));
      await cutSignIns(tx, me.id, new Date(h.clock.now));
    });
    expect((await browser.post('/admin/login/code', { flow, code })).headers.location).toBe('/admin?error=failed');
    expect(await entered(browser)).toBe(false);
  });

  it('코드는 10분이 지나면 끝나고 다섯 번까지만 넣는다', async () => {
    const late = await account();
    const browser = new Browser();
    const { flow } = await toCode(browser, late.email);
    const code = await codeTo(late.email);
    h.clock.now += 10 * 60_000;
    expect((await browser.post('/admin/login/code', { flow, code })).headers.location).toBe('/admin?error=failed');

    const many = await account();
    const other = new Browser();
    const second = await toCode(other, many.email);
    for (let i = 0; i < 5; i += 1) await other.post('/admin/login/code', { flow: second.flow, code: '00000000' });
    const sixth = await other.post('/admin/login/code', { flow: second.flow, code: await codeTo(many.email) });
    expect(sixth.body).toContain('코드를 확인해 주세요.');
    expect(await entered(other)).toBe(false);
  });

  it('시작한 브라우저만 코드를 넣는다', async () => {
    const me = await account();
    const { flow, url } = await toCode(new Browser(), me.email);
    const stranger = new Browser();
    expect((await stranger.get(url.pathname + url.search)).headers.location).toBe('/admin?error=failed');
    expect((await stranger.post('/admin/login/code', { flow, code: await codeTo(me.email) })).headers.location).toBe('/admin?error=failed');
  });

  it('앱과 관리자의 코드는 서로 통하지 않고, 관리자가 다시 받아도 앱의 코드는 산다', async () => {
    const me = await account();
    const device = { id: randomUUID(), model: 'Pixel', appVersion: '1.0' };
    const app = async (path: string, payload: object) => (await h.app.inject({ method: 'POST', url: `/v1/auth/password/${path}`, payload, remoteAddress: newIp() })).json() as { flowId: string; accessToken?: string; error?: { code: string } };
    const started = await app('login', { email: me.email, password: PASSWORD, device });
    const appCode = await codeTo(me.email);
    expect(lastMail(me.email).text).toContain('10분 안에 앱에 넣어 주세요');
    h.clock.now += 61_000;
    // 앱의 기기 id 와 브라우저 값이 같아도 용도가 다르면 통하지 않는다.
    const browser = withBrowserCookie(device.id);
    const { flow } = await toCode(browser, me.email);
    const adminCode = await codeTo(me.email);
    expect(adminCode).not.toBe(appCode);

    expect((await browser.post('/admin/login/code', { flow: started.flowId, code: appCode })).headers.location).toBe('/admin?error=failed');
    expect((await browser.post('/admin/login/code', { flow, code: appCode })).body).toContain('코드를 확인해 주세요.');
    expect((await app('login/verify', { flowId: flow, code: adminCode, device })).error?.code).toBe('code_invalid');
    expect((await app('login/verify', { flowId: started.flowId, code: adminCode, device })).error?.code).toBe('code_invalid');
    expect((await app('login/verify', { flowId: started.flowId, code: appCode, device })).accessToken).toBeTruthy();
    expect((await browser.post('/admin/login/code', { flow, code: adminCode })).headers.location).toBe('/admin/reports');
  });

  it('메일을 보낼 수 없으면 복구 코드만 받고, 복구 코드는 한 번만 쓴다', async () => {
    const me = await account();
    const [recovery] = await newRecoveryCodes(h.t.db, me.id);
    const down = vi.spyOn(MailService.prototype, 'healthy', 'get').mockReturnValue(false);
    try {
      const browser = new Browser();
      const { url, flow } = await toCode(browser, me.email);
      expect(url.searchParams.get('mail')).toBe('0');
      const screen = await browser.get(url.pathname + url.search);
      expect(screen.body).toContain('지금은 메일을 보낼 수 없어요.');
      expect(screen.body).toContain('name="recoveryCode"');
      expect(screen.body).not.toContain('name="code"');
      expect((await browser.post('/admin/login/code', { flow, recoveryCode: 'wrong' })).body).toContain('코드를 확인해 주세요.');
      expect((await browser.post('/admin/login/code', { flow, recoveryCode: recovery! })).headers.location).toBe('/admin/reports');

      const again = new Browser();
      const next = await toCode(again, me.email);
      expect((await again.post('/admin/login/code', { flow: next.flow, recoveryCode: recovery! })).statusCode).toBe(400);
      expect(await entered(again)).toBe(false);
    } finally {
      down.mockRestore();
    }
    expect(await mailCount(me.email)).toBe(0);
  });

  it('시도 횟수는 앱의 로그인과 함께 센다', async () => {
    const me = await account();
    const browser = new Browser();
    for (let i = 0; i < 10; i += 1) await browser.post('/admin/login/password', { email: me.email, password: 'wrong-password' });
    const blocked = await browser.post('/admin/login/password', { email: me.email, password: PASSWORD });
    expect(blocked.statusCode).toBe(429);
    const app = await h.app.inject({ method: 'POST', url: '/v1/auth/password/login', remoteAddress: browser.ip, payload: { email: me.email, password: PASSWORD, device: { id: randomUUID(), model: 'Pixel', appVersion: '1.0' } } });
    expect(app.statusCode).toBe(429);
  });

  /** 앱과 함께 세는 한도를 미리 채운다. */
  const filled = async (times: number, count: (limits: AuthLimits) => Promise<unknown>) => {
    const limits = new AuthLimits(h.redis, () => h.clock.now);
    for (let i = 0; i < times; i += 1) await count(limits);
  };

  it('비밀번호 시도는 IP 마다 15분에 100번까지다', async () => {
    const me = await account();
    const browser = new Browser();
    await filled(100, (limits) => limitPasswordIp(limits, browser.ip));
    const blocked = await browser.post('/admin/login/password', { email: me.email, password: PASSWORD });
    expect([blocked.statusCode, !!blocked.headers['retry-after']]).toEqual([429, true]);
    expect(await mailCount(me.email)).toBe(0);
  });

  it('코드 입력은 IP 마다 10분에 60번까지다', async () => {
    const me = await account();
    const browser = new Browser();
    const { flow } = await toCode(browser, me.email);
    await filled(60, (limits) => limits.check('code-ip', browser.ip, 60, 10 * MINUTE));
    const blocked = await browser.post('/admin/login/code', { flow, code: await codeTo(me.email) });
    expect([blocked.statusCode, !!blocked.headers['retry-after']]).toEqual([429, true]);
    expect(await entered(browser)).toBe(false);
  });

  it('복구 코드 시도는 하루 10번까지다', async () => {
    const me = await account();
    const [recovery] = await newRecoveryCodes(h.t.db, me.id);
    const browser = new Browser();
    const { flow } = await toCode(browser, me.email);
    await filled(10, (limits) => limits.checkAddressDay('recovery-day', me.email, browser.ip, 10));
    const blocked = await browser.post('/admin/login/code', { flow, recoveryCode: recovery! });
    expect([blocked.statusCode, !!blocked.headers['retry-after']]).toEqual([429, true]);
    expect(await entered(browser)).toBe(false);
  });
});

describe('외부 로그인', () => {
  it('관리자 계정은 들어가고, 앱의 계정·초대·티켓은 그대로다', async () => {
    const me = await oidcAccount();
    const before = await appTables();
    const browser = new Browser();
    expect((await browser.get('/admin')).body).toContain('Google로 계속하기');
    let answer = '';
    const cb = await signInByOidc(browser, me.sub, { query: (code, state) => (answer = `code=${code}&state=${state}`) });
    expect(cb.headers.location).toBe('/admin/reports');
    expect(await entered(browser)).toBe(true);
    // 흐름은 한 번만 쓴다: 같은 callback 을 다시 열면 기록이 없다.
    expect((await browser.get(`/auth/callback?${answer}`)).headers.location).toBe('https://pickle.test/app/ticket?error=state_expired');
    expect(await appTables()).toEqual(before);
  });

  it('계정이 없는 사람과 관리자가 아닌 계정은 들어갈 수 없고 계정이 생기지 않는다', async () => {
    const other = await oidcAccount({ admin: false });
    const before = await appTables();
    for (const sub of [`nobody-${randomUUID()}`, other.sub]) {
      const browser = new Browser();
      expect((await signInByOidc(browser, sub)).headers.location).toBe('/admin?error=denied');
      expect(await entered(browser)).toBe(false);
    }
    expect(await appTables()).toEqual(before);
  });

  it('취소·발급자 오류·만료·다른 브라우저는 로그인 화면에 실패로 보인다', async () => {
    const me = await oidcAccount();
    const cases: Array<[string, Parameters<typeof signInByOidc>[2]]> = [
      ['취소', { query: (_code, state) => `error=access_denied&state=${state}` }],
      ['발급자 오류', { tamper: { nonce: 'another' } }],
      ['만료', { before: () => void (h.clock.now += h.config.authFlowTtlSeconds * 1000) }],
      ['다른 브라우저', { callbackAs: new Browser() }],
      // 쿠키를 가진 다른 브라우저: 값이 시작한 것과 다르다.
      ['다른 값의 브라우저', { callbackAs: withBrowserCookie(randomUUID()) }],
    ];
    for (const [name, o] of cases) {
      const browser = new Browser();
      const cb = await signInByOidc(browser, me.sub, o);
      expect(cb.headers.location, name).toBe('/admin?error=failed');
      expect(await entered(browser), name).toBe(false);
    }
    expect((await new Browser().get('/admin?error=failed')).body).toContain(FAILED);
  });

  it('흐름 기록을 찾지 못한 callback 은 앱 쪽으로 간다', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/auth/callback?code=x&state=unknown' });
    expect(res.headers.location).toBe('https://pickle.test/app/ticket?error=state_expired');
  });

  it('앱의 로그인 흐름은 관리자 세션을 만들지 않는다', async () => {
    const me = await oidcAccount();
    const count = async () => (await h.t.db.select().from(adminSessions)).length;
    const before = await count();
    const r = await login(h, { challenge: appPair().challenge, sub: me.sub });
    expect(r.ticket).toBeTruthy();
    expect(await count()).toBe(before);
    expect(await h.t.db.select().from(authFlows).where(eq(authFlows.state, r.state))).toEqual([]);
  });

  it('시작 횟수는 앱의 외부 로그인과 함께 센다', async () => {
    const browser = new Browser();
    for (let i = 0; i < 60; i += 1) await browser.post('/admin/login/oidc', { provider: 'google' });
    const blocked = await browser.post('/admin/login/oidc', { provider: 'google' });
    expect(blocked.statusCode).toBe(429);
    const app = await h.app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${appPair().challenge}`, remoteAddress: browser.ip });
    expect(app.statusCode).toBe(429);
  });
});

const signedInAdmin = async () => {
  const me = await account();
  const browser = new Browser();
  const done = await signInByPassword(browser, me.email);
  return { ...me, browser, done };
};

describe('세션', () => {
  it('HttpOnly·Secure·SameSite=Lax 쿠키이고 서버에는 해시만 남으며 12시간 뒤 끝난다', async () => {
    const { id, browser, done } = await signedInAdmin();
    const cookie = [done.headers['set-cookie']].flat().find((c) => c!.startsWith('__Host-pickle_admin='))!;
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=43200']) expect(cookie.split('; ')).toContain(attr);
    const token = browser.jar.get('__Host-pickle_admin')!;
    const rows = await h.t.db.select().from(adminSessions).where(eq(adminSessions.userId, id));
    expect(rows.map((r) => r.tokenHash)).toEqual([createHash('sha256').update(token).digest('hex')]);
    h.clock.now += 12 * 60 * 60_000 - 1;
    expect(await entered(browser)).toBe(true);
    h.clock.now += 1;
    expect(await entered(browser)).toBe(false);
  });

  it('요청마다 ADMIN_USERS 와 계정 상태를 다시 본다', async () => {
    const removed = await signedInAdmin();
    admins.delete(removed.id);
    expect((await removed.browser.get('/admin/reports')).headers.location).toBe('/admin');
    expect((await removed.browser.get('/admin')).body).toContain('name="password"');
    for (const column of ['suspendedAt', 'deletedAt', 'deletingAt'] as const) {
      const me = await signedInAdmin();
      await h.t.db.update(users).set({ [column]: new Date() }).where(eq(users.id, me.id));
      expect(await entered(me.browser), column).toBe(false);
    }
  });

  it('로그아웃하면 서버 쪽 세션도 지운다', async () => {
    const me = await signedInAdmin();
    const token = me.browser.jar.get('__Host-pickle_admin')!;
    expect((await me.browser.post('/admin/logout')).headers.location).toBe('/admin');
    expect(me.browser.jar.has('__Host-pickle_admin')).toBe(false);
    expect(await h.t.db.select().from(adminSessions).where(eq(adminSessions.userId, me.id))).toEqual([]);
    me.browser.jar.set('__Host-pickle_admin', token);
    expect(await entered(me.browser)).toBe(false);
  });

  it('다른 사이트에서 왔거나 어디서 왔는지 모르는 POST 는 403 이다', async () => {
    const me = await signedInAdmin();
    const refused: Record<string, string>[] = [
      {},
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': 'none' },
      { origin: 'https://evil.example.com', host: 'pickle.test' },
      { origin: 'null' },
    ];
    for (const headers of refused) {
      for (const url of ['/admin/logout', '/admin/login/password', '/admin/login/code', '/admin/login/oidc', '/admin/nothing']) {
        expect((await me.browser.post(url, {}, headers)).statusCode, `${url} ${JSON.stringify(headers)}`).toBe(403);
      }
    }
    expect(await entered(me.browser)).toBe(true);
    // `Sec-Fetch-Site` 를 보내지 않는 브라우저는 Origin 으로 본다.
    expect((await me.browser.post('/admin/logout', {}, { origin: 'https://pickle.test' })).statusCode).toBe(303);
  });

  it('응답은 저장되지 않고 끼워 넣을 수 없으며 같은 서버의 것만 읽는다', async () => {
    const me = await signedInAdmin();
    for (const url of ['/admin', '/admin/reports', '/admin/users', '/admin/admin.css', '/admin/nothing']) {
      const res = await (url === '/admin' ? new Browser() : me.browser).get(url);
      expect(res.headers['cache-control'], url).toBe('no-store');
      const csp = String(res.headers['content-security-policy']);
      for (const rule of ["default-src 'none'", "img-src 'self'", "media-src 'self'", "script-src 'self'", "style-src 'self'", "frame-ancestors 'none'"]) expect(csp, url).toContain(rule);
      expect(res.body, url).not.toMatch(/<style| style=|<script(?![^>]* src=)/);
    }
  });
});

describe('앱이 계정의 다른 로그인을 끊을 때', () => {
  const NEXT = 'another-horse-battery';
  const device = () => ({ id: randomUUID(), model: 'Pixel', appVersion: '1.0' });
  const api = (method: 'POST' | 'DELETE', url: string, payload: object, headers: Record<string, string> = {}) =>
    h.app.inject({ method, url, payload, headers, remoteAddress: newIp() });

  /** 처음 쓰는 기기의 비밀번호 로그인(메일 코드까지). */
  async function appSignIn(email: string) {
    const dev = device();
    const started = await api('POST', '/v1/auth/password/login', { email, password: PASSWORD, device: dev });
    return (await api('POST', '/v1/auth/password/login/verify', { flowId: started.json().flowId, code: await codeTo(email), device: dev })).json() as { accessToken: string };
  }

  const paths: [string, (me: { id: string; email: string }) => Promise<void>][] = [
    ['비밀번호 재설정', async (me) => {
      const [recovery] = await newRecoveryCodes(h.t.db, me.id);
      expect((await api('POST', '/v1/auth/password/reset/complete', { email: me.email, password: NEXT, recoveryCode: recovery, device: device() })).statusCode).toBe(200);
    }],
    ['앱 세션을 남기는 비밀번호 변경', async (me) => {
      const session = await appSignIn(me.email);
      expect((await api('POST', '/v1/auth/password/change', { currentPassword: PASSWORD, password: NEXT }, bearer(session))).statusCode).toBe(200);
      expect((await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(session) })).statusCode).toBe(200);
    }],
    ['서버 명령 `account logout`', async (me) => {
      expect(await runAccount(['logout', me.id], { db: h.t.db, redis: h.redis, now: () => h.clock.now, print: () => {} })).toBe(0);
    }],
    ['계정 삭제 접수', async (me) => {
      expect((await api('DELETE', '/v1/me', {}, bearer(await appSignIn(me.email)))).statusCode).toBe(202);
    }],
  ];

  it.each(paths)('%s: 관리자 세션도 끊고 예전 쿠키로 열리지 않는다', async (_name, cut) => {
    const me = await account();
    const other = await account();
    const browser = new Browser();
    const bystander = new Browser();
    await signInByPassword(browser, me.email);
    await signInByPassword(bystander, other.email);
    expect(await entered(browser)).toBe(true);
    h.clock.now += 61_000;

    await cut(me);
    expect(await h.t.db.select().from(adminSessions).where(eq(adminSessions.userId, me.id))).toEqual([]);
    expect(await entered(browser)).toBe(false);
    expect(await entered(bystander)).toBe(true);
  });

  it('코드를 기다리던 관리자 로그인도 끊는다', async () => {
    const me = await account();
    const browser = new Browser();
    const { flow } = await toCode(browser, me.email);
    const code = await codeTo(me.email);
    await h.t.db.transaction((tx) => cutSignIns(tx, me.id, new Date(h.clock.now)));
    expect((await browser.post('/admin/login/code', { flow, code })).headers.location).toBe('/admin?error=failed');
    expect(await entered(browser)).toBe(false);
  });
});

describe('틀', () => {
  it('다섯 칸과 새 신고의 수를 보이고, 사용자가 쓴 글은 이스케이프한다', async () => {
    const me = await account({ email: `<script>${randomBytes(4).toString('hex')}@example.com` });
    const browser = new Browser();
    // 주소 꼴이 아닌 글자는 로그인 폼이 받지 않으므로 세션을 바로 넣는다.
    const token = randomBytes(32).toString('base64url');
    await h.t.db.insert(adminSessions).values({ tokenHash: createHash('sha256').update(token).digest('hex'), userId: me.id, createdAt: new Date(h.clock.now), expiresAt: new Date(h.clock.now + 60_000) });
    browser.jar.set('__Host-pickle_admin', token);
    await h.t.db.delete(reports);
    const report = { userId: me.id, kind: 'chat' as const, body: '멈춰요', createdAt: new Date(h.clock.now) };
    await h.t.db.insert(reports).values([report, report, { ...report, seenAt: new Date(h.clock.now) }]);

    const page = (await browser.get('/admin/reports')).body;
    for (const [path, label] of [['reports', '문제 신고'], ['users', '사용자'], ['approvals', '승인'], ['phone', '번호 차단'], ['limits', '한도']]) {
      expect(page).toContain(`href="/admin/${path}"`);
      expect((await browser.get(`/admin/${path}`)).body).toContain(`<h1 class="sr">${label}</h1>`);
    }
    expect(page).toContain('문제 신고 <span class="n">2</span>');
    expect(page).not.toContain('<script>');
    expect(page).toContain('&#60;script&#62;');
  });

  it('칸이 건 길은 세션을 요구하고, 결과 알림은 한 번만 읽어 주며, 칸의 수와 스타일이 붙는다', async () => {
    const me = await signedInAdmin();
    const seen: string[] = [];
    const tab: AdminTab = {
      id: 'probe',
      label: '시험 칸',
      count: async () => 3,
      css: '.probe{color:red}',
      routes: (routes) => {
        routes.get('', async () => ({ body: html`<h1>시험 칸</h1>` }));
        routes.get(':id', async ({ params, admin }) => ({ status: 400, body: html`<p>${params.id} ${admin.id}</p>` }));
        routes.post('do', async ({ form }) => {
          seen.push(form.v!);
          return { redirect: '/admin/probe', notice: `<b>${form.v}</b> 했어요; 끝` };
        });
        routes.file('file', async (_call, reply) => reply.type('text/plain').send('붙임'));
      },
    };
    const app = Fastify();
    registerAdminRoutes(app, { db: h.t.db, config: { ...h.config, password: null, oidc: [], admins }, now: () => h.clock.now } as unknown as AppContext, [tab]);
    await app.ready();
    try {
      const probe = new Browser(() => app as unknown as Harness['app']);
      for (const url of ['/admin/probe', '/admin/probe/1', '/admin/probe/file']) expect((await probe.get(url)).headers.location, url).toBe('/admin');
      expect((await probe.post('/admin/probe/do', { v: 'x' })).headers.location).toBe('/admin');
      expect(seen).toEqual([]);

      probe.jar.set('__Host-pickle_admin', me.browser.jar.get('__Host-pickle_admin')!);
      expect((await probe.post('/admin/probe/do', { v: 'x' }, { 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
      expect(seen).toEqual([]);
      expect((await probe.post('/admin/probe/do', { v: '초기화' })).headers.location).toBe('/admin/probe');
      const first = (await probe.get('/admin/probe')).body;
      expect(first).toContain('role="status"');
      expect(first).toContain('&#60;b&#62;초기화&#60;/b&#62; 했어요; 끝');
      expect(first).toContain('시험 칸 <span class="n">3</span>');
      expect((await probe.get('/admin/probe')).body).not.toContain('role="status"');
      const bad = await probe.get('/admin/probe/7');
      expect([bad.statusCode, bad.body.includes(`7 ${me.id}`)]).toEqual([400, true]);
      expect((await probe.get('/admin/probe/file')).body).toBe('붙임');
      expect((await probe.get('/admin/admin.css')).body).toContain('.probe{color:red}');
    } finally {
      await app.close();
    }
  });

  it('목록은 50개씩 보이고 더 보기로 잇는다', () => {
    const list = (n: number, show: number) =>
      moreList({ rows: Array.from({ length: Math.min(n, show + 1) }, (_, i) => i), show, item: (i) => html`줄 ${i}`, href: (more) => `/admin/users?q=a&show=${more}` }).text;
    expect(list(0, shownOf({}))).toContain('아직 없어요');
    expect(list(50, shownOf({}))).not.toContain('더 보기');
    const first = list(120, shownOf({}));
    expect(first.match(/<li/g)).toHaveLength(50);
    expect(first).toContain('href="/admin/users?q=a&#38;show=100#more"');
    const second = list(120, shownOf({ show: '100' }));
    expect(second.match(/<li/g)).toHaveLength(100);
    expect(second).toContain('<li id="more">줄 50</li>');
    expect(list(120, shownOf({ show: '150' }))).not.toContain('더 보기');
    for (const bad of ['0', '-1', 'x', '1.5']) expect(shownOf({ show: bad })).toBe(50);
  });

  it('한 일을 누가 언제 무엇을 했는지 남기고, 일이 실패하면 함께 남지 않는다', async () => {
    const me = await account();
    const at = new Date(h.clock.now);
    await recordAdminAction(h.t.db, { by: me.id, action: 'phone.block', at });
    await expect(
      h.t.db.transaction(async (tx) => {
        await recordAdminAction(tx, { by: me.id, action: 'user.suspend', target: me.id, at });
        await tx.execute(sql`SELECT 1 / 0`);
      }),
    ).rejects.toThrow();
    const rows = await h.t.db.select({ action: adminActions.action, target: adminActions.target, at: adminActions.createdAt }).from(adminActions).where(eq(adminActions.adminId, me.id));
    expect(rows).toEqual([{ action: 'phone.block', target: null, at }]);
  });
});

describe('/admin 아래의 모든 길', () => {
  /** 로그인 전에도 여는 길. 여기 없는 길은 세션이 없으면 `/admin` 으로 보낸다. */
  const OPEN = ['/admin', '/admin/admin.css', '/admin/logout', '/admin/login/oidc', '/admin/login/password', '/admin/login/code', '/admin/login/mfa', '/admin/login/mfa/sms', '/admin/code', '/admin/mfa'];
  const routes: { method: 'GET' | 'POST'; url: string }[] = [];
  const closed = () => routes.filter((r) => !OPEN.includes(r.url));

  // 길을 손으로 적지 않고 등록하는 것을 받아 적는다: 길이 늘면 여기서 함께 본다.
  beforeAll(async () => {
    const app = Fastify();
    app.addHook('onRoute', (r) => {
      const url = r.url.replace(/\/$/, '').replace(/:\w+/g, randomUUID());
      for (const method of [r.method].flat()) if (method !== 'HEAD') routes.push({ method: method as 'GET' | 'POST', url });
    });
    registerAdminRoutes(app, { db: h.t.db, config: h.config, now: () => h.clock.now, redis: h.redis, idps: new Map(), mail: {} } as unknown as AppContext);
    await app.ready();
    await app.close();
  });

  it('세션이 없으면 로그인 화면으로 보낸다', async () => {
    expect(closed().map((r) => r.method)).toEqual(expect.arrayContaining(['GET', 'POST']));
    for (const { method, url } of closed()) {
      const browser = new Browser();
      const res = await (method === 'GET' ? browser.get(url) : browser.post(url));
      expect([method, url, res.statusCode, res.headers.location]).toEqual([method, url, 303, '/admin']);
    }
  });

  it('관리자가 아닌 앱 세션으로는 로그인 화면으로 보낸다', async () => {
    const app = await newSession(h);
    for (const { method, url } of closed()) {
      const res = await h.app.inject({ method, url, headers: { ...bearer(app), 'sec-fetch-site': 'same-origin' }, remoteAddress: newIp() });
      expect([method, url, res.statusCode, res.headers.location]).toEqual([method, url, 303, '/admin']);
    }
  });

  it('다른 사이트에서 온 POST 는 관리자 세션이 있어도 403 이다', async () => {
    const me = await signedInAdmin();
    for (const { url } of routes.filter((r) => r.method === 'POST')) {
      const res = await me.browser.post(url, {}, { 'sec-fetch-site': 'cross-site' });
      expect([url, res.statusCode]).toEqual([url, 403]);
    }
    expect(await entered(me.browser)).toBe(true);
  });
});
