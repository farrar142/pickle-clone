// 전화번호 가입·로그인, 번호를 바꿀 수 있는 기기, 로그인 때의 기기·설치 확인(명세 21 §16.27).
import { randomInt, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { authIdentities, hashInviteCode, mfaBackupCodes, sessions, signupWaitlist, users, verifiedPhones, consumeInvite, invites } from '@pickle/db';
import { phoneMatchHash, sealVerifiedNumber, sweepPhoneRecords } from '@pickle/events';
import { mobileNumberOf } from '@pickle/protocol';
import { loadConfig } from '../src/config.js';
import { admitWaitlist } from '../src/waitlist.js';
import { GUARDED } from '../src/login/integrity.js';
import { TERMS_VERSION } from '../src/routes/onboarding.js';
import { totpAt, totpStep } from '../src/mfa/totp.js';
import { appPair, bearer, createHarness, login, newInvite, newSession, TEST_ENV, type Harness } from './helpers.js';
import { ensureContactId } from '../src/routes/contacts.js';

const texts: Array<{ to: string; text: string }> = [];
const notices: Array<{ kind: string; userId: string }> = [];
const printed: string[] = [];
const config = loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,phone', SMS_PROVIDER: 'stub', SMS_COUNTRIES: '82,1', SMS_DAILY_CAP: '100000', SMS_MONTHLY_CAP: '100000' });
const deps = {
  smsSender: { send: async (to: string, text: string) => (texts.push({ to, text }), { ok: true }) } as never,
  noticeQueue: { add: async (_n: string, job: { kind: string; userId: string }) => void notices.push(job) } as never,
};
let h: Harness;

beforeAll(async () => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args) => void printed.push(args.map(String).join(' ')));
  h = await createHarness({ loginMethods: config.loginMethods, sms: config.sms }, deps);
});
afterAll(async () => {
  await h.close();
  vi.restoreAllMocks();
});

const ip = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
const device = () => ({ id: randomUUID(), model: 'Pixel', appVersion: '1.0' });
type Device = ReturnType<typeof device>;
const mobile = () => `010${randomInt(10_000_000, 99_999_999)}`;
const post = (url: string, payload: unknown, headers: Record<string, string> = {}) => h.app.inject({ method: 'POST', url, payload: payload as object, headers, remoteAddress: ip() });
const lastCode = () => /\d{6}/.exec(texts.at(-1)!.text)![0];
const otherThan = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

async function askCode(number: string, dev: Device, country = '82') {
  // 같은 번호에 잇달아 청하면 기다려야 한다.
  h.clock.now += 11 * 60_000;
  return post('/v1/auth/phone/codes', { number, country, device: dev });
}
async function phoneLogin(number: string, dev: Device = device(), over: Record<string, unknown> = {}) {
  const country = (over.country as string | undefined) ?? '82';
  const codeId = (await askCode(number, dev, country)).json().codeId as string;
  const { invited, ...rest } = over;
  // 초대 토큰은 10분짜리라 시각을 당긴 뒤에 만든다.
  const inviteToken = invited ? (await newInvite(h)).token : undefined;
  return post('/v1/auth/phone/login', { codeId, code: lastCode(), number, country, device: dev, inviteToken, ...rest });
}
/** 번호로 가입한 계정과 그 첫 기기. */
async function signUp(number = mobile()) {
  const dev = device();
  const res = await phoneLogin(number, dev, { invited: true });
  expect(res.statusCode).toBe(200);
  return { number, dev, session: res.json() as { accessToken: string; user: { id: string } } };
}
const addNumber = async (userId: string, number: string) =>
  h.t.db.insert(verifiedPhones).values({ userId, numberHash: phoneMatchHash(h.config.phonebookKey!, number), record: sealVerifiedNumber({ secret: h.config.phonebookKey!, userId, number }) });
const changeNumber = (session: { accessToken: string }, number: string) => post('/v1/me/verified-phone/codes', { number, discoverable: true }, bearer(session));
const error = (res: { statusCode: number; json(): { error?: { code: string } } }) => [res.statusCode, res.json().error?.code];

describe('전화번호 가입·로그인', () => {
  it('서버가 알리는 방식에 받는 나라와 함께 나온다', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/v1/auth/methods' });
    expect(res.json().methods).toContainEqual({ type: 'phone', countries: ['82', '1'] });
  });

  it('초대로 가입하고, 다음부터 그 번호로 같은 계정에 들어가며 다른 기기에 알린다', async () => {
    const a = await signUp();
    expect(await h.t.db.select({ provider: authIdentities.provider }).from(authIdentities).where(eq(authIdentities.userId, a.session.user.id))).toEqual([{ provider: 'phone' }]);
    const before = notices.length;
    const again = await phoneLogin(a.number);
    expect(again.json().user.id).toBe(a.session.user.id);
    expect(notices.slice(before)).toContainEqual({ kind: 'new_login', userId: a.session.user.id });
  });

  it('국가 번호를 고르고, 지원하지 않는 나라는 알린다', async () => {
    const res = await phoneLogin('415 555 0100', device(), { country: '1', invited: true });
    expect(res.statusCode).toBe(200);
    expect(texts.at(-1)!.to).toBe('+14155550100');
    expect(error(await askCode(mobile(), device(), '44'))).toEqual([400, 'country_unsupported']);
    expect(error(await askCode('021234567', device()))).toEqual([400, 'invalid_number']);
  });

  it('번호가 등록돼 있는지는 코드를 통과하기 전의 답에 드러나지 않는다', async () => {
    const a = await signUp();
    const shape = async (number: string) => {
      const res = await askCode(number, device());
      return [res.statusCode, Object.keys(res.json()).sort()];
    };
    expect(await shape(a.number)).toEqual(await shape(mobile()));
  });

  it('초대 없이는 가입하지 않는다. 적어만 둔 번호는 로그인에 쓰지 않는다', async () => {
    expect(error(await phoneLogin(mobile()))).toEqual([403, 'invite_required']);
  });

  it('코드는 다섯 번까지 틀릴 수 있고 한 번만 쓴다', async () => {
    const a = await signUp();
    const dev = device();
    const codeId = (await askCode(a.number, dev)).json().codeId;
    const code = lastCode();
    const send = (given: string) => post('/v1/auth/phone/login', { codeId, code: given, number: a.number, country: '82', device: dev });
    for (let i = 0; i < 5; i++) expect(error(await send(otherThan(code)))).toEqual([400, 'code_wrong']);
    expect(error(await send(code))).toEqual([410, 'code_expired']);

    const next = (await askCode(a.number, dev)).json().codeId;
    const body = { codeId: next, code: lastCode(), number: a.number, country: '82', device: dev };
    expect((await post('/v1/auth/phone/login', body)).statusCode).toBe(200);
    expect(error(await post('/v1/auth/phone/login', body))).toEqual([410, 'code_expired']);
    expect(printed.join('\n')).not.toContain(code);
    expect(printed.join('\n')).not.toContain(a.number);
  });

  it('외부 로그인 계정도 인증한 번호로 들어가고, 번호를 지우면 바로 못 들어간다', async () => {
    const s = await newSession(h);
    const number = mobile();
    await addNumber(s.user.id, number);
    expect((await phoneLogin(number)).json().user.id).toBe(s.user.id);
    await h.t.db.delete(verifiedPhones).where(eq(verifiedPhones.userId, s.user.id));
    expect(error(await phoneLogin(number))).toEqual([403, 'invite_required']);
  });

  it('2단계를 켠 계정은 번호로 들어와도 묻고, 문자 코드는 고를 수 없다', async () => {
    const s = await newSession(h);
    const number = mobile();
    await addNumber(s.user.id, number);
    const { secret } = (await post('/v1/mfa/totp', {}, bearer(s))).json();
    expect((await post('/v1/mfa/totp/confirm', { code: totpAt(secret, totpStep(h.clock.now)) }, bearer(s))).statusCode).toBe(200);
    expect((await post('/v1/mfa/sms', {}, bearer(s))).statusCode).toBeLessThan(500);

    // 옛 앱(`mfa` 를 안 보냄)에는 업데이트 안내다.
    expect(error(await phoneLogin(number))).toEqual([403, 'mfa_required']);
    const dev = device();
    const first = (await phoneLogin(number, dev, { mfa: true })).json();
    expect(first).toMatchObject({ status: 'mfa_required', mfa: { methods: ['totp'], defaultMethod: 'totp' } });
    expect(first).not.toHaveProperty('accessToken');
    expect(error(await post('/v1/auth/mfa/sms', { token: first.mfa.token, device: dev }))).toEqual([503, 'sms_unavailable']);
  });
});

describe('번호를 바꿀 수 있는 기기', () => {
  it('번호로만 가입한 계정은 7일 지난 기기에서만 바꾸고, 지울 수는 없다', async () => {
    const a = await signUp();
    expect(error(await changeNumber(a.session, mobile()))).toEqual([403, 'number_device_new']);
    h.clock.now += 7 * 24 * 3600_000;
    const old = (await phoneLogin(a.number, a.dev)).json();
    expect((await changeNumber(old, mobile())).statusCode).toBe(200);
    expect(error(await h.app.inject({ method: 'DELETE', url: '/v1/me/verified-phone', headers: bearer(old) }))).toEqual([409, 'number_is_login']);

    // 나중에 이메일 로그인을 더해도 번호 가입 계정의 규칙이다.
    await h.t.db.insert(authIdentities).values({ userId: a.session.user.id, provider: 'password', subject: `${randomUUID()}@example.com` });
    const fresh = (await phoneLogin(a.number)).json();
    expect(error(await changeNumber(fresh, mobile()))).toEqual([403, 'number_device_new']);
  });

  it('외부 로그인으로 가입한 계정은 그 로그인으로 들어온 기기에서만 바꾼다', async () => {
    const s = await newSession(h);
    const number = mobile();
    await addNumber(s.user.id, number);
    const byPhone = (await phoneLogin(number)).json();
    const refused = await changeNumber(byPhone, mobile());
    expect(error(refused)).toEqual([403, 'number_other_login']);
    expect(refused.json().error.login).toBe('google');
    expect((await changeNumber(s, mobile())).statusCode).toBe(200);
  });
});

describe('설정', () => {
  it('문자 업체가 없으면 전화번호 로그인을 보이지 않는다', async () => {
    expect(loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,phone' }).loginMethods).toEqual(['oidc']);
    expect(loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'phone' }).loginMethods).toEqual(['oidc']);
    expect(config.loginMethods).toEqual(['oidc', 'phone']);
  });

  it('기기 확인은 켠 서버만 막는다', async () => {
    const redeem = async (target: Harness, headers: Record<string, string>) => {
      const { verifier, challenge } = appPair();
      const r = await login(target, { challenge, sub: `i-${randomUUID()}`, inviteToken: (await newInvite(target)).token });
      return target.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: { ticket: r.ticket, appVerifier: verifier, device: device() }, headers });
    };
    // 기본은 꺼짐이라 옛 앱이 그대로 들어온다.
    expect(config.integrity).toBeNull();
    expect((await redeem(h, {})).statusCode).toBe(200);

    const on = await createHarness({ integrity: loadConfig({ ...TEST_ENV, INTEGRITY_CHECK: 'stub' }).integrity }, deps);
    try {
      for (const [token, code] of [['stub:untrusted', 'integrity_untrusted'], ['stub:not_store', 'integrity_not_store'], ['stub:outdated', 'integrity_outdated'], [null, 'integrity_unsupported']] as const) {
        expect(error(await redeem(on, token ? { 'x-pickle-integrity': token } : {}))).toEqual([403, code]);
      }
      expect((await redeem(on, { 'x-pickle-integrity': 'stub:ok' })).statusCode).toBe(200);
      // 비밀번호를 다시 정하며 들어오는 길도 확인한다(그 길이 켜진 서버).
      expect(GUARDED).toContain('/v1/auth/password/reset/complete');
    } finally {
      await on.close();
    }
  });
});

describe('오래 쓰지 않은 계정의 번호 로그인', () => {
  const longAfter = () => void (h.clock.now += (h.config.phoneLoginDormantDays + 1) * 86_400_000);

  it('다른 로그인 수단이 있으면 그 방법을 알리고 세션을 만들지 않는다', async () => {
    const a = await signUp();
    const { userId, provider } = { userId: a.session.user.id, provider: h.config.oidc[0]!.subjectKey };
    await h.t.db.insert(authIdentities).values({ userId, provider, subject: randomUUID() });
    longAfter();
    const res = await phoneLogin(a.number);
    expect(error(res)).toEqual([403, 'number_login_other']);
    expect(res.json().error.login).toBe(h.config.oidc[0]!.buttons[0]!.id);
    expect(await h.t.db.select().from(sessions).where(eq(sessions.userId, userId))).toHaveLength(1);
  });

  it('번호뿐인 계정은 남은 복구 코드가 있으면 그것을 넣어야 들어온다', async () => {
    const a = await signUp();
    const userId = a.session.user.id;
    await h.t.db.insert(mfaBackupCodes).values({ userId, codeHash: hashInviteCode('AAAA-BBBB') });
    longAfter();
    const dev = device();
    const res = await phoneLogin(a.number, dev, { mfa: true });
    expect(res.json()).toMatchObject({ status: 'mfa_required', mfa: { methods: [] } });
    const done = await post('/v1/auth/mfa/verify', { token: res.json().mfa.token, backupCode: 'AAAA-BBBB', device: dev });
    expect(done.json().user.id).toBe(userId);
  });

  it('번호뿐인 계정은 로그인한 다른 기기가 있으면 그 승인을 받는다', async () => {
    const a = await signUp();
    longAfter();
    await h.t.db.update(sessions).set({ expiresAt: new Date(h.clock.now + 86_400_000) }).where(eq(sessions.userId, a.session.user.id));
    const res = await phoneLogin(a.number, device(), { mfa: true });
    expect(res.json()).toMatchObject({ status: 'mfa_required', mfa: { methods: [] } });
  });

  it('번호뿐이고 복구 코드도 로그인한 기기도 없으면 지금처럼 들어온다', async () => {
    const a = await signUp();
    longAfter();
    const res = await phoneLogin(a.number, device(), { mfa: true });
    expect(res.json().user.id).toBe(a.session.user.id);
  });
});

describe('가입 대기 신청', () => {
  const apply = async (number: string) => {
    const codeId = (await askCode(number, device())).json().codeId as string;
    return post('/v1/waitlist', { codeId, code: lastCode(), number, country: '82' });
  };
  const rows = () => h.t.db.select().from(signupWaitlist);

  it('번호 인증을 거친 것만 받고 거두면 지운다', async () => {
    const number = mobile();
    const codeId = (await askCode(number, device())).json().codeId as string;
    expect(error(await post('/v1/waitlist', { codeId, code: otherThan(lastCode()), number, country: '82' }))).toEqual([400, 'code_wrong']);
    const before = (await rows()).length;

    const { token } = (await apply(number)).json();
    expect(await rows()).toHaveLength(before + 1);
    expect((await h.app.inject({ method: 'DELETE', url: '/v1/waitlist', payload: { token: `${token}x` } })).statusCode).toBe(400);
    expect((await h.app.inject({ method: 'DELETE', url: '/v1/waitlist', payload: { token } })).statusCode).toBe(204);
    expect(await rows()).toHaveLength(before);
  });

  it('가입한 번호도 답이 같고, 알린 뒤 계정이 생기면 지운다', async () => {
    const member = await phoneLogin(mobile(), device(), { invited: true });
    expect(member.statusCode).toBe(200);
    const joined = mobile();
    await phoneLogin(joined, device(), { invited: true });
    const before = (await rows()).length;
    const answer = await apply(joined);
    expect([answer.statusCode, Object.keys(answer.json())]).toEqual([200, ['token']]);
    expect(await rows()).toHaveLength(before);

    const waiting = mobile();
    await apply(waiting);
    const sent = await admitWaitlist({ db: h.t.db, send: deps.smsSender, secret: h.config.phonebookKey!, publicBaseUrl: 'https://pickle.test', count: 100, now: new Date(h.clock.now) });
    expect(sent!.sent).toBeGreaterThan(0);
    const code = /\/join\/(\S+)/.exec(texts.at(-1)!.text)![1]!;
    // 시각을 당긴 뒤에 초대를 확인해야 초대 토큰이 살아 있다.
    const codeId = (await askCode(waiting, device())).json().codeId as string;
    const checked = await post('/v1/invites/check', { code });
    const login = await post('/v1/auth/phone/login', { codeId, code: lastCode(), number: waiting, country: '82', device: device(), inviteToken: checked.json().inviteToken });
    expect(login.statusCode).toBe(200);
    expect(await rows()).toHaveLength(before);
  });

  it('보낸 초대를 다른 길의 가입에서 써도 신청을 지운다', async () => {
    const before = (await rows()).length;
    await apply(mobile());
    await admitWaitlist({ db: h.t.db, send: deps.smsSender, secret: h.config.phonebookKey!, publicBaseUrl: 'https://pickle.test', count: 100, now: new Date(h.clock.now) });
    const code = /\/join\/(\S+)/.exec(texts.at(-1)!.text)![1]!;
    const [invite] = await h.t.db.select({ id: invites.id }).from(invites).where(eq(invites.codeHash, hashInviteCode(code)));
    const [user] = await h.t.db.insert(users).values({}).returning({ id: users.id });
    // 모든 가입 길이 지나는 초대 소모.
    expect(await consumeInvite(h.t.db, invite!.id, user!.id, new Date(h.clock.now))).toBe(true);
    expect(await rows()).toHaveLength(before);
  });

  it('다른 초대로 가입해 남은 신청은 그 번호로 들어올 때 지우고, 오래된 신청은 기간이 지나면 지운다', async () => {
    const before = (await rows()).length;
    const member = mobile();
    await phoneLogin(member, device(), { invited: true });
    await h.t.db.insert(signupWaitlist).values({ numberHash: phoneMatchHash(h.config.phonebookKey!, mobileNumberOf(member, '82')!), record: 'x', locale: 'ko' });
    await phoneLogin(member);
    expect(await rows()).toHaveLength(before);

    await apply(mobile());
    const day = 86_400_000;
    await sweepPhoneRecords(h.t.db, new Date(h.clock.now + 179 * day));
    expect(await rows()).toHaveLength(before + 1);
    await sweepPhoneRecords(h.t.db, new Date(h.clock.now + 181 * day));
    expect(await rows()).toHaveLength(0);
  });

  it('동의한 광고성 정보 수신은 설정에서 거둔다', async () => {
    const s = (await phoneLogin(mobile(), device(), { invited: true })).json();
    expect((await post('/v1/onboarding/terms', { termsVersion: TERMS_VERSION, marketing: true }, bearer(s))).statusCode).toBe(200);
    const consent = async () => (await h.t.db.select({ at: users.marketingConsentAt }).from(users).where(eq(users.id, s.user.id)))[0]!.at;
    expect(await consent()).not.toBeNull();
    const put = await h.app.inject({ method: 'PUT', url: '/v1/settings/notifications', payload: { marketing: false }, headers: bearer(s) });
    expect(put.json().marketing).toBe(false);
    expect(await consent()).toBeNull();
  });

  it('지원하는 지역과 대기 신청 받음을 로그인 전에 알린다', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/v1/auth/methods' });
    expect(res.json()).toMatchObject({ waitlist: true, waitlistDays: 180 });
    // 지역을 정하지 않은 서버는 나라를 가리지 않는다.
    expect(res.json()).not.toHaveProperty('signupCountries');
  });

  it('피클 이름을 지은 직후, 세팅 중에 초대한 사람을 연락처에 넣을 수 있다', async () => {
    const onboard = async () => {
      const s = (await phoneLogin(mobile(), device(), { invited: true })).json();
      const call = (url: string, payload: object) => post(url, payload, bearer(s));
      await call('/v1/onboarding/terms', { termsVersion: TERMS_VERSION });
      await call('/v1/onboarding/profile', { name: '민수', birthDate: '1990-01-31' });
      expect((await call('/v1/onboarding/pickle-name', { name: '삐뺘' })).json().onboardingStep).toBe('setting');
      return { s, call };
    };
    const inviter = await onboard();
    // 초대 링크를 만들 때와 같이 ID 를 둔다.
    const contactId = await ensureContactId(h.t.db, inviter.s.user.id);
    const invited = await onboard();
    const added = await invited.call('/v1/contacts', { contactId });
    // 앱은 답의 별명으로 누가 추가됐는지 알린다.
    expect([added.statusCode, added.json().alias]).toEqual([201, '민수']);
  });
});
