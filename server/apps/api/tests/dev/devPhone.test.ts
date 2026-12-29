// 개발용 받는 화면 `/__dev/phone`(명세 07 §8, #520).
import { eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { calls, phoneCalls } from '@pickle/db';
import { activateCall, phoneScriptKey } from '@pickle/events';
import { loadCallSettings } from '@pickle/protocol';
import { LoopbackTransport, StubVoiceGateway } from '@pickle/voice/testing';
import { buildApp } from '../../src/app.js';
import { DEV_PHONE_TRIES_PER_IP, DEV_PHONE_TRIES_TOTAL } from '../../src/routes/devPhone.js';
import { bearer, createHarness, newSession, type Harness } from '../helpers.js';

const TOKEN = 'stub-token-for-test';
const ENV = {
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'ws://rtc.pickle.test:55405', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'stub', PHONE_STUB_ALLOW: '1', PHONE_STUB_TOKEN: TOKEN,
};
const ID = '00000000-0000-4000-8000-000000000000';
const ROUTES = [
  ['GET', ''], ['GET', '/app.js'], ['GET', '/livekit.js'], ['POST', '/login'], ['GET', '/calls'],
  ...['pick-up', 'decline', 'no-answer', 'fail', 'script', 'end'].map((a) => ['POST', `/calls/${ID}/${a}`] as const),
] as const;
const dev = { 'x-dev-phone': '1' };

const combos = [undefined, '1'].flatMap((enabled) =>
  [undefined, 'off', 'practice', 'stub'].flatMap((line) =>
    [undefined, '', '0', '1'].flatMap((allow) => [undefined, '', '  ', TOKEN].map((token) => ({ CALLS_ENABLED: enabled, PHONE_LINE: line, PHONE_STUB_ALLOW: allow, PHONE_STUB_TOKEN: token }))),
  ),
);
const opens = (c: (typeof combos)[number]) => c.CALLS_ENABLED === '1' && c.PHONE_LINE === 'stub' && c.PHONE_STUB_ALLOW === '1' && c.PHONE_STUB_TOKEN === TOKEN;

describe('개발용 받는 화면', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, { calls: loadCallSettings(ENV), rooms: new LoopbackTransport(), voiceGateway: new StubVoiceGateway() });
  });
  afterAll(async () => h.close());
  beforeEach(async () => {
    await h.t.db.update(calls).set({ status: 'ended' }).where(ne(calls.status, 'ended'));
    await h.t.db.update(phoneCalls).set({ status: 'completed' });
  });

  // 시험마다 다른 주소라 속도 제한이 섞이지 않는다.
  let ip = 0;
  const from = () => `203.0.113.${++ip}`;
  const login = (token: string, remoteAddress = from()) => h.app.inject({ method: 'POST', url: '/__dev/phone/login', headers: dev, payload: { token }, remoteAddress });
  const session = async () => {
    const cookie = String((await login(TOKEN)).headers['set-cookie']).split(';')[0]!;
    return (method: 'GET' | 'POST', path: string, headers: Record<string, string> = dev, payload?: object) =>
      h.app.inject({ method, url: `/__dev/phone${path}`, headers: { ...headers, cookie }, ...(payload ? { payload } : {}) });
  };
  const ringing = async (calledAt = h.clock.now) => {
    const s = await newSession(h);
    const userId = s.user.id;
    const callId = (await h.t.db.insert(calls).values({ userId, kind: 'phone' }).returning())[0]!.id;
    const phone = (await h.t.db.insert(phoneCalls).values({ userId, label: '치과', purpose: '묻기', status: 'calling', callId, calledAt: new Date(calledAt) }).returning())[0]!;
    return { s, userId, callId, id: phone.id };
  };
  const state = async (p: { id: string; callId: string }) => ({
    phone: (await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, p.id)))[0]!.status,
    call: (await h.t.db.select().from(calls).where(eq(calls.id, p.callId)))[0]!,
  });

  it.each(combos.filter((c) => !opens(c)))('조건이 빠지면 모든 경로가 404: %j', async (combo) => {
    const app = buildApp({ db: h.t.db, config: h.config, redis: h.redis, calls: loadCallSettings({ ...ENV, ...combo }), rooms: new LoopbackTransport() });
    for (const [method, path] of ROUTES) {
      const res = await app.inject({ method, url: `/__dev/phone${path}`, headers: dev, ...(method === 'POST' ? { payload: { token: TOKEN } } : {}) });
      expect(res.statusCode, `${method} ${path}`).toBe(404);
    }
    await app.close();
  });

  it('조건이 다 있으면 화면·스크립트가 열리고 API 는 쿠키를 요구한다', async () => {
    expect(combos.filter(opens)).toHaveLength(1);
    const page = await h.app.inject({ method: 'GET', url: '/__dev/phone' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-security-policy']).toContain("connect-src 'self' ws://rtc.pickle.test:55405 http://rtc.pickle.test:55405");
    expect(page.body).not.toContain(TOKEN);
    expect((await h.app.inject({ method: 'GET', url: '/__dev/phone/livekit.js' })).body).toContain('LivekitClient');
    const script = (await h.app.inject({ method: 'GET', url: '/__dev/phone/app.js' })).body;
    expect(() => new Function(script)).not.toThrow();
    expect((await h.app.inject({ method: 'GET', url: '/__dev/phone/calls' })).statusCode).toBe(401);
    expect((await h.app.inject({ method: 'GET', url: '/__dev/phone/calls', headers: { cookie: `dev_phone=${h.clock.now + 1000}.forged` } })).statusCode).toBe(401);
    expect((await h.app.inject({ method: 'POST', url: `/__dev/phone/calls/${ID}/pick-up`, headers: dev })).statusCode).toBe(401);
  });

  it('토큰을 맞히면 HttpOnly 쿠키를 주고, 만료되면 다시 묻는다', async () => {
    const res = await login(TOKEN);
    expect(res.statusCode).toBe(204);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toContain('HttpOnly; SameSite=Strict');
    expect(cookie).toContain('Path=/__dev/phone');
    expect(cookie).not.toContain(TOKEN);
    const call = await session();
    expect((await call('GET', '/calls')).statusCode).toBe(200);
    h.clock.now += 12 * 60 * 60_000;
    expect((await call('GET', '/calls')).statusCode).toBe(401);
  });

  it('틀린 입력은 주소마다, 그리고 합계로 막는다', async () => {
    const one = from();
    for (let n = 0; n < DEV_PHONE_TRIES_PER_IP; n++) expect((await login('wrong', one)).statusCode).toBe(401);
    const blocked = await login(TOKEN, one);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    for (let n = DEV_PHONE_TRIES_PER_IP; n < DEV_PHONE_TRIES_TOTAL; n++) await login('wrong');
    expect((await login(TOKEN)).statusCode).toBe(429);
    h.clock.now += 10 * 60_000;
    expect((await login(TOKEN, one)).statusCode).toBe(204);
  });

  it('머리글 없는 POST 는 404', async () => {
    const call = await session();
    const p = await ringing();
    expect((await call('POST', `/calls/${p.id}/decline`, {})).statusCode).toBe(404);
    expect((await state(p)).phone).toBe('calling');
  });

  it('걸려 온 전화를 보여 주고, 받으면 그 사용자의 방 토큰을 준다. 앱은 뒤에 못 받는다', async () => {
    const call = await session();
    const p = await ringing();
    await ringing(h.clock.now - 60_000);
    expect((await call('GET', '/calls')).json().calls).toEqual([expect.objectContaining({ id: p.id, label: '치과', status: 'calling' })]);
    const res = await call('POST', `/calls/${p.id}/pick-up`);
    expect(res.json()).toEqual({ callId: p.callId, url: ENV.LIVEKIT_PUBLIC_URL, token: `loopback:${p.callId}:user:${p.userId}` });
    const app = await h.app.inject({ method: 'POST', url: `/v1/phone-calls/${p.id}/pick-up`, headers: bearer(p.s) });
    expect(app.statusCode).toBe(409);
    expect((await call('POST', `/calls/${p.id}/fail`)).statusCode).toBe(409);
    await activateCall({ db: h.t.db, redis: h.redis }, p.callId!, h.clock.now);
    expect((await call('POST', `/calls/${p.id}/end`)).statusCode).toBe(204);
    expect(await state(p)).toMatchObject({ phone: 'completed', call: { status: 'ended', endReason: 'user' } });
  });

  it('받은 전화에 대본을 한 번 고른다', async () => {
    const call = await session();
    const p = await ringing();
    const choose = (script: string) => call('POST', `/calls/${p.id}/script`, dev, { script });
    expect((await choose('accept')).statusCode).toBe(409);
    await call('POST', `/calls/${p.id}/pick-up`);
    expect((await choose('nope')).statusCode).toBe(400);
    expect((await choose('deposit')).statusCode).toBe(204);
    expect(await h.redis.get(phoneScriptKey(p.id))).toBe('deposit');
    expect((await choose('accept')).json().error.code).toBe('script_chosen');
  });

  it('앱이 먼저 받으면 이 화면은 409', async () => {
    const call = await session();
    const p = await ringing();
    expect((await h.app.inject({ method: 'POST', url: `/v1/phone-calls/${p.id}/pick-up`, headers: bearer(p.s) })).statusCode).toBe(200);
    for (const action of ['pick-up', 'decline', 'no-answer', 'fail']) expect((await call('POST', `/calls/${p.id}/${action}`)).statusCode, action).toBe(409);
    expect((await state(p)).phone).toBe('active');
  });

  it.each([
    ['decline', 'declined', 'user'],
    ['no-answer', 'no_answer', 'not_joined'],
    ['fail', 'failed', 'voice_unavailable'],
  ])('%s 는 전화를 %s 로 두고 통화를 닫는다', async (action, status, reason) => {
    const call = await session();
    const p = await ringing();
    expect((await call('POST', `/calls/${p.id}/${action}`)).statusCode).toBe(204);
    expect(await state(p)).toMatchObject({ phone: status, call: { status: 'ended', endReason: reason } });
    expect((await call('POST', `/calls/${p.id}/pick-up`)).statusCode).toBe(409);
  });
});
