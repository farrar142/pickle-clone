// 번호 인증(명세 17 §3·§8). 문자는 보내지 않고 시험용 발송기가 글을 받는다. 번호는 모두 가짜다.
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mfaBackupCodes, mfaChallenges, mfaSettings, phoneCodes, smsSends, userPhone, users, verifiedPhones } from '@pickle/db';
import { sweepPhoneRecords, type SmsResult } from '@pickle/events';
import { loadCallSettings } from '@pickle/protocol';
import { runAccount } from '../src/password/account.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const calls = loadCallSettings({
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'sip', PHONE_CARRIER: 'fake', PHONE_FAKE_ALLOW: '1', PHONE_SIP_HOST: 'sip.test',
  PHONE_SIP_USERNAME: 'u', PHONE_SIP_PASSWORD: 'p', PHONE_SIP_NUMBER: '07000000000', PHONE_SIP_PUBLIC_IP: '192.0.2.1',
  PHONE_NUMBER_HASH_KEY: 'test-hash-key',
});
const URL = '/v1/me/verified-phone';
const DAY = 24 * 3600_000;
const LIMIT = '지금은 코드를 더 보낼 수 없어요. 나중에 다시 해 주세요.';

describe('번호 인증 API', () => {
  let h: Harness;
  const sent: Array<{ to: string; text: string }> = [];
  let result: SmsResult = { ok: true, id: 'x' };
  const sms = { provider: 'stub' as const, dailyCap: 1000, monthlyCap: 10000 };
  let seq = 0;
  /** 시험마다 다른 가짜 번호. */
  const fake = () => `0100000${String(++seq).padStart(4, '0')}`;

  beforeAll(async () => {
    h = await createHarness({ sms, accessTokenTtlSeconds: 400 * 86_400 }, { calls, smsSender: { send: async (to, text) => (sent.push({ to, text }), result) } });
  });
  afterAll(async () => h.close());

  /** 새 계정. IP 상한에 섞이지 않게 계정마다 주소를 따로 쓴다. */
  const person = async (ip = `198.51.100.${++seq % 250}`) => {
    const s = await newSession(h);
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
      const r = await h.app.inject({ method, url, headers: bearer(s), remoteAddress: ip, ...(payload ? { payload } : {}) });
      return { status: r.statusCode, body: r.body ? r.json() : null };
    };
    const ask = (number: string, discoverable = true) => call('POST', `${URL}/codes`, { number, discoverable });
    const lastCode = () => /\d{6}/.exec(sent.at(-1)!.text)![0];
    const verify = (codeId: string, code: string) => call('POST', `${URL}/verify`, { codeId, code });
    const register = async (number: string, discoverable = true) => {
      const r = await ask(number, discoverable);
      expect(r.status).toBe(200);
      const done = await verify(r.body.codeId, lastCode());
      expect(done.status).toBe(200);
      return done.body;
    };
    /** 「5분 안의 로그인」을 지난 것으로 만든다. */
    const stale = async () => {
      const session = await h.t.db.query.sessions.findFirst({ where: (t, { eq: is }) => is(t.userId, s.user.id) });
      await h.redis.del(`pickle:fresh-login:${session!.id}`);
    };
    return { id: s.user.id, call, ask, verify, register, lastCode, stale };
  };
  const wrong = (code: string) => (code === '000000' ? '111111' : '000000');
  const later = (ms: number) => (h.clock.now += ms);

  it('코드를 받아 넣으면 번호가 저장되고 설정을 바꾸고 지운다', async () => {
    const me = await person();
    const number = fake();
    expect((await me.call('GET', URL)).body).toEqual({ number: null, discoverable: true, delivery: 'log', countries: ['82'] });
    const asked = await me.ask(`+82 (0)10-${number.slice(3, 7)}-${number.slice(7)}`);
    expect(asked).toMatchObject({ status: 200, body: { expiresIn: 300, resendIn: 60 } });
    expect(Object.keys(asked.body).sort()).toEqual(['codeId', 'expiresIn', 'resendIn']);
    expect(sent.at(-1)).toEqual({ to: number, text: `[Pickle] 인증 코드 ${me.lastCode()}. 5분 안에 넣어 주세요. 요청하지 않았다면 무시하세요.` });
    expect((await me.verify(asked.body.codeId, wrong(me.lastCode()))).body.error.code).toBe('code_wrong');
    expect((await me.verify(asked.body.codeId, me.lastCode())).body).toEqual({ number, discoverable: true, delivery: 'log', countries: ['82'] });
    const stored = await h.t.db.select().from(verifiedPhones).where(eq(verifiedPhones.userId, me.id));
    expect(JSON.stringify(stored)).not.toContain(number.slice(3));
    // 쓴 코드는 다시 못 쓴다.
    expect((await me.verify(asked.body.codeId, me.lastCode())).status).toBe(410);
    expect((await me.call('PATCH', URL, { discoverable: false })).body).toEqual({ number, discoverable: false, delivery: 'log', countries: ['82'] });
    expect((await me.call('DELETE', URL)).status).toBe(204);
    expect((await me.call('GET', URL)).body.number).toBeNull();
    expect((await me.call('PATCH', URL, { discoverable: false })).status).toBe(404);
  });

  it('번호를 지우면 문자 2단계가 꺼지고 다시 넣어도 켜지지 않는다', async () => {
    const me = await person();
    const number = fake();
    await me.register(number);
    await h.t.db.insert(mfaSettings).values({ userId: me.id, smsEnabledAt: new Date(h.clock.now), defaultMethod: 'sms' });
    await h.t.db.insert(mfaBackupCodes).values({ userId: me.id, codeHash: `h-${me.id}` });
    const waiting = (method: string) => ({ id: randomUUID(), userId: me.id, deviceId: randomUUID(), model: 'Pixel', appVersion: '1.0', method, createdAt: new Date(h.clock.now), expiresAt: new Date(h.clock.now + 600_000) });
    await h.t.db.insert(mfaSettings).values({ userId: me.id, totpSecret: 'x' }).onConflictDoUpdate({ target: mfaSettings.userId, set: { totpSecret: 'x' } });
    await h.t.db.insert(mfaChallenges).values([waiting('phone'), waiting('oidc')]);
    expect((await me.call('DELETE', URL)).status).toBe(204);
    expect((await h.t.db.select().from(mfaChallenges).where(eq(mfaChallenges.userId, me.id))).map((c) => c.method)).toEqual(['oidc']);
    later(DAY);
    await me.register(number);
    expect(await h.t.db.select().from(mfaSettings).where(eq(mfaSettings.userId, me.id))).toMatchObject([{ smsEnabledAt: null, defaultMethod: null }]);
    expect(await h.t.db.select().from(mfaBackupCodes).where(eq(mfaBackupCodes.userId, me.id))).toHaveLength(1);
  });

  it('010 이 아닌 번호와 잘못된 몸은 받지 않는다', async () => {
    const me = await person();
    const before = sent.length;
    for (const number of ['02-000-0000', '+1 010 0000 0000', '0100000000', '']) {
      expect((await me.ask(number)).body.error.code).toBe('invalid_number');
    }
    expect((await me.call('POST', `${URL}/codes`, { number: fake() })).status).toBe(400);
    expect((await me.verify('not-a-uuid', '000000')).status).toBe(410);
    expect(sent.length).toBe(before);
  });

  it('번호가 있는 계정의 코드 요청·삭제는 5분 안의 로그인이어야 하고 확인은 아니다', async () => {
    const me = await person();
    const first = fake();
    await me.stale();
    const asked = await me.ask(first);
    expect(asked.status).toBe(200);
    expect((await me.verify(asked.body.codeId, me.lastCode())).status).toBe(200);
    for (const r of [await me.ask(fake()), await me.call('DELETE', URL)]) {
      expect([r.status, r.body.error.code]).toEqual([403, 'reauth_required']);
    }
    expect((await me.call('GET', URL)).body.number).toBe(first);
  });

  it('새 번호는 확인될 때까지 옛 번호가 남고 「찾기」 값은 그대로다', async () => {
    const me = await person();
    const [first, second] = [fake(), fake()];
    await me.register(first, false);
    const asked = await me.ask(second, true);
    expect((await me.call('GET', URL)).body.number).toBe(first);
    expect((await me.verify(asked.body.codeId, me.lastCode())).body).toMatchObject({ number: second, discoverable: false });
    await me.call('DELETE', URL);
    later(61_000);
    expect(await me.register(second)).toMatchObject({ discoverable: true });
  });

  it('코드는 5번 틀리거나 5분이 지나거나 새로 받으면 만료된다', async () => {
    const me = await person();
    const number = fake();
    const a = await me.ask(number);
    const code = me.lastCode();
    for (let i = 0; i < 5; i++) expect((await me.verify(a.body.codeId, wrong(code))).body.error.code).toBe('code_wrong');
    expect((await me.verify(a.body.codeId, code)).body.error.code).toBe('code_expired');
    later(61_000);
    const b = await me.ask(number);
    const old = me.lastCode();
    later(301_000);
    expect((await me.verify(b.body.codeId, old)).status).toBe(410);
    const next = fake();
    const c = await me.ask(next);
    const replaced = me.lastCode();
    later(61_000);
    expect((await me.ask(next)).status).toBe(200);
    expect((await me.verify(c.body.codeId, replaced)).status).toBe(410);
    // 남의 코드도 만료로 보인다.
    const other = await person();
    expect((await other.verify(c.body.codeId, replaced)).status).toBe(410);
  });

  it('하루에 20번 틀리면 그날은 확인하지 않는다', async () => {
    h.clock.now = Date.parse('2027-01-05T10:00:00+09:00');
    const me = await person();
    for (let n = 0; n < 4; n++) {
      const a = await me.ask(fake());
      for (let i = 0; i < 5; i++) await me.verify(a.body.codeId, wrong(me.lastCode()));
    }
    const a = await me.ask(fake());
    expect(a.status).toBe(200);
    expect((await me.verify(a.body.codeId, me.lastCode())).body.error).toEqual({ code: 'rate_limited', message: LIMIT });
  });

  it('다시 보내기는 60초, 확인 안 한 요청이 쌓인 번호는 10분·1시간을 기다리고 남은 초를 알린다', async () => {
    h.clock.now = Date.parse('2027-02-01T10:00:00+09:00');
    const me = await person();
    const number = fake();
    const waited = async () => (await me.ask(number)).body.error;
    expect((await me.ask(number)).status).toBe(200);
    later(20_000);
    expect(await waited()).toEqual({ code: 'rate_limited', message: LIMIT, retryAfterSeconds: 40 });
    later(40_000);
    for (let i = 0; i < 2; i++) {
      expect((await me.ask(number)).status).toBe(200);
      later(60_000);
    }
    expect((await waited()).retryAfterSeconds).toBe(540);
    later(540_000);
    for (let i = 0; i < 2; i++) {
      expect((await me.ask(number)).status).toBe(200);
      later(600_000);
    }
    expect((await waited()).retryAfterSeconds).toBe(3000);
    // 계정·번호 하루 5건: 기다림이 끝나도 오늘은 더 못 보내고 남은 초는 알리지 않는다.
    later(3_000_000);
    expect(await waited()).toEqual({ code: 'rate_limited', message: LIMIT });
  });

  it('계정·번호·IP 의 상한을 넘으면 더 보내지 않고 업체가 거절한 것은 세지 않는다', async () => {
    h.clock.now = Date.parse('2027-03-01T10:00:00+09:00');
    const me = await person();
    result = { ok: false, error: 'rejected', code: 'E1' };
    for (let i = 0; i < 6; i++) expect((await me.ask(fake())).status).toBe(503);
    result = { ok: true, id: 'x' };
    for (let i = 0; i < 5; i++) expect((await me.ask(fake())).status).toBe(200);
    expect((await me.ask(fake())).status).toBe(429);

    // 번호 하나는 모든 계정을 합쳐 하루 10건.
    const number = fake();
    for (let i = 0; i < 10; i++) {
      // 확인 안 한 요청이 쌓인 번호는 한 시간을 기다려야 한다.
      later(3_600_000);
      expect((await (await person()).ask(number)).status).toBe(200);
    }
    later(3_600_000);
    expect((await (await person()).ask(number)).status).toBe(429);

    // IP 하나는 하루 20건.
    h.clock.now = Date.parse('2027-03-02T10:00:00+09:00');
    for (let i = 0; i < 4; i++) {
      const p = await person('203.0.113.7');
      for (let j = 0; j < 5; j++) expect((await p.ask(fake())).status).toBe(200);
    }
    expect((await (await person('203.0.113.7')).ask(fake())).status).toBe(429);
  });

  it('서버 전체 하루·30일 상한을 넘지 못하고 자정(KST)에 하루 몫이 새로 찬다', async () => {
    h.clock.now = Date.parse('2027-05-01T23:00:00+09:00');
    Object.assign(sms, { dailyCap: 2, monthlyCap: 3 });
    result = { ok: false, error: 'no_balance' };
    expect((await (await person()).ask(fake())).status).toBe(503);
    result = { ok: true, id: 'x' };
    expect((await (await person()).ask(fake())).status).toBe(200);
    expect((await (await person()).ask(fake())).status).toBe(429);
    h.clock.now = Date.parse('2027-05-02T00:00:01+09:00');
    expect((await (await person()).ask(fake())).status).toBe(200);
    expect((await (await person()).ask(fake())).status).toBe(429);
    Object.assign(sms, { dailyCap: 1000, monthlyCap: 10000 });
  });

  it('동시에 요청해도 상한을 넘지 않는다', async () => {
    h.clock.now = Date.parse('2027-06-01T10:00:00+09:00');
    const me = await person();
    const number = fake();
    const before = sent.length;
    const all = await Promise.all([1, 2, 3, 4].map(() => me.ask(number)));
    expect(all.map((r) => r.status).sort()).toEqual([200, 429, 429, 429]);
    expect(sent.length).toBe(before + 1);
  });

  it('업체 오류는 정해 둔 답이 되고 로그에 번호가 남지 않는다', async () => {
    h.clock.now = Date.parse('2027-07-01T10:00:00+09:00');
    const lines: string[] = [];
    const spies = (['log', 'warn', 'error'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a) => void lines.push(a.join(' '))));
    const me = await person();
    const number = fake();
    try {
      for (const [error, status, code] of [['invalid_number', 400, 'invalid_number'], ['no_balance', 503, 'sms_unavailable'], ['rejected', 503, 'sms_unavailable'], ['unavailable', 503, 'sms_unavailable']] as const) {
        result = { ok: false, error, ...(error === 'rejected' ? { code: 'E77' } : {}) };
        const r = await me.ask(number);
        expect([r.status, r.body.error.code]).toEqual([status, code]);
        later(3_600_000);
      }
    } finally {
      result = { ok: true, id: 'x' };
      for (const s of spies) s.mockRestore();
    }
    const log = lines.join('\n');
    expect(log).toContain('잔액 부족');
    expect(log).toContain('E77');
    expect(log).toContain('업체 장애');
    expect(log).not.toContain(number);
  });

  it('발송 답은 등록 여부와 상관없고 겹치는 번호는 맞는 코드를 넣은 뒤에야 알린다', async () => {
    h.clock.now = Date.parse('2027-08-01T10:00:00+09:00');
    const owner = await person();
    const number = fake();
    await owner.register(number);
    const me = await person();
    const [taken, free] = [await me.ask(number), await (await person()).ask(fake())];
    expect({ ...taken.body, codeId: 0 }).toEqual({ ...free.body, codeId: 0 });
    later(61_000);
    const a = await me.ask(number);
    expect((await me.verify(a.body.codeId, wrong(me.lastCode()))).body.error.code).toBe('code_wrong');
    const used = me.lastCode();
    expect((await me.verify(a.body.codeId, used)).body.error.code).toBe('number_in_use');
    expect((await me.verify(a.body.codeId, used)).body.error.code).toBe('code_expired');
    // 지우는 중인 계정의 번호는 새 계정이 쓴다.
    await h.t.db.update(users).set({ deletingAt: new Date(h.clock.now) }).where(eq(users.id, owner.id));
    later(61_000);
    await me.register(number);
    expect(await h.t.db.select().from(verifiedPhones).where(eq(verifiedPhones.userId, owner.id))).toEqual([]);
  });

  it('인증한 번호는 「내 전화번호」가 되고 옛 앱은 바꾸지 못한다', async () => {
    const me = await person();
    const old = fake();
    expect((await me.call('PUT', '/v1/me/phone', { number: old })).body.error).toEqual({ code: 'verification_required', message: '앱을 업데이트해 번호를 인증해 주세요.' });
    // 켜기 전에 저장한 번호는 인증하거나 지울 때까지 쓴다.
    await h.t.db.insert(userPhone).values({ userId: me.id, keyId: 'phone-number-hash-v1', record: {}, updatedAt: new Date(h.clock.now) });
    expect((await me.call('DELETE', '/v1/me/phone')).status).toBe(204);
    const number = fake();
    await me.register(number);
    const shown = `${number.slice(0, 3)}-${number.slice(3, 7)}-${number.slice(7)}`;
    expect((await me.call('GET', '/v1/me/phone')).body).toEqual({ number: shown });
    const removed = await me.call('DELETE', '/v1/me/phone');
    expect([removed.status, removed.body.error.message]).toEqual([409, '앱을 업데이트해 바꿔 주세요.']);
    expect((await me.call('DELETE', URL)).status).toBe(204);
    expect(await h.t.db.select().from(userPhone).where(eq(userPhone.userId, me.id))).toEqual([]);
  });

  it('서버 명령이 번호를 풀고 발송 수를 비운다', async () => {
    h.clock.now = Date.parse('2027-09-01T10:00:00+09:00');
    const me = await person();
    const number = fake();
    await me.register(number);
    const lines: string[] = [];
    const deps = { db: h.t.db, redis: h.redis, now: () => h.clock.now, print: (l: string) => void lines.push(l), phonebookKey: h.config.phonebookKey };
    expect(await runAccount(['release-phone', number], deps)).toBe(0);
    expect((await me.call('GET', URL)).body.number).toBeNull();
    expect(await h.t.db.select().from(userPhone).where(eq(userPhone.userId, me.id))).toEqual([]);
    expect(await runAccount(['release-phone', number], deps)).toBe(1);
    for (let i = 0; i < 4; i++) expect((await me.ask(fake())).status).toBe(200);
    expect((await me.ask(fake())).status).toBe(429);
    expect(await runAccount(['reset-sms', me.id], deps)).toBe(0);
    expect((await me.ask(fake())).status).toBe(200);
    expect(lines.join('\n')).not.toContain(number);
    expect(await h.t.db.select().from(smsSends).where(and(eq(smsSends.userId, me.id), eq(smsSends.outcome, 'sent')))).toHaveLength(1);
    expect((await h.t.db.select().from(phoneCodes).where(eq(phoneCodes.userId, me.id))).every((c) => c.attempts === 0)).toBe(true);
    // 30일 지난 발송 기록과 만료된 코드는 worker 가 지운다.
    await sweepPhoneRecords(h.t.db, new Date(h.clock.now + 31 * 86_400_000));
    expect([await h.t.db.select().from(smsSends), await h.t.db.select().from(phoneCodes)]).toEqual([[], []]);
  });

  it('설정이 없는 서버에는 API 가 없다', async () => {
    const off = await createHarness();
    try {
      const s = await newSession(off);
      for (const [method, url] of [['GET', URL], ['POST', `${URL}/codes`], ['DELETE', URL]] as const) {
        expect((await off.app.inject({ method, url, headers: bearer(s) })).statusCode).toBe(404);
      }
    } finally {
      await off.close();
    }
  });
});
