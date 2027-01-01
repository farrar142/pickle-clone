import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { authIdentities, automations, calls, invites, messages, mfaChallenges, passwordCredentials, pcs, permissionRules, phoneCalls, recoveryCodes, scheduleRuns, schedules, sessions, tasks, trustedDevices, users, vaultKeys } from '@pickle/db';
import { loadCallSettings, loadConnectSettings } from '@pickle/protocol';
import { LoopbackTransport, StubVoiceGateway } from '@pickle/voice/testing';
import { loadConfig } from '../src/config.js';
import { MailError, MemoryMailSender } from '../src/mail/sender.js';
import { MailService } from '../src/mail/service.js';
import { runAccount } from '../src/password/account.js';
import { lockUser, setPasswordHash } from '../src/password/cut.js';
import { AuthLimits, clientKey, DAY, HOUR } from '../src/password/limits.js';
import { addedElsewhereMail, addedMail, existsMail, mailIn, newDeviceMail, passwordChangedMail } from '../src/password/codes.js';
import { appPair, bearer, createHarness, login, newInvite, newSession, TEST_ENV, type Harness } from './helpers.js';

const sender = new MemoryMailSender();
let h: Harness;
const printed: string[] = [];
/** 시험마다 로그에 남으면 안 되는 값. */
const secrets: string[] = [];

const rooms = new LoopbackTransport();
const callSettings = loadCallSettings({
  CALLS_ENABLED: '1',
  CALLS_MAX_CONCURRENT: '100',
  LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test',
  LIVEKIT_URL: 'ws://livekit:7880',
  LIVEKIT_API_KEY: 'key',
  LIVEKIT_API_SECRET: 'secret',
  VOICE_API_URL: 'http://voice.test',
  VOICE_API_TOKEN: 'token',
});
const config = loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,password', MAIL_PRESET: 'custom', MAIL_HOST: 'mail.test', MAIL_PORT: '25', MAIL_TLS: 'none', MAIL_FROM: 'pickle@pickle.test', MAIL_DAILY_CAP: '100000' });

beforeAll(async () => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args) => void printed.push(args.map(String).join(' ')));
  h = await createHarness({ loginMethods: config.loginMethods, password: config.password }, { mailSender: sender, connect: loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate' }), calls: callSettings, rooms, voiceGateway: new StubVoiceGateway(), voiceQueue: { add: async () => undefined as never } });
});
afterAll(async () => {
  await h.close();
  vi.restoreAllMocks();
});

/** Redis 는 시험 파일과 실행 사이에 남는다: 주소·IP 를 새로 만든다. */
const newEmail = () => `u${randomBytes(6).toString('hex')}@example.com`;
const newIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
const device = () => ({ id: randomUUID(), model: 'Pixel', appVersion: '1.0' });
type Device = ReturnType<typeof device>;
const PASSWORD = 'correct-horse-battery';

/** 시험이 읽는 응답 칸. */
type Body = {
  accessToken: string;
  refreshToken: string;
  flowId: string;
  signupToken: string;
  trustToken: string;
  status: string;
  recoveryCodes: string[];
  keyTaken: boolean;
  user: { id: string };
  error: { code: string };
};

const post = async (path: string, payload: object, ip = newIp()) => {
  const res = await h.app.inject({ method: 'POST', url: `/v1/auth/password/${path}`, payload, remoteAddress: ip });
  return { status: res.statusCode, body: res.json() as Body };
};
/** 다음 메일을 사건으로 기다린다. */
const mailTo = async (to: string) => {
  await new Promise((r) => setImmediate(r));
  const mail = sender.sent.filter((m) => m.to === to).at(-1);
  if (!mail) throw new Error('메일이 없다');
  return mail;
};
const codeTo = async (to: string) => {
  const code = /확인 코드: (\d{4}) (\d{4})/.exec((await mailTo(to)).text)!.slice(1).join('');
  secrets.push(code);
  return code;
};
const wrong = (code: string) => (code === '00000000' ? '11111111' : '00000000');
const later = () => (h.clock.now += 61_000);

const start = async (email: string, d: Device, inviteToken?: string) => post('signup/start', { email, device: d, inviteToken: inviteToken ?? (await newInvite(h)).token });

/** 초대 → 코드 → 비밀번호까지. */
async function signup(email = newEmail(), d = device()) {
  const { body } = await start(email, d);
  const verified = await post('signup/verify', { flowId: body.flowId, code: await codeTo(email), device: d });
  const done = await post('signup/complete', { signupToken: verified.body.signupToken, password: PASSWORD, device: d });
  expect(done.status).toBe(200);
  secrets.push(email, PASSWORD, done.body.trustToken, ...done.body.recoveryCodes);
  later();
  return { email, d, trustToken: done.body.trustToken as string, recovery: done.body.recoveryCodes as string[], userId: done.body.user.id as string };
}

describe('가입', () => {
  it('세션·믿는 기기 토큰·복구 코드 10개를 주고 초대를 쓴다. 가입 토큰은 한 번만 쓴다', async () => {
    const email = newEmail();
    const d = device();
    const invite = await newInvite(h);
    const { body } = await start(email, d, invite.token);
    const verified = await post('signup/verify', { flowId: body.flowId, code: await codeTo(email), device: d });
    const complete = () => post('signup/complete', { signupToken: verified.body.signupToken, password: PASSWORD, device: d });
    const done = await complete();
    expect(done.body).toMatchObject({ accessToken: expect.any(String), refreshToken: expect.any(String), user: { onboardingStep: 'terms' } });
    expect(new Set(done.body.recoveryCodes).size).toBe(10);
    const [used] = await h.t.db.select().from(invites).where(eq(invites.id, invite.id));
    expect(used!.usedBy).toBe(done.body.user.id);
    const [session] = await h.t.db.select({ method: sessions.method }).from(sessions).where(eq(sessions.userId, done.body.user.id));
    expect(session!.method).toBe('password');
    expect((await complete()).body.error.code).toBe('signup_expired');
  });

  it('초대가 없으면 시작하지 않고, 약한 비밀번호는 다시 낼 수 있다', async () => {
    const d = device();
    const email = newEmail();
    expect((await post('signup/start', { email, device: d })).body.error.code).toBe('invite_required');
    const { body } = await start(email, d);
    const verified = await post('signup/verify', { flowId: body.flowId, code: await codeTo(email), device: d });
    const complete = (password: string) => post('signup/complete', { signupToken: verified.body.signupToken, password, device: d });
    for (const bad of ['short', '1234567890', email]) expect((await complete(bad)).body.error.code).toBe('password_invalid');
    expect((await complete(PASSWORD)).status).toBe(200);
  });

  it('있는 주소도 같은 답을 주고 「이미 계정이 있어요」 메일만 보낸다. 초대는 남는다', async () => {
    const { email } = await signup();
    const d = device();
    const invite = await newInvite(h);
    const again = await start(email, d, invite.token);
    expect(again.status).toBe(200);
    expect(Object.keys(again.body)).toEqual(['flowId']);
    expect((await mailTo(email)).subject).toBe('이미 계정이 있어요');
    const [row] = await h.t.db.select().from(invites).where(eq(invites.id, invite.id));
    expect(row!.usedBy).toBeNull();
    expect((await post('signup/verify', { flowId: again.body.flowId, code: '12345678', device: d })).body.error.code).toBe('code_invalid');
  });

  it('코드는 다섯 번까지고, 다른 기기·만료·새 코드 뒤에는 죽는다', async () => {
    const email = newEmail();
    const d = device();
    const invite = await newInvite(h);
    const verify = (flowId: string, code: string, on: Device = d) => post('signup/verify', { flowId, code, device: on });
    const first = (await start(email, d, invite.token)).body.flowId;
    const code = await codeTo(email);
    expect((await verify(first, code, device())).status).toBe(400);
    for (let i = 0; i < 5; i++) await verify(first, wrong(code));
    expect((await verify(first, code)).body.error.code).toBe('code_invalid');

    later();
    const second = (await start(email, d, invite.token)).body.flowId;
    const secondCode = await codeTo(email);
    later();
    const third = (await start(email, d, invite.token)).body.flowId;
    expect((await verify(second, secondCode)).status).toBe(400);
    const thirdCode = await codeTo(email);
    h.clock.now += 10 * 60_000 + 1;
    expect((await verify(third, thirdCode)).status).toBe(400);
  });

  it('보내기는 60초에 한 번, 초대 하나로 주소 셋까지', async () => {
    const email = newEmail();
    const d = device();
    const invite = await newInvite(h);
    await start(email, d, invite.token);
    expect((await start(email, d, invite.token)).body.error).toMatchObject({ code: 'rate_limited', retryAfterSeconds: 60 });
    for (let i = 0; i < 2; i++) expect((await start(newEmail(), d, invite.token)).status).toBe(200);
    expect((await start(newEmail(), d, invite.token)).body.error.code).toBe('invite_limit');
  });

  it('확인 메일은 요청의 언어로 가고, 계정도 그 언어로 만들어진다', async () => {
    const invite = await newInvite(h);
    const d = device();
    const email = newEmail();
    const say = async (path: string, payload: object, language = 'en') =>
      (await h.app.inject({ method: 'POST', url: `/v1/auth/password/${path}`, payload, headers: { 'accept-language': language }, remoteAddress: newIp() })).json() as Body;
    const { flowId } = await say('signup/start', { email, device: d, inviteToken: invite.token });
    const mail = await mailTo(email);
    expect(mail.subject + mail.text).not.toMatch(/[가-힣]/);
    const code = /(\d{4}) (\d{4})/.exec(mail.text)!.slice(1).join('');
    const verified = await say('signup/verify', { flowId, code, device: d });
    const done = await say('signup/complete', { signupToken: verified.signupToken, password: PASSWORD, device: d });
    secrets.push(code, email, PASSWORD, done.trustToken, ...done.recoveryCodes);
    const [row] = await h.t.db.select({ locale: users.locale }).from(users).where(eq(users.id, done.user.id));
    expect(row!.locale).toBe('en');
    later();
    await say('reset/start', { email, device: device() }, 'ja');
    const reset = await mailTo(email);
    expect(reset.subject).toMatch(/[ぁ-ヿ一-鿿]/);
    expect(reset.subject + reset.text).not.toMatch(/[가-힣]/);
    secrets.push(/(\d{4}) (\d{4})/.exec(reset.text)!.slice(1).join(''));
    for (const made of [existsMail(email), newDeviceMail(email), passwordChangedMail(email), addedMail(email), addedElsewhereMail(email, email)])
      for (const locale of ['en', 'ja'] as const) expect(mailIn(locale, made).subject + mailIn(locale, made).text).not.toMatch(/[가-힣]/);
  });
});

describe('횟수 세기', () => {
  it('다 쓴 흐름의 입력은 주소의 하루 횟수를 더 쓰지 않는다', async () => {
    const email = newEmail();
    const d = device();
    const ip = newIp();
    const { flowId } = (await start(email, d)).body;
    const code = await codeTo(email);
    for (let i = 0; i < 55; i++) expect((await post('signup/verify', { flowId, code: wrong(code), device: d }, ip)).status).toBe(400);
  });

  it('하루 몫을 다 쓴 IP 의 요청은 주소의 다시 보내기 간격을 쓰지 않는다', async () => {
    let t = Math.ceil(Date.now() / DAY) * DAY;
    const limits = new AuthLimits(h.redis, () => t);
    const email = newEmail();
    const ip = newIp();
    for (let i = 0; i < 6; i++) {
      t += HOUR;
      expect(await limits.sendWait(email, ip)).toBeNull();
    }
    t += HOUR;
    expect(await limits.sendWait(email, ip)).toBeGreaterThan(0);
    expect(await limits.sendWait(email, newIp())).toBeNull();
  });

  it('IPv6 는 /64 로, IPv4 를 담은 꼴은 IPv4 로 센다', () => {
    expect(clientKey('2001:db8:1:2:aaaa::1')).toBe(clientKey('2001:0db8:0001:0002::9'));
    expect(clientKey('2001:db8:1:3::1')).not.toBe(clientKey('2001:db8:1:2::1'));
    expect(clientKey('::1')).toBe('0:0:0:0::/64');
    expect(clientKey('::ffff:192.0.2.1')).toBe('192.0.2.1');
    expect(clientKey('192.0.2.1')).toBe('192.0.2.1');
  });
});

describe('외부 로그인과의 사이', () => {
  it('subject 가 같은 이메일 계정으로 들어가지 않고, 새 외부 계정에 password 신원을 만들지 않는다', async () => {
    const me = await signup();
    const { verifier, challenge } = appPair();
    const r = await login(h, { challenge, sub: me.email, inviteToken: (await newInvite(h)).token });
    const redeemed = await h.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: { ticket: r.ticket, appVerifier: verifier, device: device() } });
    const userId = redeemed.json().user.id as string;
    expect(userId).not.toBe(me.userId);
    const rows = await h.t.db.select({ provider: authIdentities.provider }).from(authIdentities).where(eq(authIdentities.userId, userId));
    expect(rows).toEqual([{ provider: 'oidc' }]);
  });
});

describe('재설정', () => {
  const resetStart = (email: string, d: Device) => post('reset/start', { email, device: d });
  const reset = (body: object, ip?: string) => post('reset/complete', body, ip);
  const NEXT = 'brand-new-passphrase';
  const refresh = async (refreshToken: string) => (await h.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken } })).statusCode;

  it('메일 코드로 정하면 세션·믿는 기기·PC·금고 기한·도는 작업이 끊기고 이 기기만 들어온다', async () => {
    const me = await signup();
    const old = await post('login', { email: me.email, password: PASSWORD, device: me.d, trustToken: me.trustToken });
    later();
    const [pc] = await h.t.db.insert(pcs).values({ userId: me.userId, name: 'pc', pcPublicKey: 'k', phonePublicKey: 'p', cap: {}, version: '1' }).returning({ id: pcs.id });
    await h.t.db.insert(vaultKeys).values({ userId: me.userId, keyId: 'k', signPk: 's', logPk: 'l', accessUntil: new Date(h.clock.now + 3_600_000), takenByModel: 'Pixel', takenAt: new Date(h.clock.now) });
    const [task] = await h.t.db.insert(tasks).values({ userId: me.userId, status: 'running' }).returning({ id: tasks.id });
    const phones = await h.t.db
      .insert(phoneCalls)
      .values((['awaiting_approval', 'queued', 'completed'] as const).map((status) => ({ userId: me.userId, label: 'l', purpose: 'p', status })))
      .returning({ id: phoneCalls.id });

    const d = device();
    const { body } = await resetStart(me.email, d);
    const code = await codeTo(me.email);
    expect((await reset({ email: me.email, password: NEXT, flowId: body.flowId, code: wrong(code), device: d })).body.error.code).toBe('code_invalid');
    const done = await reset({ email: me.email, password: NEXT, flowId: body.flowId, code, device: d });
    secrets.push(NEXT, done.body.trustToken);
    expect(done.status).toBe(200);
    expect(done.body.user.id).toBe(me.userId);
    expect(done.body.keyTaken).toBe(true);
    expect(await refresh(old.body.refreshToken)).toBe(401);
    expect(await refresh(done.body.refreshToken)).toBe(200);
    expect((await h.t.db.select().from(pcs).where(eq(pcs.id, pc!.id)))[0]!.revokedAt).not.toBeNull();
    expect((await h.t.db.select().from(vaultKeys).where(eq(vaultKeys.userId, me.userId)))[0]!.accessUntil!.getTime()).toBe(h.clock.now);
    expect((await h.t.db.select().from(tasks).where(eq(tasks.id, task!.id)))[0]!.interrupt).toMatchObject({ kind: 'cancel' });
    const after = new Map((await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, me.userId))).map((p) => [p.id, p.status]));
    expect(phones.map((p) => after.get(p.id))).toEqual(['cancelled', 'cancelled', 'completed']);
    later();
    expect((await post('login', { email: me.email, password: PASSWORD, device: me.d })).body.error.code).toBe('credentials_invalid');
    expect((await post('login', { email: me.email, password: NEXT, device: me.d, trustToken: me.trustToken })).body.status).toBe('device_code_required');
  });

  it('메일 보내기 실패는 기록에만 남고 주소는 적지 않는다', async () => {
    const me = await signup();
    const ask = async (email: string) => {
      const res = await resetStart(email, device());
      await new Promise((r) => setImmediate(r));
      later();
      return [res.status, Object.keys(res.body)];
    };
    const from = printed.length;
    sender.failure = new MailError('connect');
    try {
      await ask(me.email);
      expect(await ask(me.email)).toEqual([200, ['flowId']]);
      expect(await ask(newEmail())).toEqual([200, ['flowId']]);
    } finally {
      sender.failure = null;
    }
    const logged = printed.slice(from).join('\n');
    expect(logged).toContain('"stage":"connect"');
    expect(logged).not.toContain(me.email);
  });

  it('없는 주소도 같은 답이고 메일은 없다', async () => {
    const email = newEmail();
    const d = device();
    const res = await resetStart(email, d);
    expect(res).toMatchObject({ status: 200, body: { flowId: expect.any(String) } });
    await new Promise((r) => setImmediate(r));
    expect(sender.sent.filter((m) => m.to === email)).toEqual([]);
    expect((await reset({ email, password: NEXT, flowId: res.body.flowId, code: '12345678', device: d })).body.error.code).toBe('code_invalid');
    expect((await reset({ email, password: NEXT, recoveryCode: 'ABCD-EFGH-JKMN', device: d })).body.error.code).toBe('code_invalid');
  });

  it('복구 코드는 메일 없이 한 번이고, 재설정하면 앞의 것이 모두 죽고 새 10개가 나온다', async () => {
    const me = await signup();
    const d = device();
    const done = await reset({ email: me.email, password: NEXT, recoveryCode: me.recovery[0], device: d });
    expect(done.body.keyTaken).toBe(false);
    expect(done.status).toBe(200);
    expect(done.body.recoveryCodes).toHaveLength(10);
    secrets.push(...done.body.recoveryCodes);
    for (const dead of [me.recovery[0], me.recovery[1]]) expect((await reset({ email: me.email, password: NEXT, recoveryCode: dead, device: d })).body.error.code).toBe('code_invalid');
  });

  it('틀린 복구 코드를 넣은 IP 만 막히고, account recover 의 코드는 그 한도를 건너뛴다', async () => {
    const me = await signup();
    const d = device();
    const ip = newIp();
    const wrongCode = { email: me.email, password: NEXT, recoveryCode: 'ABCD-EFGH-JKMN', device: d };
    for (let i = 0; i < 10; i++) await reset(wrongCode, ip);
    expect((await reset(wrongCode, ip)).status).toBe(429);
    const owner = await reset({ email: me.email, password: NEXT, recoveryCode: me.recovery[0], device: d });
    expect(owner.status).toBe(200);
    secrets.push(...owner.body.recoveryCodes);
    const lines: string[] = [];
    const run = (...args: string[]) => runAccount(args, { db: h.t.db, redis: h.redis, now: () => h.clock.now, print: (l) => lines.push(l) });
    expect(await run('recover', me.email.toUpperCase())).toBe(0);
    secrets.push(lines[0]!);
    h.clock.now += 16 * 60_000;
    expect((await reset({ email: me.email, password: NEXT, recoveryCode: lines[0], device: d }, ip)).status).toBe(429);
    lines.length = 0;
    await run('recover', me.email);
    expect((await reset({ email: me.email, password: NEXT, recoveryCode: lines[0], device: d }, ip)).status).toBe(200);
  });

  it('IP 하나는 하루에 재설정을 열다섯 번까지 시작한다', async () => {
    const ip = newIp();
    const d = device();
    const ask = () => post('reset/start', { email: newEmail(), device: d }, ip);
    for (let i = 0; i < 15; i++) expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(429);
  });
});

describe('로그인한 계정', () => {
  const call = async (token: string, method: 'GET' | 'POST', path: string, payload?: object) => {
    const res = await h.app.inject({ method, url: `/v1/auth/password/${path}`, headers: bearer({ accessToken: token }), ...(payload ? { payload } : {}), remoteAddress: newIp() });
    return { status: res.statusCode, body: res.json() as Body & { email: string | null; recoveryCodesLeft: number } };
  };

  it('외부 로그인 계정에 이메일 로그인을 더한다. 남의 주소는 「이미 계정이 있어요」 메일만 간다', async () => {
    const owner = await signup();
    const s = await newSession(h);
    const d = { ...device(), id: s.deviceId };
    expect((await call(s.accessToken, 'GET', 'status')).body).toEqual({ email: null, recoveryCodesLeft: 0 });
    const taken = await call(s.accessToken, 'POST', 'add', { email: owner.email, device: d });
    expect(taken.status).toBe(200);
    expect((await mailTo(owner.email)).subject).toBe('이미 계정이 있어요');

    const email = newEmail();
    secrets.push(email);
    const { body } = await call(s.accessToken, 'POST', 'add', { email, device: d });
    const done = await call(s.accessToken, 'POST', 'add/verify', { flowId: body.flowId, code: await codeTo(email), password: PASSWORD, device: d });
    expect(done.body.recoveryCodes).toHaveLength(10);
    secrets.push(done.body.trustToken, ...done.body.recoveryCodes);
    expect((await call(s.accessToken, 'GET', 'status')).body).toEqual({ email, recoveryCodesLeft: 10 });
    expect((await call(s.accessToken, 'POST', 'add', { email: newEmail(), device: d })).body.error.code).toBe('already_added');
    expect((await post('login', { email, password: PASSWORD, device: d, trustToken: done.body.trustToken })).body.accessToken).toBeTruthy();
  });

  it('이메일 로그인을 더하면 계정에 원래 있던 주소에도 알린다', async () => {
    const s = await newSession(h);
    const d = { ...device(), id: s.deviceId };
    const before = newEmail();
    const email = newEmail();
    secrets.push(before, email);
    await h.t.db.update(authIdentities).set({ email: before }).where(eq(authIdentities.userId, s.user.id));
    const { body } = await call(s.accessToken, 'POST', 'add', { email, device: d });
    const done = await call(s.accessToken, 'POST', 'add/verify', { flowId: body.flowId, code: await codeTo(email), password: PASSWORD, device: d });
    secrets.push(done.body.trustToken, ...done.body.recoveryCodes);
    expect((await mailTo(before)).text).toContain(email);
  });

  it('오래된 로그인으로는 더하지 못한다', async () => {
    const s = await newSession(h);
    const keys = await h.redis.keys('pickle:fresh-login:*');
    if (keys.length) await h.redis.del(...keys);
    expect((await call(s.accessToken, 'POST', 'add', { email: newEmail(), device: device() })).body.error.code).toBe('reauth_required');
  });

  it('비밀번호를 바꾸면 이 세션만 남는다. 복구 코드는 다시 만들면 앞의 것이 죽는다', async () => {
    const me = await signup();
    const other = await post('login', { email: me.email, password: PASSWORD, device: me.d, trustToken: me.trustToken });
    const d = device();
    const asked = await post('login', { email: me.email, password: PASSWORD, device: d });
    const mine = await post('login/verify', { flowId: asked.body.flowId, code: await codeTo(me.email), device: d });
    const NEXT = 'another-long-passphrase';
    secrets.push(NEXT);
    expect((await call(mine.body.accessToken, 'POST', 'change', { currentPassword: 'nope-nope-nope', password: NEXT })).body.error.code).toBe('password_invalid');
    const done = await call(mine.body.accessToken, 'POST', 'change', { currentPassword: PASSWORD, password: NEXT });
    expect(done.body.trustToken).toBeTruthy();
    expect(done.body.recoveryCodes).toHaveLength(10);
    secrets.push(...done.body.recoveryCodes);
    const refresh = async (refreshToken: string) => (await h.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken } })).statusCode;
    expect(await refresh(other.body.refreshToken)).toBe(401);
    expect(await refresh(mine.body.refreshToken)).toBe(200);

    const fresh = await call(mine.body.accessToken, 'POST', 'recovery-codes', { password: NEXT });
    expect(fresh.body.recoveryCodes).toHaveLength(10);
    later();
    expect((await post('reset/complete', { email: me.email, password: PASSWORD, recoveryCode: me.recovery[0], device: d })).body.error.code).toBe('code_invalid');
  });

  it('account list·logout', async () => {
    const me = await signup();
    const s = await post('login', { email: me.email, password: PASSWORD, device: me.d, trustToken: me.trustToken });
    const lines: string[] = [];
    const run = (...args: string[]) => runAccount(args, { db: h.t.db, redis: h.redis, now: () => h.clock.now, print: (l) => lines.push(l) });
    expect(await run('list')).toBe(0);
    expect(lines.find((l) => l.startsWith(me.userId))).toContain(`${me.email}\tpassword`);
    expect(await run('logout', me.userId)).toBe(0);
    expect((await h.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: s.body.refreshToken } })).statusCode).toBe(401);
    expect((await post('reset/complete', { email: me.email, password: PASSWORD, recoveryCode: me.recovery[0], device: me.d })).body.error.code).toBe('code_invalid');
    expect(await run('logout', 'nobody')).toBe(1);
  });
});

describe('로그인', () => {
  const login = (email: string, d: Device, extra: object = {}, ip?: string) => post('login', { email, password: PASSWORD, device: d, ...extra }, ip);

  it('믿는 기기는 바로 세션, 토큰 없는 기기는 메일 코드를 거쳐 알림 메일이 간다', async () => {
    const me = await signup();
    expect((await login(me.email.toUpperCase(), me.d, { trustToken: me.trustToken })).body.accessToken).toEqual(expect.any(String));
    // 기기 id 만으로는 믿지 않는다.
    const asked = await login(me.email, me.d);
    expect(asked.body).toMatchObject({ status: 'device_code_required', mail: true });
    const code = await codeTo(me.email);
    expect((await post('login/verify', { flowId: asked.body.flowId, code: wrong(code), device: me.d })).status).toBe(400);
    const done = await post('login/verify', { flowId: asked.body.flowId, code, device: me.d });
    expect(done.body).toMatchObject({ user: { id: me.userId }, trustToken: expect.any(String) });
    expect((await mailTo(me.email)).subject).toBe('새 기기에서 로그인했어요');
    expect((await post('login/verify', { flowId: asked.body.flowId, code, device: me.d })).status).toBe(400);
  });

  it('확인하는 사이에 비밀번호가 바뀌면 옛 비밀번호로는 세션이 생기지 않는다', async () => {
    const me = await signup();
    let pending!: ReturnType<typeof login>;
    // 사용자 행을 잠근 채 로그인을 보내고, 그 요청이 잠금에서 기다리는 것을 본 뒤에 비밀번호를 바꾼다.
    await h.t.db.transaction(async (tx) => {
      await lockUser(tx, me.userId);
      pending = login(me.email, me.d, { trustToken: me.trustToken });
      await vi.waitFor(async () => {
        const waiting = await h.t.db.execute(sql`select 1 from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%for no key update%'`);
        expect(waiting.rows.length).toBeGreaterThan(0);
      });
      await setPasswordHash(tx, me.userId, 'changed', new Date(h.clock.now));
    });
    expect((await pending).body.error.code).toBe('credentials_invalid');
  });

  it('없는 주소와 틀린 비밀번호의 답이 같다', async () => {
    const { email, d } = await signup();
    const bad = await post('login', { email, password: 'wrong-password-1', device: d });
    const none = await post('login', { email: newEmail(), password: 'wrong-password-1', device: d });
    expect(none).toEqual(bad);
    expect(bad.status).toBe(401);
  });

  it('복구 코드는 메일 코드 대신 한 번만 쓴다', async () => {
    const me = await signup();
    const use = async (recoveryCode: string) => {
      const d = device();
      later();
      const { body } = await login(me.email, d);
      return post('login/verify', { flowId: body.flowId, recoveryCode, device: d });
    };
    expect((await use(me.recovery[0]!.toLowerCase())).status).toBe(200);
    expect((await use(me.recovery[0]!)).body.error.code).toBe('code_invalid');
  });

  it('틀린 비밀번호를 열 번 넣으면 429. 믿는 기기의 주인은 잠기지 않는다', async () => {
    const me = await signup();
    const ip = newIp();
    for (let i = 0; i < 10; i++) await post('login', { email: me.email, password: 'wrong-password-1', device: device() }, ip);
    expect((await login(me.email, device(), {}, ip)).status).toBe(429);
    expect((await login(me.email, me.d, { trustToken: me.trustToken }, ip)).status).toBe(200);
  });

  it('메일이 고장 나면 로그인은 있는 주소에 flowId 와 mail: false 를, 가입 시작은 503 을 준다', async () => {
    const me = await signup();
    const down = vi.spyOn(MailService.prototype, 'healthy', 'get').mockReturnValue(false);
    try {
      const d = device();
      const asked = await login(me.email, d);
      expect(asked.body).toMatchObject({ status: 'device_code_required', mail: false });
      expect((await post('login/verify', { flowId: asked.body.flowId, recoveryCode: me.recovery[1], device: d })).status).toBe(200);
      expect((await start(newEmail(), device())).body.error.code).toBe('mail_unavailable');
    } finally {
      down.mockRestore();
    }
  });
});

/** 외부 로그인 계정에 이메일 로그인을 더한다. */
async function added() {
  const s = await newSession(h);
  const d = { ...device(), id: s.deviceId };
  const email = newEmail();
  const call = async (path: string, payload: object) => (await h.app.inject({ method: 'POST', url: `/v1/auth/password/${path}`, headers: bearer(s), payload, remoteAddress: newIp() })).json() as Body;
  const { flowId } = await call('add', { email, device: d });
  const done = await call('add/verify', { flowId, code: await codeTo(email), password: PASSWORD, device: d });
  secrets.push(email, done.trustToken, ...done.recoveryCodes);
  later();
  return { s, d, email, userId: s.user.id, trustToken: done.trustToken };
}

const openCall = async (token: string) => {
  const res = await h.app.inject({ method: 'POST', url: '/v1/calls', headers: bearer({ accessToken: token }) });
  expect(res.statusCode).toBe(200);
  return res.json().callId as string;
};
const callStatus = async (id: string) => (await h.t.db.select({ status: calls.status }).from(calls).where(eq(calls.id, id)))[0]!.status;
const hangUp = (userId: string) => h.t.db.update(calls).set({ status: 'ended' }).where(eq(calls.userId, userId));
const account = async (...args: string[]) => {
  const lines: string[] = [];
  const code = await runAccount(args, { db: h.t.db, redis: h.redis, now: () => h.clock.now, print: (l) => lines.push(l), rooms, mail: sender });
  return { code, lines };
};

describe('재설정하면 사용자 없이 도는 것을 멈춘다', () => {
  const NEXT = 'another-new-passphrase';
  const seed = async (userId: string) => {
    const base = { userId, madeBy: 'user' as const, title: 't', rule: { every: 'daily', time: '09:00' } };
    const [on, mine] = await h.t.db
      .insert(schedules)
      .values([{ ...base, kind: 'reminder', nextAt: new Date(h.clock.now + 60_000) }, { ...base, kind: 'reminder', state: 'paused' }])
      .returning({ id: schedules.id });
    const auto = { userId, title: 't', instruction: 'i', trigger: { type: 'cycle', every: 'hours', hours: 6 } as const, action: 'task' as const, options: {} };
    const [watching, stopped, waitsLogin] = await h.t.db
      .insert(automations)
      .values([{ ...auto, nextCheckAt: new Date(h.clock.now) }, { ...auto, state: 'paused', pausedReason: 'user' }, { ...auto, state: 'paused', pausedReason: 'login' }])
      .returning({ id: automations.id });
    const [queued] = await h.t.db.insert(scheduleRuns).values({ scheduleId: on!.id, slot: new Date(h.clock.now), status: 'queued' }).returning({ id: scheduleRuns.id });
    const [running] = await h.t.db.insert(scheduleRuns).values({ automationId: watching!.id, slot: new Date(h.clock.now), status: 'running' }).returning({ id: scheduleRuns.id });
    await h.t.db.insert(permissionRules).values({ userId, no: 1, text: '우유는 묻지 말고 담아' });
    return { on: on!.id, mine: mine!.id, watching: watching!.id, stopped: stopped!.id, waitsLogin: waitsLogin!.id, runs: [queued!.id, running!.id] };
  };
  const scheduleOf = async (id: string) => (await h.t.db.select().from(schedules).where(eq(schedules.id, id)))[0]!;
  const autoOf = async (id: string) => (await h.t.db.select().from(automations).where(eq(automations.id, id)))[0]!;
  const notices = async (userId: string) => (await h.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId))).map((m) => (m.body as { text: string }).text);

  it('예약·자동화·「항상 허락」은 지우지 않고 멈추며, 하나씩 다시 켠다. 스스로 끈 것은 그대로다', async () => {
    const me = await signup();
    const x = await seed(me.userId);
    const done = await post('reset/complete', { email: me.email, password: NEXT, recoveryCode: me.recovery[0], device: me.d });
    secrets.push(NEXT, done.body.trustToken);
    expect(done.status).toBe(200);

    expect(await scheduleOf(x.on)).toMatchObject({ state: 'paused', pausedReason: 'reset', nextAt: null, deletedAt: null });
    expect(await scheduleOf(x.mine)).toMatchObject({ state: 'paused', pausedReason: null });
    for (const id of [x.watching, x.waitsLogin]) expect(await autoOf(id)).toMatchObject({ state: 'paused', pausedReason: 'reset', nextCheckAt: null });
    expect(await autoOf(x.stopped)).toMatchObject({ pausedReason: 'user' });
    for (const id of x.runs) expect((await h.t.db.select().from(scheduleRuns).where(eq(scheduleRuns.id, id)))[0]!.status).toBe('cancelled');
    expect(await notices(me.userId)).toEqual(['비밀번호를 다시 정해서 예약·자동화 3개와 「항상 허락」 1개를 멈춰 뒀어요. 필요한 것만 다시 켜 주세요.']);

    const mine = (method: 'GET' | 'PATCH' | 'POST' | 'DELETE', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(done.body), ...(payload ? { payload } : {}) });
    const rules = (await mine('GET', '/v1/rules')).json() as { rules: unknown[]; paused: Array<{ id: string; confirmable: boolean }> };
    expect(rules).toMatchObject({ rules: [], paused: [{ text: '우유는 묻지 말고 담아', confirmable: true }] });
    expect((await mine('POST', `/v1/rules/${rules.paused[0]!.id}/resume`)).statusCode).toBe(204);
    expect((await mine('GET', '/v1/rules')).json().paused).toEqual([]);
    const on = await mine('PATCH', `/v1/schedules/${x.on}`, { state: 'on', version: (await scheduleOf(x.on)).version });
    expect(on.statusCode).toBe(200);
    expect(await scheduleOf(x.on)).toMatchObject({ state: 'on', pausedReason: null });
  });

  it('로그인한 채 바꾸면 멈추지 않는다', async () => {
    const me = await signup();
    const x = await seed(me.userId);
    const s = await post('login', { email: me.email, password: PASSWORD, device: me.d, trustToken: me.trustToken });
    const res = await h.app.inject({ method: 'POST', url: '/v1/auth/password/change', headers: bearer(s.body), payload: { currentPassword: PASSWORD, password: NEXT } });
    expect(res.statusCode).toBe(200);
    expect(await scheduleOf(x.on)).toMatchObject({ state: 'on' });
    expect(await autoOf(x.watching)).toMatchObject({ state: 'on' });
    expect((await h.t.db.select().from(permissionRules).where(eq(permissionRules.userId, me.userId)))[0]!.pausedAt).toBeNull();
    expect(await notices(me.userId)).toEqual([]);
  });
});

describe('끊기는 세션의 통화', () => {
  const NEXT = 'yet-another-passphrase';
  const two = async () => {
    const me = await signup();
    const here = await post('login', { email: me.email, password: PASSWORD, device: me.d, trustToken: me.trustToken });
    later();
    // 다른 기기의 세션.
    const d = device();
    const { body } = await post('login', { email: me.email, password: PASSWORD, device: d });
    const there = await post('login/verify', { flowId: body.flowId, code: await codeTo(me.email), device: d });
    later();
    return { me, here: here.body.accessToken, there: there.body.accessToken };
  };
  const change = (token: string) => h.app.inject({ method: 'POST', url: '/v1/auth/password/change', headers: bearer({ accessToken: token }), payload: { currentPassword: PASSWORD, password: NEXT } });
  const logout = (token: string) => h.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer({ accessToken: token }) });

  it('바꾸면 다른 기기의 통화만 끊고 이 기기의 것은 남긴다', async () => {
    const a = await two();
    const theirs = await openCall(a.there);
    expect((await change(a.here)).statusCode).toBe(200);
    expect(await callStatus(theirs)).toBe('ended');

    const b = await two();
    const mine = await openCall(b.here);
    expect((await change(b.here)).statusCode).toBe(200);
    expect(await callStatus(mine)).toBe('starting');
    await hangUp(b.me.userId);
  });

  it('로그아웃은 그 세션의 통화만 끊는다', async () => {
    const a = await two();
    const mine = await openCall(a.here);
    expect((await logout(a.there)).statusCode).toBe(204);
    expect(await callStatus(mine)).toBe('starting');
    expect((await logout(a.here)).statusCode).toBe(204);
    expect(await callStatus(mine)).toBe('ended');
  });

  it('LiveKit 이 답하지 않거나 거절해도 바꾸기·로그아웃은 된다', async () => {
    const remove = vi.spyOn(rooms, 'deleteRoom');
    remove.mockImplementation(() => new Promise(() => {}));
    const a = await two();
    const theirs = await openCall(a.there);
    expect((await change(a.here)).statusCode).toBe(200);
    expect(await callStatus(theirs)).toBe('ended');

    remove.mockImplementation(() => Promise.reject(new Error('down')));
    const b = await two();
    const mine = await openCall(b.here);
    expect((await logout(b.here)).statusCode).toBe(204);
    expect(await callStatus(mine)).toBe('ended');
    remove.mockRestore();
  });

  it('account logout 은 통화도 끊는다', async () => {
    const a = await two();
    const mine = await openCall(a.here);
    expect((await account('logout', a.me.userId)).code).toBe(0);
    expect(await callStatus(mine)).toBe('ended');
  });
});

describe('account remove-email', () => {
  it('다른 로그인이 없는 계정과 없는 주소는 거절한다', async () => {
    const me = await signup();
    expect((await account('remove-email', me.email)).code).toBe(1);
    expect((await account('remove-email', newEmail())).code).toBe(1);
    expect((await post('login', { email: me.email, password: PASSWORD, device: me.d, trustToken: me.trustToken })).body.accessToken).toBeTruthy();
  });

  it('비밀번호·복구 코드·믿는 기기·그 방법의 세션을 지우고 남은 주소로 알린다', async () => {
    const me = await added();
    const other = (await h.t.db.select().from(authIdentities).where(eq(authIdentities.userId, me.userId))).find((i) => i.provider !== 'password')!;
    const d = device();
    const flow = await post('login', { email: me.email, password: PASSWORD, device: d });
    const signedIn = await post('login/verify', { flowId: flow.body.flowId, code: await codeTo(me.email), device: d });
    const theirs = await openCall(signedIn.body.accessToken);
    // 2단계를 기다리던 로그인.
    const waiting = (method: string) => ({ id: randomUUID(), userId: me.userId, deviceId: randomUUID(), model: 'Pixel', appVersion: '1.0', method, createdAt: new Date(h.clock.now), expiresAt: new Date(h.clock.now + 600_000) });
    await h.t.db.insert(mfaChallenges).values([waiting('password'), waiting('oidc')]);

    expect((await account('remove-email', me.email)).code).toBe(0);
    expect((await h.t.db.select().from(mfaChallenges).where(eq(mfaChallenges.userId, me.userId))).map((c) => c.method)).toEqual(['oidc']);
    expect((await h.t.db.select().from(authIdentities).where(eq(authIdentities.userId, me.userId))).map((i) => i.provider)).toEqual([other.provider]);
    for (const table of [passwordCredentials, recoveryCodes, trustedDevices]) expect(await h.t.db.select().from(table).where(eq(table.userId, me.userId))).toEqual([]);
    const live = await h.t.db.select().from(sessions).where(eq(sessions.userId, me.userId));
    expect(live.filter((s) => !s.revokedAt).map((s) => s.method)).not.toContain('password');
    expect(live.filter((s) => s.method === 'oidc').every((s) => !s.revokedAt)).toBe(true);
    expect(await callStatus(theirs)).toBe('ended');
    if (other.email) expect((await mailTo(other.email)).subject).toBe('이메일 로그인을 지웠어요');
  });
});

describe('로그와 설정', () => {
  it('DB 오류를 포함해 주소·코드·비밀번호·토큰이 로그에 남지 않는다', async () => {
    const email = newEmail();
    secrets.push(email);
    const [u] = await h.t.db.insert(users).values({}).returning({ id: users.id });
    await h.t.db.insert(authIdentities).values({ userId: u!.id, provider: 'password', subject: email });
    const broken = vi.spyOn(h.t.db, 'select').mockImplementationOnce(() => {
      throw new Error(`query failed: ${email} ${PASSWORD}`);
    });
    expect((await post('login', { email, password: PASSWORD, device: device() })).body.error.code).toBe('server_error');
    broken.mockRestore();
    expect(printed.some((line) => line.includes('login_error'))).toBe(true);
    const all = printed.join('\n');
    expect(secrets.filter((s) => all.includes(s))).toEqual([]);
  });

  it('password 를 켜면 MAIL_PRESET 이 필수고, 방식 설명에 초대 여부가 나온다', async () => {
    expect(() => loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'password' })).toThrow('MAIL_PRESET');
    const methods = (await h.app.inject('/v1/auth/methods')).json();
    expect(methods.methods[1]).toEqual({ type: 'password', signup: true, inviteRequired: true });
  });
});
