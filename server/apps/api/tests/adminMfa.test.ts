// 관리자 로그인의 2단계(명세 24).
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { count, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { adminSessions, authIdentities, authTickets, devices, invites, mfaBackupCodes, mfaChallenges, mfaSettings, passwordCredentials, sessions, smsSends, trustedDevices, users, verifiedPhones } from '@pickle/db';
import { phoneMatchHash, sealVerifiedNumber } from '@pickle/events';
import { MemoryStore } from '@pickle/storage';
import { loadConfig } from '../src/config.js';
import { MemoryMailSender } from '../src/mail/sender.js';
import { newBackupCodes } from '../src/mfa/routes.js';
import { newTotpSecret, seal, totpAt, totpStep } from '../src/mfa/totp.js';
import { hashPassword } from '../src/password/passwords.js';
import { Browser as AdminBrowser, newIp } from './adminBrowser.js';
import { bearer, createHarness, TEST_ENV, type Harness } from './helpers.js';

const MAIL_ENV = { MAIL_PRESET: 'custom', MAIL_HOST: 'mail.test', MAIL_PORT: '25', MAIL_TLS: 'none', MAIL_FROM: 'pickle@pickle.test', MAIL_DAILY_CAP: '100000' };
const config = loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,password', ...MAIL_ENV, SMS_PROVIDER: 'stub' });
const PASSWORD = 'correct-horse-battery';
const FAILED = '로그인하지 못했어요. 다시 해 주세요';
const DENIED = '들어갈 수 없는 계정이에요';
const WRONG = '코드가 맞지 않아요.';
const TABS = ['/admin/reports', '/admin/users', '/admin/approvals', '/admin/phone', '/admin/limits'];

const mails = new MemoryMailSender();
const texts: string[] = [];
const notices: unknown[] = [];
let smsDown = false;
const admins = new Set<string>();
const deps = {
  mailSender: mails,
  deletionLedger: new MemoryStore(),
  smsSender: { send: async (_to: string, text: string) => (smsDown ? { ok: false } : (texts.push(text), { ok: true })) } as never,
  noticeQueue: { add: async (_name: string, job: unknown) => notices.push(job) } as never,
};
let h: Harness;
/** 문자를 켜지 않은 서버. */
let noSms: Harness;
let passwordHash: string;

beforeAll(async () => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  const over = { loginMethods: config.loginMethods, password: config.password, accountDeletion: true, admins };
  h = await createHarness({ ...over, sms: config.sms }, deps);
  noSms = await createHarness({ ...over, sms: null }, deps);
  passwordHash = await hashPassword(PASSWORD);
});
afterAll(async () => {
  await h.close();
  await noSms.close();
  vi.restoreAllMocks();
});

class Browser extends AdminBrowser {
  constructor(app: () => Harness['app'] = () => h.app) {
    super(app);
  }
}

interface Account {
  id: string;
  email: string;
  secret: string;
  backupCodes: string[];
  /** 지금의 인증 앱 코드. */
  code(): string;
  wrong(): string;
}

/** 2단계를 켠 관리자. 기본은 인증 앱 하나다. */
async function account(o: { totp?: boolean; sms?: boolean; backup?: boolean; prefer?: 'totp' | 'sms'; on?: Harness } = {}): Promise<Account> {
  const on = o.on ?? h;
  const email = `u${randomBytes(6).toString('hex')}@example.com`;
  const [user] = await on.t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id });
  const id = user!.id;
  await on.t.db.insert(authIdentities).values({ userId: id, provider: 'password', subject: email, email });
  await on.t.db.insert(passwordCredentials).values({ userId: id, passwordHash });
  admins.add(id);
  const secret = newTotpSecret();
  await on.t.db.insert(mfaSettings).values({
    userId: id,
    totpSecret: o.totp === false ? null : seal(on.config.sessionJwtSecret, id, secret),
    smsEnabledAt: o.sms ? new Date(on.clock.now) : null,
    defaultMethod: o.prefer ?? null,
  });
  if (o.sms) {
    const number = `010${String(randomInt(1e8)).padStart(8, '0')}`;
    await on.t.db.insert(verifiedPhones).values({ userId: id, numberHash: phoneMatchHash(config.phonebookKey!, number), record: sealVerifiedNumber({ secret: config.phonebookKey!, userId: id, number }) });
  }
  const backupCodes = o.backup === false ? [] : await newBackupCodes(on.t.db, id);
  const code = () => totpAt(secret, totpStep(on.clock.now));
  return { id, email, secret, backupCodes, code, wrong: () => (code() === '000000' ? '000001' : '000000') };
}

const mailedCode = async (to: string) => {
  await new Promise((r) => setImmediate(r));
  return /확인 코드: (\d{4}) (\d{4})/.exec(mails.sent.findLast((m) => m.to === to)!.text)!.slice(1).join('');
};
const smsCode = () => /\d{6}/.exec(texts.at(-1)!)![0];

/** 비밀번호와 메일 코드를 지난다. */
async function passwordAndMail(browser: Browser, email: string) {
  const res = await browser.post('/admin/login/password', { email, password: PASSWORD });
  const flow = new URL(res.headers.location as string, 'https://pickle.test').searchParams.get('flow')!;
  return browser.post('/admin/login/code', { flow, code: await mailedCode(email) });
}

/** 2단계 화면까지. */
async function toMfa(browser: Browser, email: string) {
  const res = await passwordAndMail(browser, email);
  const location = res.headers.location as string;
  const url = new URL(location, 'https://pickle.test');
  expect(url.pathname).toBe('/admin/mfa');
  return { location, url, flow: url.searchParams.get('flow')! };
}

const verify = (browser: Browser, flow: string, code: string) => browser.post('/admin/login/mfa', { flow, code });
const verifyBackup = (browser: Browser, flow: string, backupCode: string) => browser.post('/admin/login/mfa', { flow, use: 'backup', backupCode });
const sessionsOf = async (userId: string, on = h) => (await on.t.db.select().from(adminSessions).where(eq(adminSessions.userId, userId))).length;
const flowsOf = (userId: string) => h.t.db.select().from(mfaChallenges).where(eq(mfaChallenges.userId, userId));
const entered = async (browser: Browser) => (await browser.get('/admin/reports')).statusCode === 200;

const api = (url: string, payload: object, headers: Record<string, string> = {}, method: 'POST' | 'DELETE' = 'POST') => h.app.inject({ method, url, payload, headers, remoteAddress: newIp() });
const device = () => ({ id: randomUUID(), model: 'Pixel', appVersion: '1.0' });
/** 처음 쓰는 기기의 앱 비밀번호 로그인(메일 코드까지). 2단계를 켠 계정은 `mfa` 를 받는다. */
async function appSignIn(email: string) {
  // 메일은 1분에 한 번이다.
  h.clock.now += 61_000;
  const dev = device();
  const started = await api('/v1/auth/password/login', { email, password: PASSWORD, device: dev, mfa: true });
  const done = (await api('/v1/auth/password/login/verify', { flowId: started.json().flowId, code: await mailedCode(email), device: dev, mfa: true })).json() as { accessToken?: string; mfa?: { token: string } };
  return { dev, ...done };
}

describe('코드를 넣기 전', () => {
  it('세션이 없고 /admin 의 어느 화면도 열리지 않는다(비밀번호·외부 로그인)', async () => {
    const me = await account();
    const browser = new Browser();
    await toMfa(browser, me.email);
    expect(await sessionsOf(me.id)).toBe(0);
    expect(browser.jar.has('__Host-pickle_admin')).toBe(false);
    for (const url of TABS) expect([url, (await browser.get(url)).headers.location]).toEqual([url, '/admin']);

    const sub = `mfa-${randomUUID()}`;
    await h.t.db.insert(authIdentities).values({ userId: me.id, provider: 'oidc', subject: sub, email: `${sub}@example.com` });
    const other = new Browser();
    const start = await other.post('/admin/login/oidc', { provider: 'google' });
    const authorize = new URL(decodeURIComponent(new URL(start.headers.location as string).searchParams.get('next')!), 'http://x');
    const code = h.idp.issueCode({ sub, nonce: authorize.searchParams.get('nonce')!, challenge: authorize.searchParams.get('code_challenge')! });
    const back = await other.get(`/auth/callback?code=${code}&state=${authorize.searchParams.get('state')}`);
    expect(back.headers.location).toMatch(/^\/admin\/mfa\?flow=/);
    expect(await sessionsOf(me.id)).toBe(0);
    expect((await other.get('/admin/reports')).headers.location).toBe('/admin');
    expect((await verify(other, new URL(back.headers.location as string, 'https://pickle.test').searchParams.get('flow')!, me.code())).headers.location).toBe('/admin/reports');
    expect(await entered(other)).toBe(true);
  });
});

describe('방법', () => {
  it('인증 앱 코드로 들어간다. 틀린 코드는 그 칸에 말한다', async () => {
    const me = await account({ backup: false });
    const browser = new Browser();
    const { location, flow } = await toMfa(browser, me.email);
    const page = (await browser.get(location)).body;
    expect(page).toContain('<h1>2단계 인증</h1>');
    expect(page).toContain('인증 앱에 보이는 6자리 번호를 넣어 주세요.');
    for (const other of ['문자로 번호 받기', '복구 코드 쓰기', '인증 앱 번호 넣기', '문자 발송이 꺼져 있어요']) expect(page).not.toContain(other);

    const wrong = await verify(browser, flow, me.wrong());
    expect(wrong.statusCode).toBe(400);
    expect(wrong.body).toMatch(new RegExp(`<form[^>]*action="/admin/login/mfa">(?:(?!</form>).)*${WRONG}(?:(?!</form>).)*name="code"`, 's'));
    expect((await verify(browser, flow, me.code())).headers.location).toBe('/admin/reports');
    expect(await entered(browser)).toBe(true);
    expect(await sessionsOf(me.id)).toBe(1);
    // 마친 진행은 다시 쓰지 못한다.
    h.clock.now += 30_000;
    expect((await verify(new Browser(), flow, me.code())).headers.location).toBe('/admin?error=failed');
    expect(await sessionsOf(me.id)).toBe(1);
  });

  it('기본 방식이 문자면 바로 보내고, 그 번호로 들어간다', async () => {
    const me = await account({ sms: true, prefer: 'sms' });
    const browser = new Browser();
    const before = texts.length;
    const { location, flow } = await toMfa(browser, me.email);
    expect(texts).toHaveLength(before + 1);
    const page = (await browser.get(location)).body;
    expect(page).toContain('인증한 전화번호로 번호를 보냈어요.');
    for (const label of ['다시 보내기', '인증 앱 번호 넣기', '복구 코드 쓰기']) expect(page).toContain(label);

    // 문자 간격은 앱과 같은 1분이다.
    const again = await browser.post('/admin/login/mfa/sms', { flow });
    expect((await browser.get(again.headers.location as string)).body).toContain('시도가 너무 많아요');
    expect(texts).toHaveLength(before + 1);

    expect((await verify(browser, flow, smsCode())).headers.location).toBe('/admin/reports');
    expect(await entered(browser)).toBe(true);
  });

  it('인증 앱이 기본이면 문자를 고를 때 바로 보낸다', async () => {
    const me = await account({ sms: true });
    const browser = new Browser();
    const before = texts.length;
    const { location, flow } = await toMfa(browser, me.email);
    expect((await browser.get(location)).body).toMatch(/action="\/admin\/login\/mfa\/sms">(?:(?!<\/form>).)*문자로 번호 받기/s);
    expect(texts).toHaveLength(before);
    expect((await browser.get(`${location}&use=sms`)).body).not.toContain('name="code"');
    const sent = await browser.post('/admin/login/mfa/sms', { flow });
    expect((await browser.get(sent.headers.location as string)).body).toContain('name="code"');
    expect(texts).toHaveLength(before + 1);
    expect((await verify(browser, flow, smsCode())).headers.location).toBe('/admin/reports');
  });

  it('복구 코드로 들어간다. 다 쓴 계정에는 그 방법이 보이지 않는다', async () => {
    const me = await account();
    const browser = new Browser();
    const { location, flow } = await toMfa(browser, me.email);
    expect((await browser.get(location)).body).toContain('복구 코드 쓰기');
    const step = (await browser.get(`${location}&use=backup`)).body;
    expect(step).toContain('<h1>복구 코드로 로그인</h1>');
    expect(step).toContain('name="backupCode"');
    const wrong = await verifyBackup(browser, flow, 'AAAA-AAAA');
    expect(wrong.body).toContain(WRONG);
    expect(wrong.body).toContain('name="backupCode"');
    expect((await verifyBackup(browser, flow, me.backupCodes[0]!)).headers.location).toBe('/admin/reports');
    expect(await entered(browser)).toBe(true);

    await h.t.db.update(mfaBackupCodes).set({ usedAt: new Date(h.clock.now) }).where(eq(mfaBackupCodes.userId, me.id));
    const next = new Browser();
    h.clock.now += 61_000;
    const second = await toMfa(next, me.email);
    expect((await next.get(`${second.location}&use=backup`)).body).not.toContain('복구 코드');
  });

  it('서버가 문자를 켜지 않았으면 그렇다고 말하고, 남은 방법으로 들어간다', async () => {
    for (const [o, shown] of [[{ sms: true, prefer: 'sms' as const }, '6자리 번호'], [{ sms: true, totp: false }, '복구 코드']] as const) {
      const me = await account({ ...o, on: noSms });
      const browser = new Browser(() => noSms.app);
      const before = texts.length;
      const { location, flow } = await toMfa(browser, me.email);
      const page = (await browser.get(location)).body;
      expect(page).toContain('문자 발송이 꺼져 있어요');
      expect(page).toContain(shown);
      expect(page).not.toContain('문자로 번호 받기');
      expect(texts).toHaveLength(before);
      const done = o.prefer ? await verify(browser, flow, me.code()) : await verifyBackup(browser, flow, me.backupCodes[0]!);
      expect(done.headers.location).toBe('/admin/reports');
      expect(await sessionsOf(me.id, noSms)).toBe(1);
    }
  });

  it('문자를 보내지 못하면 까닭을 말하고, 남은 방법으로 들어간다', async () => {
    const me = await account({ sms: true, prefer: 'sms' });
    const browser = new Browser();
    smsDown = true;
    try {
      const { location, flow } = await toMfa(browser, me.email);
      expect(location).not.toContain('sent=1');
      const page = (await browser.get(location)).body;
      expect(page).toContain('지금은 문자를 보낼 수 없어요.');
      expect(page).not.toContain('번호를 보냈어요');
      expect(page).toContain('인증 앱 번호 넣기');
      expect((await verify(browser, flow, me.code())).headers.location).toBe('/admin/reports');
    } finally {
      smsDown = false;
    }
  });
});

describe('앱의 2단계와 함께', () => {
  it('같은 인증 앱 코드와 복구 코드는 앱과 관리자를 통틀어 한 번만 쓴다', async () => {
    const me = await account();
    const app = await appSignIn(me.email);
    const appVerify = (token: string, dev: object, proof: object) => api('/v1/auth/mfa/verify', { token, device: dev, ...proof });
    const admin = new Browser();
    h.clock.now += 61_000;
    const { flow } = await toMfa(admin, me.email);

    // 관리자에서 쓴 코드는 앱이, 앱에서 쓴 복구 코드는 관리자가 받지 않는다.
    const code = me.code();
    expect((await verify(admin, flow, code)).headers.location).toBe('/admin/reports');
    expect((await appVerify(app.mfa!.token, app.dev, { code })).statusCode).toBe(400);
    expect((await appVerify(app.mfa!.token, app.dev, { backupCode: me.backupCodes[0] })).statusCode).toBe(200);
    const next = new Browser();
    h.clock.now += 61_000;
    const second = await toMfa(next, me.email);
    expect((await verifyBackup(next, second.flow, me.backupCodes[0]!)).statusCode).toBe(400);
    expect(await entered(next)).toBe(false);
  });

  it.each(['code', 'backupCode'] as const)('앱과 관리자 두 요청이 함께 와도 한 번만 쓴다(%s)', async (kind) => {
    const me = await account();
    const app = await appSignIn(me.email);
    const admin = new Browser();
    h.clock.now += 61_000;
    const { flow } = await toMfa(admin, me.email);
    const proof = kind === 'code' ? me.code() : me.backupCodes[0]!;
    // 두 요청이 모두 코드를 쓰기 직전에 멈춘 뒤에 푼다.
    const table = kind === 'code' ? mfaSettings : mfaBackupCodes;
    const { both } = await h.t.db.transaction(async (tx) => {
      await tx.select().from(table).where(eq(table.userId, me.id)).for('update');
      const both = Promise.all([
        api('/v1/auth/mfa/verify', { token: app.mfa!.token, device: app.dev, [kind]: proof }),
        admin.post('/admin/login/mfa', { flow, [kind]: proof }),
      ]);
      await vi.waitFor(async () => {
        const { rows } = await h.t.db.execute(sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        expect(rows[0]!.n).toBe(2);
      });
      return { both };
    });
    const [a, b] = await both;
    expect([a.statusCode === 200, b.statusCode === 303].filter(Boolean)).toHaveLength(1);
  });

  it('시도 횟수를 앱과 함께 세고, 진행마다 다섯 번이다', async () => {
    const me = await account();
    const app = await appSignIn(me.email);
    for (let i = 0; i < 5; i += 1) expect((await api('/v1/auth/mfa/verify', { token: app.mfa!.token, device: app.dev, code: me.wrong() })).statusCode).toBe(400);
    const browser = new Browser();
    h.clock.now += 61_000;
    const first = await toMfa(browser, me.email);
    for (let i = 0; i < 5; i += 1) expect((await verify(browser, first.flow, me.wrong())).statusCode).toBe(400);
    expect((await verify(browser, first.flow, me.code())).headers.location).toBe('/admin?error=failed');

    h.clock.now += 61_000;
    const second = await toMfa(browser, me.email);
    const over = await verify(browser, second.flow, me.code());
    expect([over.statusCode, !!over.headers['retry-after']]).toEqual([429, true]);
    expect(over.body).toContain('시도가 너무 많아요');
    expect(await sessionsOf(me.id)).toBe(0);
  });

  it('문자 간격과 상한을 앱과 함께 센다', async () => {
    const me = await account({ sms: true });
    const app = await appSignIn(me.email);
    const browser = new Browser();
    h.clock.now += 61_000;
    const { flow } = await toMfa(browser, me.email);
    expect((await api('/v1/auth/mfa/sms', { token: app.mfa!.token, device: app.dev })).statusCode).toBe(200);
    const before = texts.length;
    const sent = await browser.post('/admin/login/mfa/sms', { flow });
    expect((await browser.get(sent.headers.location as string)).body).toContain('시도가 너무 많아요');
    expect(texts).toHaveLength(before);
    expect((await h.t.db.select({ n: count() }).from(smsSends).where(eq(smsSends.userId, me.id)))[0]!.n).toBe(1);
  });

  it('서버의 하루·월 문자 상한이 찼으면 보내지 않고, 남은 방법으로 들어간다', async () => {
    const DAY = 86_400_000;
    const other = await account();
    await h.t.db.insert(smsSends).values({ id: randomUUID(), userId: other.id, numberHash: 'other', ipHash: 'other', outcome: 'sent', at: new Date(h.clock.now) });
    const caps = { dailyCap: config.sms!.dailyCap, monthlyCap: config.sms!.monthlyCap };
    try {
      // 하루 상한은 오늘 보낸 것으로, 월 상한은 오늘 보낸 것이 없는 이틀 뒤에 본다.
      for (const [later, cap] of [[0, { dailyCap: 1 }], [2 * DAY, { monthlyCap: 1 }]] as const) {
        h.clock.now += later + 61_000;
        Object.assign(config.sms!, caps, cap);
        const me = await account({ sms: true });
        const browser = new Browser();
        const { flow } = await toMfa(browser, me.email);
        const before = texts.length;
        const sent = await browser.post('/admin/login/mfa/sms', { flow });
        expect((await browser.get(sent.headers.location as string)).body).toContain('시도가 너무 많아요');
        expect(texts).toHaveLength(before);
        expect((await verify(browser, flow, me.code())).headers.location).toBe('/admin/reports');
      }
    } finally {
      Object.assign(config.sms!, caps);
    }
  });

  it('앱의 진행으로 관리자 세션을, 관리자의 진행으로 앱 세션을 얻을 수 없다', async () => {
    const me = await account();
    const app = await appSignIn(me.email);
    const browser = new Browser();
    // 같은 값으로 맞춰도(앱의 기기 = 브라우저 값) 길이 다르다.
    browser.jar.set('__Host-pickle_admin_browser', app.dev.id);
    expect((await verify(browser, app.mfa!.token, me.code())).headers.location).toBe('/admin?error=failed');
    expect((await browser.get(`/admin/mfa?flow=${app.mfa!.token}`)).headers.location).toBe('/admin?error=failed');
    expect(await sessionsOf(me.id)).toBe(0);

    h.clock.now += 61_000;
    const { flow } = await toMfa(browser, me.email);
    const asApp = { token: flow, device: { ...app.dev, id: browser.jar.get('__Host-pickle_admin_browser')! } };
    for (const [url, body] of [['/v1/auth/mfa/verify', { code: me.code() }], ['/v1/auth/mfa/sms', {}], ['/v1/auth/mfa/approval', {}], ['/v1/auth/mfa/approval/result', {}]] as const) {
      expect([url, (await api(url, { ...asApp, ...body })).statusCode]).toEqual([url, 410]);
    }
    expect(await h.t.db.select().from(sessions).where(eq(sessions.userId, me.id))).toEqual([]);
    // 앱의 취소도 관리자의 진행을 지우지 못한다.
    await api('/v1/auth/mfa/cancel', asApp);
    expect((await verify(browser, flow, me.code())).headers.location).toBe('/admin/reports');
  });
});

describe('진행', () => {
  it('시작한 브라우저에서만 마친다', async () => {
    const me = await account();
    const owner = new Browser();
    const { location, flow } = await toMfa(owner, me.email);
    const stranger = new Browser();
    const expectRefused = async () => {
      expect((await stranger.get(location)).headers.location).toBe('/admin?error=failed');
      expect((await verify(stranger, flow, me.code())).headers.location).toBe('/admin?error=failed');
      expect((await stranger.post('/admin/login/mfa/sms', { flow })).headers.location).toBe('/admin?error=failed');
    };
    // 브라우저 값이 없는 곳과 다른 값을 가진 곳.
    await expectRefused();
    stranger.jar.set('__Host-pickle_admin_browser', randomUUID());
    await expectRefused();
    expect(await sessionsOf(me.id)).toBe(0);
    expect((await verify(owner, flow, me.code())).headers.location).toBe('/admin/reports');
  });

  it('코드를 맞혀도 ADMIN_USERS 와 계정 상태를 다시 본다', async () => {
    const removed = await account({ sms: true });
    const suspended = await account();
    for (const [me, drop] of [
      [removed, () => void admins.delete(removed.id)],
      [suspended, async () => void (await h.t.db.update(users).set({ suspendedAt: new Date(h.clock.now) }).where(eq(users.id, suspended.id)))],
    ] as const) {
      const browser = new Browser();
      const { flow } = await toMfa(browser, me.email);
      await drop();
      const before = texts.length;
      if (me === removed) expect((await browser.post('/admin/login/mfa/sms', { flow })).headers.location).toBe('/admin?error=denied');
      expect(texts).toHaveLength(before);
      const done = await verify(browser, flow, me.code());
      expect(done.headers.location).toBe('/admin?error=denied');
      expect((await browser.get(done.headers.location as string)).body).toContain(DENIED);
      expect(await sessionsOf(me.id)).toBe(0);
      // 들어가지 못한 코드는 쓰지 않는다.
      expect((await h.t.db.select({ step: mfaSettings.totpLastStep }).from(mfaSettings).where(eq(mfaSettings.userId, me.id)))[0]!.step).toBe(0);
    }
  });

  it('10분이 지나면 로그인 화면에 실패로 보인다', async () => {
    const me = await account();
    const browser = new Browser();
    const { location, flow } = await toMfa(browser, me.email);
    h.clock.now += 10 * 60_000;
    expect((await browser.get(location)).headers.location).toBe('/admin?error=failed');
    const late = await verify(browser, flow, me.code());
    expect(late.headers.location).toBe('/admin?error=failed');
    expect((await browser.get(late.headers.location as string)).body).toContain(FAILED);
    expect(await sessionsOf(me.id)).toBe(0);
  });

  it('계정·초대·기기·앱 세션을 만들지 않고 앱에 승인 요청을 보내지 않는다', async () => {
    const me = await account();
    const rows = async () => Promise.all([users, invites, devices, sessions, authTickets, trustedDevices].map(async (table) => (await h.t.db.select({ n: count() }).from(table))[0]!.n));
    const before = [await rows(), notices.length];
    const browser = new Browser();
    const { location, flow } = await toMfa(browser, me.email);
    expect((await browser.get(location)).body).not.toContain('승인');
    expect((await verify(browser, flow, me.code())).headers.location).toBe('/admin/reports');
    expect([await rows(), notices.length]).toEqual(before);
  });

  it('계정 삭제를 접수하면 끝나지 않은 진행도 지운다', async () => {
    const me = await account();
    const app = await appSignIn(me.email);
    const session = (await api('/v1/auth/mfa/verify', { token: app.mfa!.token, device: app.dev, backupCode: me.backupCodes[0] })).json() as { accessToken: string };
    const browser = new Browser();
    h.clock.now += 61_000;
    const { flow } = await toMfa(browser, me.email);
    expect(await flowsOf(me.id)).toHaveLength(1);
    expect((await api('/v1/me', {}, bearer(session), 'DELETE')).statusCode).toBe(202);
    expect(await flowsOf(me.id)).toEqual([]);
    expect((await verify(browser, flow, me.code())).headers.location).toBe('/admin?error=failed');
    expect(await sessionsOf(me.id)).toBe(0);
  });
});
