import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mfaBackupCodes, mfaSettings, sessions, verifiedPhones } from '@pickle/db';
import { phoneMatchHash, sealVerifiedNumber } from '@pickle/events';
import { loadConfig } from '../src/config.js';
import { MemoryMailSender } from '../src/mail/sender.js';
import { matchTotp, totpAt, totpStep } from '../src/mfa/totp.js';
import { runAccount } from '../src/password/account.js';
import { appPair, bearer, createHarness, login, newInvite, TEST_ENV, type Harness } from './helpers.js';

const mails = new MemoryMailSender();
const texts: string[] = [];
const notices: unknown[] = [];
const printed: string[] = [];
const totpSecretOf = new Map<string, string>();
/** 로그에 남으면 안 되는 값. */
const secrets: string[] = [];
let h: Harness;
const config = loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,password', MAIL_PRESET: 'custom', MAIL_HOST: 'mail.test', MAIL_PORT: '25', MAIL_TLS: 'none', MAIL_FROM: 'pickle@pickle.test', MAIL_DAILY_CAP: '100000', SMS_PROVIDER: 'stub' });

beforeAll(async () => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args) => void printed.push(args.map(String).join(' ')));
  h = await createHarness(
    { loginMethods: config.loginMethods, password: config.password, sms: config.sms },
    { mailSender: mails, smsSender: { send: async (_to: string, text: string) => (texts.push(text), { ok: true }) } as never, noticeQueue: { add: async (_n: string, job: unknown) => notices.push(job) } as never },
  );
});
afterAll(async () => {
  await h.close();
  vi.restoreAllMocks();
});

const ip = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
const device = () => ({ id: randomUUID(), model: 'Pixel', appVersion: '1.0' });
const PASSWORD = 'correct-horse-battery';
const post = (url: string, payload: unknown, headers: Record<string, string> = {}) => h.app.inject({ method: 'POST', url, payload: payload as object, headers, remoteAddress: ip() });
const codeIn = (text: string) => /(\d{4}) (\d{4})/.exec(text)!.slice(1).join('');
const smsCodeIn = (text: string) => /\d{6}/.exec(text)![0];

/** 이메일로 가입한 계정과 그 첫 기기의 세션. */
async function account() {
  const email = `u${randomBytes(6).toString('hex')}@example.com`;
  const dev = device();
  const invite = await newInvite(h);
  const start = await post('/v1/auth/password/signup/start', { email, inviteToken: invite.token, device: dev });
  await vi.waitFor(() => expect(mails.sent.some((m) => m.to === email)).toBe(true));
  const verify = await post('/v1/auth/password/signup/verify', { flowId: start.json().flowId, code: codeIn(mails.sent.findLast((m) => m.to === email)!.text), device: dev });
  const done = (await post('/v1/auth/password/signup/complete', { signupToken: verify.json().signupToken, password: PASSWORD, device: dev })).json();
  return { email, dev, session: done, userId: done.user.id as string, trustToken: done.trustToken as string };
}
type Account = Awaited<ReturnType<typeof account>>;

async function enableTotp(a: Account) {
  const start = await post('/v1/mfa/totp', {}, bearer(a.session));
  const { secret } = start.json() as { secret: string };
  const confirm = await post('/v1/mfa/totp/confirm', { code: totpAt(secret, totpStep(h.clock.now)) }, bearer(a.session));
  expect(confirm.statusCode).toBe(200);
  const backupCodes = confirm.json().backupCodes as string[];
  secrets.push(secret, ...backupCodes);
  totpSecretOf.set(a.userId, secret);
  // 확인에 쓴 코드는 다시 받지 않는다.
  h.clock.now += 30_000;
  return { secret, backupCodes, code: () => totpAt(secret, totpStep(h.clock.now)) };
}

/** 믿는 기기의 비밀번호 로그인(새 세션). */
const passwordLogin = (a: Account, over: Record<string, unknown> = { mfa: true }) => post('/v1/auth/password/login', { email: a.email, password: PASSWORD, device: a.dev, trustToken: a.trustToken, ...over });
const challenge = async (a: Account) => (await passwordLogin(a)).json() as { status: string; mfa: { token: string; methods: string[]; defaultMethod: string } };
const status = async (session: { accessToken: string }) => (await h.app.inject({ method: 'GET', url: '/v1/mfa', headers: bearer(session) })).json();

describe('2단계 인증', () => {
  it('켜지 않은 계정은 옛 앱이든 새 앱이든 바로 세션이다', async () => {
    const a = await account();
    for (const over of [{}, { mfa: true }]) expect((await passwordLogin(a, over)).json().accessToken).toBeTruthy();
  });

  it('켠 계정의 새 로그인은 2단계를 남기고, 옛 앱에는 업데이트 안내를 준다', async () => {
    const a = await account();
    const totp = await enableTotp(a);
    expect(totp.backupCodes).toHaveLength(10);
    expect(await status(a.session)).toMatchObject({ totp: true, sms: false, defaultMethod: 'totp', backupCodesLeft: 10, passkeys: null });
    const old = await passwordLogin(a, {});
    expect([old.statusCode, old.json().error.code]).toEqual([403, 'mfa_required']);
    const first = await challenge(a);
    expect(first).toMatchObject({ status: 'mfa_required', mfa: { methods: ['totp'], defaultMethod: 'totp' } });
    expect(first).not.toHaveProperty('accessToken');

    // 다른 기기에서는 이 토큰을 쓰지 못한다.
    expect((await post('/v1/auth/mfa/verify', { token: first.mfa.token, device: device(), code: totp.code() })).statusCode).toBe(410);
    const wrong = await post('/v1/auth/mfa/verify', { token: first.mfa.token, device: a.dev, code: '000000' === totp.code() ? '000001' : '000000' });
    expect([wrong.statusCode, wrong.json().error.code]).toEqual([400, 'mfa_code_wrong']);
    const ok = await post('/v1/auth/mfa/verify', { token: first.mfa.token, device: a.dev, code: totp.code() });
    expect(ok.json().accessToken).toBeTruthy();
    expect((await post('/v1/auth/mfa/verify', { token: first.mfa.token, device: a.dev, code: totp.code() })).statusCode).toBe(410);

    // 쓴 코드는 다음 로그인에서 받지 않는다.
    const second = await challenge(a);
    expect((await post('/v1/auth/mfa/verify', { token: second.mfa.token, device: a.dev, code: totp.code() })).statusCode).toBe(400);
  });

  it('복구 코드는 해시로만 남고 한 번만 쓴다', async () => {
    const a = await account();
    const { backupCodes } = await enableTotp(a);
    const rows = await h.t.db.select().from(mfaBackupCodes).where(eq(mfaBackupCodes.userId, a.userId));
    expect(JSON.stringify(rows)).not.toContain(backupCodes[0]);
    const first = await challenge(a);
    expect((await post('/v1/auth/mfa/verify', { token: first.mfa.token, device: a.dev, backupCode: backupCodes[0] })).json().accessToken).toBeTruthy();
    const second = await challenge(a);
    expect((await post('/v1/auth/mfa/verify', { token: second.mfa.token, device: a.dev, backupCode: backupCodes[0] })).statusCode).toBe(400);
  });

  it('코드는 흐름마다 다섯 번, 계정마다 15분에 열 번까지다', async () => {
    const a = await account();
    await enableTotp(a);
    const first = await challenge(a);
    const guess = (token: string) => post('/v1/auth/mfa/verify', { token, device: a.dev, backupCode: 'AAAA-AAAA' });
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await guess(first.mfa.token)).statusCode);
    expect(codes).toEqual([400, 400, 400, 400, 400, 410]);
    const second = await challenge(a);
    const more = [];
    for (let i = 0; i < 5; i++) more.push((await guess(second.mfa.token)).statusCode);
    expect(more).toEqual([400, 400, 400, 400, 400]);
    const third = await challenge(a);
    expect((await guess(third.mfa.token)).statusCode).toBe(429);
  });

  it('외부 OIDC 로그인도 2단계를 묻는다', async () => {
    const dev = device();
    const sub = `mfa-${randomUUID()}`;
    const redeem = async (mfa?: boolean) => {
      const p = appPair();
      const t = (await login(h, { challenge: p.challenge, sub, inviteToken: (await newInvite(h)).token })).ticket!;
      return post('/v1/auth/ticket/redeem', { ticket: t, appVerifier: p.verifier, device: dev, ...(mfa ? { mfa } : {}) });
    };
    const session = (await redeem()).json();
    expect([session.error, !!session.accessToken]).toEqual([undefined, true]);
    await enableTotp({ session } as Account);
    expect((await redeem()).json().error.code).toBe('mfa_required');
    expect((await redeem(true)).json().status).toBe('mfa_required');
  });

  it('로그인한 기기가 승인하면 요청한 기기가 한 번만 세션을 받는다', async () => {
    const a = await account();
    await enableTotp(a);
    const newcomer = { ...a, dev: device(), trustToken: '' };
    const ask = async () => {
      // 메일은 1분에 한 번이다.
      h.clock.now += 61_000;
      const before = mails.sent.length;
      // 새 기기는 메일 코드를 지난 뒤 2단계를 만난다.
      const start = (await passwordLogin(newcomer, { mfa: true, trustToken: undefined })).json();
      await vi.waitFor(() => expect(mails.sent.slice(before).some((m) => m.to === a.email && /\d{4} \d{4}/.test(m.text))).toBe(true));
      const done = (await post('/v1/auth/password/login/verify', { flowId: start.flowId, code: codeIn(mails.sent.findLast((m) => m.to === a.email && /\d{4} \d{4}/.test(m.text))!.text), device: newcomer.dev, mfa: true })).json();
      expect([start.status, done.error, done.status]).toEqual(['device_code_required', undefined, 'mfa_required']);
      const body = { token: done.mfa.token, device: newcomer.dev };
      expect((await post('/v1/auth/mfa/approval', body)).statusCode).toBe(204);
      return body;
    };
    const pending = async () => (await h.app.inject({ method: 'GET', url: '/v1/mfa/requests', headers: bearer(a.session) })).json().requests as Array<{ id: string; device: string }>;

    const first = await ask();
    expect(notices.at(-1)).toEqual({ kind: 'login', userId: a.userId });
    expect((await post('/v1/auth/mfa/approval/result', first)).json()).toEqual({ status: 'pending' });
    // 새 요청이 오면 앞 요청은 끝난다.
    const second = await ask();
    expect((await post('/v1/auth/mfa/approval/result', first)).statusCode).toBe(410);
    const [request] = await pending();
    expect(request).toMatchObject({ id: second.token, device: 'Pixel' });
    const other = await account();
    expect((await post(`/v1/mfa/requests/${request!.id}`, { approve: true }, bearer(other.session))).statusCode).toBe(404);
    expect((await post(`/v1/mfa/requests/${request!.id}`, { approve: true }, bearer(a.session))).statusCode).toBe(204);
    expect((await post('/v1/auth/mfa/approval/result', second)).json().accessToken).toBeTruthy();
    expect((await post('/v1/auth/mfa/approval/result', second)).statusCode).toBe(410);

    const third = await ask();
    await post(`/v1/mfa/requests/${third.token}`, { approve: false }, bearer(a.session));
    expect((await post('/v1/auth/mfa/approval/result', third)).json()).toEqual({ status: 'denied' });

    const late = await ask();
    h.clock.now += 10 * 60_000 + 1;
    expect(await pending()).toEqual([]);
    expect((await post('/v1/auth/mfa/approval/result', late)).statusCode).toBe(410);
  });

  it('인증한 번호가 있으면 문자 코드를 켜고 기본 방식을 고른다', async () => {
    const a = await account();
    expect((await post('/v1/mfa/sms', {}, bearer(a.session))).statusCode).toBe(503);
    const number = `010${String(randomInt(1e8)).padStart(8, '0')}`;
    await h.t.db.insert(verifiedPhones).values({ userId: a.userId, numberHash: phoneMatchHash(config.phonebookKey!, number), record: sealVerifiedNumber({ secret: config.phonebookKey!, userId: a.userId, number }) });
    await enableTotp(a);
    expect((await post('/v1/mfa/sms', {}, bearer(a.session))).json()).toEqual({ backupCodes: null });
    const chosen = await h.app.inject({ method: 'PUT', url: '/v1/mfa/default', payload: { method: 'sms' }, headers: bearer(a.session) });
    expect(chosen.json()).toMatchObject({ totp: true, sms: true, defaultMethod: 'sms' });

    const first = await challenge(a);
    expect(first.mfa).toMatchObject({ methods: ['totp', 'sms'], defaultMethod: 'sms' });
    const body = { token: first.mfa.token, device: a.dev };
    expect((await post('/v1/auth/mfa/sms', body)).statusCode).toBe(200);
    expect((await post('/v1/auth/mfa/sms', body)).statusCode).toBe(429);
    const code = smsCodeIn(texts.at(-1)!);
    secrets.push(code, number);
    expect((await post('/v1/auth/mfa/verify', { ...body, code })).json().accessToken).toBeTruthy();

  });

  it('저장하기 직전에 끝난 세션으로는 2단계 수단과 복구 코드를 더하지 않는다', async () => {
    const a = await account();
    const number = `010${String(randomInt(1e8)).padStart(8, '0')}`;
    await h.t.db.insert(verifiedPhones).values({ userId: a.userId, numberHash: phoneMatchHash(config.phonebookKey!, number), record: sealVerifiedNumber({ secret: config.phonebookKey!, userId: a.userId, number }) });
    const { secret } = (await post('/v1/mfa/totp', {}, bearer(a.session))).json() as { secret: string };
    secrets.push(secret, number);
    const end = () => h.t.db.update(sessions).set({ revokedAt: new Date(h.clock.now) }).where(eq(sessions.userId, a.userId));
    const revive = () => h.t.db.update(sessions).set({ revokedAt: null }).where(eq(sessions.userId, a.userId));
    /** 인증을 지난 뒤의 첫 Redis 읽기에서 세션을 끝낸다. */
    const during = async (command: 'get' | 'exists', prefix: string, url: string, payload: object) => {
      const real = h.redis[command].bind(h.redis) as (...args: string[]) => Promise<unknown>;
      const spy = vi.spyOn(h.redis, command).mockImplementation((async (...args: string[]) => {
        if (args[0]!.startsWith(prefix)) await end();
        return real(...args);
      }) as never);
      const res = await post(url, payload, bearer(a.session));
      spy.mockRestore();
      await revive();
      return res.statusCode;
    };
    expect(await during('get', 'pickle:totp-setup:', '/v1/mfa/totp/confirm', { code: totpAt(secret, totpStep(h.clock.now)) })).toBe(401);
    expect(await during('exists', 'pickle:fresh-login:', '/v1/mfa/sms', {})).toBe(401);
    expect(await h.t.db.select().from(mfaSettings).where(eq(mfaSettings.userId, a.userId))).toEqual([]);
    await enableTotp(a);
    const before = await h.t.db.select().from(mfaBackupCodes).where(eq(mfaBackupCodes.userId, a.userId));
    expect(await during('exists', 'pickle:fresh-login:', '/v1/mfa/backup-codes', {})).toBe(401);
    expect(await h.t.db.select().from(mfaBackupCodes).where(eq(mfaBackupCodes.userId, a.userId))).toEqual(before);
  });

  it('설정은 5분 안의 로그인에서만 바꾸고, 끄면 바로 로그인한다', async () => {
    const a = await account();
    await enableTotp(a);
    await h.redis.del(...(await h.redis.keys('pickle:fresh-login:*')));
    for (const [method, url] of [['POST', '/v1/mfa/totp'], ['DELETE', '/v1/mfa/totp'], ['POST', '/v1/mfa/backup-codes'], ['POST', '/v1/mfa/sms']] as const) {
      const res = await h.app.inject({ method, url, headers: bearer(a.session) });
      expect([url, res.statusCode]).toEqual([url, 403]);
    }
    const first = await challenge(a);
    const sessionOf = (await post('/v1/auth/mfa/verify', { token: first.mfa.token, device: a.dev, code: totpAt(totpSecretOf.get(a.userId)!, totpStep(h.clock.now)) })).json();
    expect((await h.app.inject({ method: 'DELETE', url: '/v1/mfa/totp', headers: bearer(sessionOf) })).statusCode).toBe(204);
    expect(await h.t.db.select().from(mfaBackupCodes).where(eq(mfaBackupCodes.userId, a.userId))).toEqual([]);
    expect((await passwordLogin(a, {})).json().accessToken).toBeTruthy();
  });

  it('비밀번호 재설정 뒤에도 2단계를 묻고, 관리자의 복구는 2단계를 끈다', async () => {
    const a = await account();
    await enableTotp(a);
    const reset = await post('/v1/auth/password/reset/complete', { email: a.email, password: `${PASSWORD}-new`, recoveryCode: a.session.recoveryCodes[0], device: a.dev, mfa: true });
    expect(reset.json()).toMatchObject({ status: 'mfa_required', recoveryCodes: expect.any(Array) });
    expect(reset.json()).not.toHaveProperty('accessToken');

    const printedBy: string[] = [];
    expect(await runAccount(['recover', a.email], { db: h.t.db, redis: h.redis, config: h.config, now: () => h.clock.now, print: (line: string) => void printedBy.push(line) } as never)).toBe(0);
    const operator = /[A-Z0-9]{4}(-[A-Z0-9]{4})+/.exec(printedBy.join('\n'))![0];
    const recovered = await post('/v1/auth/password/reset/complete', { email: a.email, password: PASSWORD, recoveryCode: operator, device: a.dev });
    expect(recovered.json().accessToken).toBeTruthy();
    expect(await h.t.db.select().from(mfaSettings).where(eq(mfaSettings.userId, a.userId))).toEqual([]);
  });

  it('비밀 키와 코드는 로그에 남지 않는다', () => {
    const log = printed.join('\n');
    for (const s of secrets) expect(log).not.toContain(s);
  });
});

describe('인증 앱 코드', () => {
  // RFC 6238 부록 B(SHA-1)의 비밀 키 "12345678901234567890".
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  it('표준 시험 값과 맞고, 앞뒤 한 칸까지 받으며 쓴 칸은 받지 않는다', () => {
    expect(totpAt(secret, totpStep(59_000))).toBe('287082');
    expect(totpAt(secret, totpStep(1_111_111_109_000))).toBe('081804');
    expect(matchTotp(secret, '287082', 89_000, 0)).toBe(1);
    expect(matchTotp(secret, '287082', 120_000, 0)).toBeNull();
    expect(matchTotp(secret, '287082', 59_000, 1)).toBeNull();
  });
});
