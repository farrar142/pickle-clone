import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authFlows, authIdentities, authTickets, consumeInvite, invites, issueInvites, users } from '@pickle/db';
import { appPair, createHarness, login, TEST_ENV, newInvite as helperNewInvite, type Harness } from './helpers.js';

describe('로그인 중개', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  let seq = 0;
  const sub = () => `sub-${++seq}`;

  const newInvite = () => helperNewInvite(h);

  describe('GET /auth/start', () => {
    it('302 → 로그인 경로(공급자)와 같은 출처 next(/authorize?…), 진행 값 보관', async () => {
      const { challenge } = appPair();
      const res = await h.app.inject({ method: 'GET', url: `/auth/start?provider=kakao&app_challenge=${challenge}` });
      expect(res.statusCode).toBe(302);
      const loc = new URL(res.headers.location as string);
      expect(loc.origin).toBe(h.idp.url);
      expect(loc.pathname).toBe('/login/kakao');
      const next = loc.searchParams.get('next')!;
      expect(next.startsWith('/authorize?')).toBe(true);
      expect(next.startsWith('//')).toBe(false);
      const a = new URL(next, 'http://x').searchParams;
      expect(a.get('response_type')).toBe('code');
      expect(a.get('client_id')).toBe('client-1');
      expect(a.get('redirect_uri')).toBe('https://pickle.test/auth/callback');
      expect(a.get('code_challenge_method')).toBe('S256');
      const [flow] = await h.t.db.select().from(authFlows).where(eq(authFlows.state, a.get('state')!));
      expect(flow).toMatchObject({ appChallenge: challenge, nonce: a.get('nonce'), inviteId: null });
    });

    it('만료된 진행 값은 새로 시작할 때 지운다', async () => {
      const old = await h.t.db.insert(authFlows).values({ state: 'old-state', nonce: 'n', codeVerifier: 'v', appChallenge: 'c', expiresAt: new Date(h.clock.now - 1000) }).returning();
      expect(old).toHaveLength(1);
      await h.app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${appPair().challenge}` });
      expect(await h.t.db.select().from(authFlows).where(eq(authFlows.state, 'old-state'))).toHaveLength(0);
    });

    it('같은 IP 가 너무 자주 부르면 429', async () => {
      const { challenge } = appPair();
      const go = () => h.app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${challenge}`, headers: { 'x-forwarded-for': '198.51.100.77' } });
      let last = 302;
      for (let i = 0; i < 61; i++) last = (await go()).statusCode;
      expect(last).toBe(429);
    });

    it('provider·app_challenge 가 틀리면 400', async () => {
      const { challenge } = appPair();
      expect((await h.app.inject({ method: 'GET', url: `/auth/start?provider=naver&app_challenge=${challenge}` })).statusCode).toBe(400);
      expect((await h.app.inject({ method: 'GET', url: '/auth/start?provider=google&app_challenge=short' })).statusCode).toBe(400);
    });

    it('못 쓰는 inviteToken 은 invite_required 로 돌려보낸다', async () => {
      const { challenge } = appPair();
      const res = await h.app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${challenge}&invite_token=garbage` });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('https://pickle.test/app/ticket?error=invite_required');
    });
  });

  describe('GET /auth/callback', () => {
    it('모르는 신원 + 유효한 초대 → 가입·초대 소모·terms, 티켓 발급(app_challenge 보관)', async () => {
      const inv = await newInvite();
      const { challenge } = appPair();
      const s = sub();
      const r = await login(h, { challenge, sub: s, inviteToken: inv.token });
      expect(r.error).toBeNull();
      expect(r.location.startsWith('https://pickle.test/app/ticket?t=')).toBe(true);
      const [ident] = await h.t.db.select().from(authIdentities).where(eq(authIdentities.subject, s));
      const [user] = await h.t.db.select().from(users).where(eq(users.id, ident!.userId));
      expect(user!.onboardingStep).toBe('terms');
      const [row] = await h.t.db.select().from(invites).where(eq(invites.id, inv.id));
      expect(row!.usedBy).toBe(user!.id);
      const [ticket] = await h.t.db.select().from(authTickets).where(eq(authTickets.id, r.ticket!));
      expect(ticket).toMatchObject({ userId: user!.id, appChallenge: challenge, usedAt: null });
      expect(ticket!.expiresAt.getTime()).toBe(h.clock.now + 300_000);
    });

    it('아는 신원 → 로그인만(초대 소모 안 함, 사용자 그대로)', async () => {
      const first = await newInvite();
      const s = sub();
      await login(h, { challenge: appPair().challenge, sub: s, inviteToken: first.token });
      const spare = await newInvite();
      const r = await login(h, { challenge: appPair().challenge, sub: s, inviteToken: spare.token });
      expect(r.ticket).not.toBeNull();
      const [row] = await h.t.db.select().from(invites).where(eq(invites.id, spare.id));
      expect(row!.usedBy).toBeNull();
      expect(await h.t.db.select().from(authIdentities).where(eq(authIdentities.subject, s))).toHaveLength(1);
    });

    it('아는 신원은 초대 없이도 로그인', async () => {
      const inv = await newInvite();
      const s = sub();
      await login(h, { challenge: appPair().challenge, sub: s, inviteToken: inv.token });
      expect((await login(h, { challenge: appPair().challenge, sub: s })).ticket).not.toBeNull();
    });

    it('모르는 신원 + 초대 없음 → invite_required, 사용자 안 생김', async () => {
      const s = sub();
      const r = await login(h, { challenge: appPair().challenge, sub: s });
      expect(r.location).toBe('https://pickle.test/app/ticket?error=invite_required');
      expect(await h.t.db.select().from(authIdentities).where(eq(authIdentities.subject, s))).toHaveLength(0);
    });

    it('시작과 콜백 사이에 초대가 쓰였으면 invite_required, 가입이 되돌려진다', async () => {
      const inv = await newInvite();
      const [other] = await h.t.db.insert(users).values({}).returning();
      const { challenge } = appPair();
      const s = sub();
      // start 까지만 간 뒤 다른 사람이 초대를 쓴다
      const start = await h.app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${challenge}&invite_token=${inv.token}` });
      const a = new URL(decodeURIComponent(new URL(start.headers.location as string).searchParams.get('next')!), 'http://x').searchParams;
      expect(await consumeInvite(h.t.db, inv.id, other!.id)).toBe(true);
      const code = h.idp.issueCode({ sub: s, nonce: a.get('nonce')!, challenge: a.get('code_challenge')! });
      const cb = await h.app.inject({ method: 'GET', url: `/auth/callback?code=${code}&state=${a.get('state')}` });
      expect(cb.headers.location).toBe('https://pickle.test/app/ticket?error=invite_required');
      expect(await h.t.db.select().from(authIdentities).where(eq(authIdentities.subject, s))).toHaveLength(0);
    });

    it('같은 신원이 두 초대로 동시에 가입해도 사용자는 하나', async () => {
      const [a, b] = [await newInvite(), await newInvite()];
      const s = sub();
      const rs = await Promise.all([
        login(h, { challenge: appPair().challenge, sub: s, inviteToken: a.token }),
        login(h, { challenge: appPair().challenge, sub: s, inviteToken: b.token }),
      ]);
      expect(rs.every((r) => r.ticket)).toBe(true);
      expect(await h.t.db.select().from(authIdentities).where(eq(authIdentities.subject, s))).toHaveLength(1);
    });

    it('없는 state·재사용한 state → state_expired', async () => {
      const inv = await newInvite();
      const { challenge } = appPair();
      const bad = await login(h, { challenge, sub: sub(), inviteToken: inv.token, stateOverride: 'nope' });
      expect(bad.error).toBe('state_expired');
      const ok = await login(h, { challenge, sub: sub(), inviteToken: inv.token });
      expect(ok.ticket).not.toBeNull();
      const replay = await h.app.inject({ method: 'GET', url: `/auth/callback?code=x&state=${ok.state}` });
      expect(replay.headers.location).toBe('https://pickle.test/app/ticket?error=state_expired');
    });

    it('진행 값이 만료되면 state_expired, 토큰 교환은 부르지 않는다', async () => {
      const inv = await newInvite();
      const { challenge } = appPair();
      const start = await h.app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${challenge}&invite_token=${inv.token}` });
      const a = new URL(decodeURIComponent(new URL(start.headers.location as string).searchParams.get('next')!), 'http://x').searchParams;
      const before = h.idp.tokenCalls;
      h.clock.now += 601_000;
      const cb = await h.app.inject({ method: 'GET', url: `/auth/callback?code=c&state=${a.get('state')}` });
      expect(cb.headers.location).toBe('https://pickle.test/app/ticket?error=state_expired');
      expect(h.idp.tokenCalls).toBe(before);
    });

    it('nonce 불일치·다른 대상(aud)·다른 발급자 → server_error, 사용자 안 생김', async () => {
      for (const tamper of [{ nonce: 'other' }, { aud: 'someone-else' }, { iss: 'https://evil.test' }]) {
        const inv = await newInvite();
        const s = sub();
        const r = await login(h, { challenge: appPair().challenge, sub: s, inviteToken: inv.token, tamper });
        expect(r.error, JSON.stringify(tamper)).toBe('server_error');
        expect(await h.t.db.select().from(authIdentities).where(eq(authIdentities.subject, s))).toHaveLength(0);
      }
    });

    it('access_denied 는 그대로, 그 밖의 IdP 오류는 server_error', async () => {
      const mk = async () => {
        const start = await h.app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${appPair().challenge}` });
        return new URL(decodeURIComponent(new URL(start.headers.location as string).searchParams.get('next')!), 'http://x').searchParams.get('state')!;
      };
      const denied = await h.app.inject({ method: 'GET', url: `/auth/callback?error=access_denied&state=${await mk()}` });
      expect(denied.headers.location).toBe('https://pickle.test/app/ticket?error=access_denied');
      const other = await h.app.inject({ method: 'GET', url: `/auth/callback?error=temporarily_unavailable&state=${await mk()}` });
      expect(other.headers.location).toBe('https://pickle.test/app/ticket?error=server_error');
    });

    it('코드를 잘못 내면(가짜 IdP 가 거부) server_error', async () => {
      const { challenge } = appPair();
      const start = await h.app.inject({ method: 'GET', url: `/auth/start?provider=google&app_challenge=${challenge}` });
      const state = new URL(decodeURIComponent(new URL(start.headers.location as string).searchParams.get('next')!), 'http://x').searchParams.get('state');
      const cb = await h.app.inject({ method: 'GET', url: `/auth/callback?code=unknown&state=${state}` });
      expect(cb.headers.location).toBe('https://pickle.test/app/ticket?error=server_error');
    });
  });

  describe('로그인을 끝내지 못한 가입', () => {
    let ip = 0;
    const freshInvite = async () => {
      const [code] = await issueInvites(h.t.db, 1, 'test');
      return code!;
    };
    /** 앱처럼 코드를 확인해 inviteToken 을 받는다. */
    const check = (code: string) => h.app.inject({ method: 'POST', url: '/v1/invites/check', payload: { code }, headers: { 'x-forwarded-for': `192.0.2.${++ip}` } });
    const tokenOf = async (code: string) => {
      const res = await check(code);
      expect(res.statusCode).toBe(200);
      return res.json<{ inviteToken: string }>().inviteToken;
    };
    const redeem = (ticket: string, verifier: string) =>
      h.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: { ticket, appVerifier: verifier, device: { id: randomUUID(), model: 'Pixel', appVersion: '1.0' } } });
    /** 콜백까지 갔지만 티켓을 늦게 내 세션을 못 받은 상태. */
    const abandoned = async () => {
      const code = await freshInvite();
      const token = await tokenOf(code);
      const s = sub();
      const { challenge, verifier } = appPair();
      const r = await login(h, { challenge, sub: s, inviteToken: token });
      h.clock.now += 301_000;
      expect((await redeem(r.ticket!, verifier)).statusCode).toBe(400);
      return { code, token, s };
    };
    const signups = async () => (await h.t.db.select().from(users)).length;

    it('같은 코드로 같은 계정이 다시 들어오고, 끝낸 뒤에는 쓴 코드다', async () => {
      const { code, s } = await abandoned();
      const before = await signups();
      const { challenge, verifier } = appPair();
      const r = await login(h, { challenge, sub: s, inviteToken: await tokenOf(code) });
      expect((await redeem(r.ticket!, verifier)).statusCode).toBe(200);
      expect(await signups()).toBe(before);
      expect((await check(code)).json()).toMatchObject({ error: { code: 'invite_used' } });
    });

    it('로그인 화면에 남아 처음 받은 inviteToken 으로 다시 눌러도 들어온다', async () => {
      const { token, s } = await abandoned();
      expect((await login(h, { challenge: appPair().challenge, sub: s, inviteToken: token })).ticket).not.toBeNull();
    });

    it('다른 계정은 동시에 와도 그 코드로 가입하지 못한다', async () => {
      const { code } = await abandoned();
      const token = await tokenOf(code);
      const before = await signups();
      const rs = await Promise.all([1, 2].map(() => login(h, { challenge: appPair().challenge, sub: sub(), inviteToken: token })));
      expect(rs.map((r) => r.error)).toEqual(['invite_required', 'invite_required']);
      expect(await signups()).toBe(before);
    });

    it('새 코드에 두 사람이 동시에 와도 한 사람만 가입한다', async () => {
      const token = await tokenOf(await freshInvite());
      const before = await signups();
      const rs = await Promise.all([1, 2].map(() => login(h, { challenge: appPair().challenge, sub: sub(), inviteToken: token })));
      expect(rs.filter((r) => r.ticket)).toHaveLength(1);
      expect(await signups()).toBe(before + 1);
    });

    it('환경 값이 짧아도 티켓은 5분 아래로 내려가지 않는다', async () => {
      const { loadConfig } = await import('../src/config.js');
      expect(loadConfig({ ...TEST_ENV, AUTH_TICKET_TTL_SECONDS: '60' }).authTicketTtlSeconds).toBe(300);
    });
  });

  describe('GET /app/ticket · assetlinks', () => {
    it('티켓을 쓰지 않고 「앱에서 열기」 intent 링크만 둔다', async () => {
      const inv = await newInvite();
      const r = await login(h, { challenge: appPair().challenge, sub: sub(), inviteToken: inv.token });
      const res = await h.app.inject({ method: 'GET', url: `/app/ticket?t=${r.ticket}`, headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14)' } });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.body).toContain('앱에서 열기');
      expect(res.body).toContain(`intent://pickle.test/app/ticket?t=${r.ticket}#Intent;scheme=https;package=app.pickleclone.test;end`);
      const [t] = await h.t.db.select().from(authTickets).where(eq(authTickets.id, r.ticket!));
      expect(t!.usedAt).toBeNull();
    });

    it('오류 코드는 문구로, 입력은 이스케이프', async () => {
      const res = await h.app.inject({ method: 'GET', url: '/app/ticket?error=invite_required&t=%22%3E%3Cscript%3E' });
      expect(res.body).toContain('초대 코드가 필요해요');
      expect(res.body).not.toContain('<script>');
    });

    it('assetlinks: 릴리스·고정 debug 지문이 기본, 다른 지문은 env 로 더한다', async () => {
      const res = await h.app.inject({ method: 'GET', url: '/.well-known/assetlinks.json' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([
        {
          relation: ['delegate_permission/common.handle_all_urls'],
          target: {
            namespace: 'android_app',
            package_name: 'app.pickleclone.test',
            sha256_cert_fingerprints: [
              '90:69:6B:51:85:8F:DC:0D:7E:3C:E6:E0:C4:57:11:AD:B2:B5:DA:35:19:77:E9:98:73:7B:4D:20:0F:05:88:AB',
              '92:E2:23:C8:2F:8C:7D:0C:35:D9:63:77:7C:92:FD:BD:45:3E:94:E1:65:84:49:2D:E6:17:BF:E5:71:D9:75:EC',
            ],
          },
        },
      ]);
      const { loadConfig } = await import('../src/config.js');
      const { TEST_ENV } = await import('./helpers.js');
      const cfg = loadConfig({ ...TEST_ENV, ASSETLINKS_EXTRA_SHA256: 'aa:bb, cc:dd' });
      expect(cfg.assetlinksFingerprints.slice(2)).toEqual(['AA:BB', 'CC:DD']);
      // `apksigner verify --print-certs` 가 찍는 콜론 없는 지문
      const bare = loadConfig({ ...TEST_ENV, ASSETLINKS_EXTRA_SHA256: 'ab'.repeat(32) });
      expect(bare.assetlinksFingerprints.at(-1)).toBe(Array(32).fill('AB').join(':'));
    });
  });
});
