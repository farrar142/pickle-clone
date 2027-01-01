// 앱으로 넘기는 주소(명세 13 「서버에 더할 것」). 안드로이드 요청은 지금 값 그대로이고, 아이폰은 앱이 알려 준 플랫폼으로 갈린다.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { issueInvites, vaultKeys } from '@pickle/db';
import { loadConnectSettings } from '@pickle/protocol';
import { FakeLoginStateStore, FakeSecretVault, FakeUseLogReader } from '@pickle/vault/testing';
import { loadConfig } from '../src/config.js';
import { appPair, bearer, createHarness, login, newInvite, newSession, TEST_ENV, type Harness } from './helpers.js';

const SCHEME = 'pickleclone-dev';
const ANDROID = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14)' };
const IPHONE = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)' };
const MAC = { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15' };
const intent = (path: string, extras = '') => `intent://pickle.test${path}#Intent;scheme=https;package=app.pickleclone.test;${extras}end`;

/** `on` 은 개발용 앱 스킴을 켠 서버, `off` 는 기본 서버다. */
let on: Harness;
let off: Harness;

const harness = (scheme: string | null) =>
  createHarness({ iosDevAppScheme: scheme, iosAppId: scheme && 'TEAMID1234.app.pickleclone.ios' }, {
    vault: { secrets: new FakeSecretVault(), loginStates: new FakeLoginStateStore(), logs: new FakeUseLogReader() },
    connect: loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_AUTH_URL: 'https://google.test/auth' }),
    connectQueue: { add: (async () => {}) as never },
  });

beforeAll(async () => {
  [on, off] = await Promise.all([harness(SCHEME), harness(null)]);
});
afterAll(async () => {
  await Promise.all([on.close(), off.close()]);
});

const signIn = async (h: Harness, platform?: string) =>
  login(h, { challenge: appPair().challenge, sub: randomUUID(), inviteToken: (await newInvite(h)).token, platform });

describe('로그인 콜백', () => {
  it('플랫폼이 없거나 android 면 앱 스킴을 켠 서버도 https 로 보낸다', async () => {
    for (const platform of [undefined, 'android']) {
      const r = await signIn(on, platform);
      expect(r.location).toBe(`https://pickle.test/app/ticket?t=${r.ticket}`);
    }
  });

  it('ios 는 개발용 앱 스킴으로 보내고, 받은 표로 로그인한다', async () => {
    const { verifier, challenge } = appPair();
    const r = await login(on, { challenge, sub: randomUUID(), inviteToken: (await newInvite(on)).token, platform: 'ios' });
    expect(r.location).toBe(`${SCHEME}://pickle.test/app/ticket?t=${r.ticket}`);
    const res = await on.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: { ticket: r.ticket, appVerifier: verifier, device: { id: randomUUID(), model: 'iPhone', appVersion: '1.0' } } });
    expect(res.statusCode).toBe(200);
  });

  it('스킴을 끈 서버는 ios 도 https(Universal Link)로 보낸다', async () => {
    const r = await signIn(off, 'ios');
    expect(r.location).toBe(`https://pickle.test/app/ticket?t=${r.ticket}`);
  });

  it('ios 의 오류도 같은 스킴으로 돌아온다', async () => {
    const q = `provider=google&app_challenge=${appPair().challenge}&platform=ios`;
    const bad = await on.app.inject({ method: 'GET', url: `/auth/start?${q}&invite_token=garbage` });
    expect(bad.headers.location).toBe(`${SCHEME}://pickle.test/app/ticket?error=invite_required`);
    const r = await login(on, { challenge: appPair().challenge, sub: randomUUID(), platform: 'ios' });
    expect(r.location).toBe(`${SCHEME}://pickle.test/app/ticket?error=invite_required`);
  });

  it('만료된 ios 흐름은 스킴으로, 스킴을 끈 서버의 ios 오류는 https 로 돌아온다', async () => {
    const start = (h: Harness, extra = '') => h.app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${appPair().challenge}&platform=ios${extra}` });
    const next = new URL((await start(on)).headers.location as string).searchParams.get('next')!;
    const state = new URL(decodeURIComponent(next), 'http://x').searchParams.get('state')!;
    on.clock.now += 601_000;
    const expired = await on.app.inject({ method: 'GET', url: `/auth/callback?code=c&state=${state}` });
    expect(expired.headers.location).toBe(`${SCHEME}://pickle.test/app/ticket?error=state_expired`);
    expect((await start(off, '&invite_token=garbage')).headers.location).toBe('https://pickle.test/app/ticket?error=invite_required');
  });

  it('모르는 platform 은 거절한다', async () => {
    const res = await on.app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${appPair().challenge}&platform=web` });
    expect(res.statusCode).toBe(400);
  });
});

describe('연결 콜백', () => {
  async function started(h: Harness, platform?: string) {
    const s = await newSession(h);
    await h.t.db.insert(vaultKeys).values({ userId: s.user.id, keyId: `fake-${s.user.id}`, signPk: 'x', logPk: 'x' });
    const appChallenge = createHash('sha256').update(randomBytes(32)).digest('base64url');
    const res = await h.app.inject({ method: 'POST', url: '/v1/connections/google/start', headers: bearer(s), payload: { appChallenge, ...(platform && { platform }) } });
    return { res, state: res.statusCode === 200 ? new URL(res.json<{ url: string }>().url).searchParams.get('state')! : '' };
  }
  const callback = (h: Harness, q: Record<string, string>, headers: Record<string, string>) => h.app.inject({ method: 'GET', url: `/connect/google/callback?${new URLSearchParams(q)}`, headers });

  it('platform 없는 시작은 안드로이드 브라우저에 지금의 intent 를 준다', async () => {
    const { state } = await started(on);
    const res = await callback(on, { state, code: 'c' }, ANDROID);
    const ticket = /t=([^#&]+)/.exec(res.headers.location as string)![1]!;
    const fallback = encodeURIComponent(`https://pickle.test/app/connect?t=${ticket}`);
    expect(res.headers.location).toBe(intent(`/app/connect?t=${ticket}`, `S.browser_fallback_url=${fallback};`));
  });

  it('ios 는 개발용 앱 스킴으로, 끈 서버는 https 로 보낸다', async () => {
    const dev = await callback(on, { state: (await started(on, 'ios')).state, code: 'c' }, IPHONE);
    expect(dev.headers.location).toMatch(new RegExp(`^${SCHEME}://pickle\\.test/app/connect\\?t=[\\w-]+$`));
    const denied = await callback(on, { state: (await started(on, 'ios')).state, error: 'access_denied' }, IPHONE);
    expect(denied.headers.location).toBe(`${SCHEME}://pickle.test/app/connect?error=access_denied`);
    const universal = await callback(off, { state: (await started(off, 'ios')).state, code: 'c' }, IPHONE);
    expect(universal.headers.location).toMatch(/^https:\/\/pickle\.test\/app\/connect\?t=/);
    const refused = await callback(off, { state: (await started(off, 'ios')).state, error: 'access_denied' }, IPHONE);
    expect(refused.headers.location).toBe('https://pickle.test/app/connect?error=access_denied');
  });

  it('모르는 platform 은 거절한다', async () => {
    expect((await started(on, 'web')).res.statusCode).toBe(400);
  });
});

describe('브라우저 페이지', () => {
  const page = async (h: Harness, url: string, headers: Record<string, string>) => (await h.app.inject({ method: 'GET', url, headers })).body;

  it('안드로이드에는 지금의 intent 링크를 둔다', async () => {
    const [code] = await issueInvites(on.t.db, 1, 'test');
    for (const [url, path] of [
      ['/app/ticket?t=abc', '/app/ticket?t=abc'],
      ['/app/connect?t=abc', '/app/connect?t=abc'],
      [`/join/${code}`, `/join/${code!.replaceAll('-', '')}`],
      ['/add/ABCDEFGHJK', '/add/ABCDEFGHJK'],
    ]) {
      expect(await page(on, url!, ANDROID)).toContain(`href="${intent(path!)}"`);
    }
    expect(await page(on, `/join/${code}`, ANDROID)).toContain('앱 받기');
  });

  it('아이폰에는 앱 스킴 링크를 두고, 끈 서버는 버튼이 없다', async () => {
    const [mine] = await issueInvites(on.t.db, 1, 'test');
    const [theirs] = await issueInvites(off.t.db, 1, 'test');
    expect(await page(on, '/app/ticket?t=abc', IPHONE)).toContain(`href="${SCHEME}://pickle.test/app/ticket?t=abc"`);
    expect(await page(on, '/add/ABCDEFGHJK', IPHONE)).toContain(`href="${SCHEME}://pickle.test/add/ABCDEFGHJK"`);
    const join = await page(on, `/join/${mine}`, IPHONE);
    expect(join).toContain(`href="${SCHEME}://pickle.test/join/`);
    expect(join).not.toContain('앱 받기');
    for (const url of ['/app/ticket?t=abc', '/app/connect?t=abc', `/join/${theirs}`, '/add/ABCDEFGHJK']) {
      expect(await page(off, url, IPHONE)).not.toContain('앱에서 열기');
    }
  });

  it('휴대폰인지 알 수 없는 브라우저에는 버튼 없이 안내만 둔다', async () => {
    const [code] = await issueInvites(on.t.db, 1, 'test');
    for (const url of ['/app/ticket?t=abc', '/app/connect?t=abc', `/join/${code}`, '/add/ABCDEFGHJK']) {
      const body = await page(on, url, MAC);
      expect(body).not.toContain('앱에서 열기');
      expect(body).toContain('앱이 있는 휴대폰에서 열어 주세요.');
    }
  });
});

describe('설정', () => {
  it('apple-app-site-association 은 팀·번들 ID 가 있는 서버에만 있다', async () => {
    const res = await on.app.inject({ method: 'GET', url: '/.well-known/apple-app-site-association' });
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.json()).toEqual({
      applinks: { details: [{ appIDs: ['TEAMID1234.app.pickleclone.ios'], components: [{ '/': '/app/ticket' }, { '/': '/app/connect' }, { '/': '/add/*' }, { '/': '/join/*' }, { '/': '/u/*' }] }] },
      webcredentials: { apps: ['TEAMID1234.app.pickleclone.ios'] },
    });
    expect((await off.app.inject({ method: 'GET', url: '/.well-known/apple-app-site-association' })).statusCode).toBe(404);
  });

  it('개발용 앱 스킴은 기본이 꺼짐이고, 켜면 시작 로그에 경고한다', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(loadConfig(TEST_ENV)).toMatchObject({ iosDevAppScheme: null, iosAppId: null });
    expect(warn).not.toHaveBeenCalled();
    expect(loadConfig({ ...TEST_ENV, IOS_DEV_APP_SCHEME: SCHEME, IOS_TEAM_ID: 'T', IOS_BUNDLE_ID: 'b.id' })).toMatchObject({ iosDevAppScheme: SCHEME, iosAppId: 'T.b.id' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('IOS_DEV_APP_SCHEME'));
    for (const bad of ['https', 'javascript', 'pickleclone', 'My Scheme-dev', 'x://']) expect(() => loadConfig({ ...TEST_ENV, IOS_DEV_APP_SCHEME: bad })).toThrow('IOS_DEV_APP_SCHEME');
    warn.mockRestore();
  });
});
