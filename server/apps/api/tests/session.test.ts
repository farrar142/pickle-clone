import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authTickets, devices, messages, sessions } from '@pickle/db';
import { ownedOr404, requireAuth } from '../src/auth.js';
import { signAccessToken } from '../src/session.js';
import { appPair, bearer, createHarness, loginNewUser, newSession, type Harness } from './helpers.js';

describe('세션', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  const redeem = (payload: unknown) => h.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: payload as object });
  const refresh = (refreshToken: string) => h.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken } });
  const logout = (accessToken: string) => h.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { authorization: `Bearer ${accessToken}` } });
  const device = () => ({ id: randomUUID(), model: 'Pixel', appVersion: '1.0' });

  describe('POST /v1/auth/ticket/redeem', () => {
    it('티켓 + 맞는 appVerifier → 토큰 둘과 사용자, 기기·세션 기록', async () => {
      const { ticket, verifier } = await loginNewUser(h);
      const d = device();
      const res = await redeem({ ticket, appVerifier: verifier, device: d });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.user).toMatchObject({ onboardingStep: 'terms', name: null });
      expect(body.refreshToken).toMatch(/^[0-9a-f-]{36}\./);
      const [dev] = await h.t.db.select().from(devices).where(eq(devices.id, d.id));
      expect(dev).toMatchObject({ userId: body.user.id, model: 'Pixel', appVersion: '1.0' });
      const [s] = await h.t.db.select().from(sessions).where(eq(sessions.deviceId, d.id));
      expect(s!.expiresAt.getTime()).toBe(h.clock.now + h.config.refreshTokenTtlSeconds * 1000);
    });

    it('티켓 재사용은 거부', async () => {
      const { ticket, verifier } = await loginNewUser(h);
      expect((await redeem({ ticket, appVerifier: verifier, device: device() })).statusCode).toBe(200);
      const again = await redeem({ ticket, appVerifier: verifier, device: device() });
      expect(again.statusCode).toBe(400);
      expect(again.json().error.code).toBe('ticket_invalid');
    });

    it('만료된 티켓(5분 뒤)은 거부', async () => {
      const { ticket, verifier } = await loginNewUser(h);
      h.clock.now += 301_000;
      expect((await redeem({ ticket, appVerifier: verifier, device: device() })).statusCode).toBe(400);
    });

    it('appVerifier 가 다르면 거부하되 티켓은 태우지 않는다', async () => {
      const { ticket, verifier } = await loginNewUser(h);
      const wrong = await redeem({ ticket, appVerifier: appPair().verifier, device: device() });
      expect(wrong.statusCode).toBe(400);
      const [t] = await h.t.db.select().from(authTickets).where(eq(authTickets.id, ticket));
      expect(t!.usedAt).toBeNull();
      expect((await redeem({ ticket, appVerifier: verifier, device: device() })).statusCode).toBe(200);
    });

    it('같은 티켓을 동시에 내면 한 쪽만 성공', async () => {
      const { ticket, verifier } = await loginNewUser(h);
      const rs = await Promise.all([1, 2, 3].map(() => redeem({ ticket, appVerifier: verifier, device: device() })));
      expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 400, 400]);
    });

    it('요청이 틀리면(기기 id 가 uuid 아님·티켓 없음) 400', async () => {
      const { ticket, verifier } = await loginNewUser(h);
      expect((await redeem({ ticket, appVerifier: verifier, device: { id: 'x' } })).statusCode).toBe(400);
      expect((await redeem({ appVerifier: verifier, device: device() })).statusCode).toBe(400);
      expect((await redeem({ ticket: randomUUID(), appVerifier: verifier, device: device() })).statusCode).toBe(400);
    });

    it('같은 기기에 다른 사람이 로그인하면 앞사람의 세션·푸시 토큰이 사라진다', async () => {
      const a = await newSession(h);
      await h.t.db.update(devices).set({ fcmToken: 'fcm-a' }).where(eq(devices.id, a.deviceId));
      const b = await newSession(h, a.deviceId);
      const [dev] = await h.t.db.select().from(devices).where(eq(devices.id, a.deviceId));
      expect(dev).toMatchObject({ userId: b.user.id, fcmToken: null });
      expect((await logout(a.accessToken)).statusCode).toBe(401);
      expect((await refresh(a.refreshToken)).statusCode).toBe(401);
      expect((await logout(b.accessToken)).statusCode).toBe(204);
    });
  });

  describe('POST /v1/auth/refresh', () => {
    it('회전: 새 토큰 쌍을 주고 새 갱신 토큰도 쓸 수 있다', async () => {
      const s = await newSession(h);
      const r1 = await refresh(s.refreshToken);
      expect(r1.statusCode).toBe(200);
      expect(r1.json().refreshToken).not.toBe(s.refreshToken);
      h.clock.now += 11_000;
      const r2 = await refresh(r1.json().refreshToken);
      expect(r2.statusCode).toBe(200);
    });

    it('같은 갱신 토큰으로 동시에 와도 새 토큰은 한 번만 만들어지고 모두 같은 토큰을 받는다', async () => {
      const s = await newSession(h);
      const rs = await Promise.all([1, 2, 3, 4, 5].map(() => refresh(s.refreshToken)));
      expect(rs.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
      expect(new Set(rs.map((r) => r.json().refreshToken)).size).toBe(1);
      const [row] = await h.t.db.select().from(sessions).where(eq(sessions.userId, s.user.id));
      expect(row!.refreshGen).toBe(1);
    });

    it('유예(10초) 안에서는 직전 토큰을 다시 받아 같은 새 토큰을 준다', async () => {
      const s = await newSession(h);
      const first = await refresh(s.refreshToken);
      h.clock.now += 5_000;
      const again = await refresh(s.refreshToken);
      expect(again.statusCode).toBe(200);
      expect(again.json().refreshToken).toBe(first.json().refreshToken);
    });

    it('유예가 지난 뒤 직전 토큰이 오면 거부하고 세션을 닫는다', async () => {
      const s = await newSession(h);
      const first = await refresh(s.refreshToken);
      h.clock.now += 11_000;
      expect((await refresh(s.refreshToken)).statusCode).toBe(401);
      expect((await refresh(first.json().refreshToken)).statusCode).toBe(401);
      expect((await logout(first.json().accessToken)).statusCode).toBe(401);
    });

    it('모르는·꼴이 틀린·만료된 갱신 토큰은 401', async () => {
      const s = await newSession(h);
      expect((await refresh('garbage')).statusCode).toBe(401);
      expect((await refresh(`${s.refreshToken.slice(0, -2)}xx`)).statusCode).toBe(401);
      h.clock.now += (h.config.refreshTokenTtlSeconds + 1) * 1000;
      expect((await refresh(s.refreshToken)).statusCode).toBe(401);
    });
  });

  describe('POST /v1/auth/logout · Bearer', () => {
    it('로그아웃하면 세션이 닫히고 그 기기 fcm_token 만 지워진다', async () => {
      const a = await newSession(h);
      const b = await newSession(h);
      await h.t.db.update(devices).set({ fcmToken: 'fcm-a' }).where(eq(devices.id, a.deviceId));
      await h.t.db.update(devices).set({ fcmToken: 'fcm-b' }).where(eq(devices.id, b.deviceId));
      expect((await logout(a.accessToken)).statusCode).toBe(204);
      const [da] = await h.t.db.select().from(devices).where(eq(devices.id, a.deviceId));
      const [db_] = await h.t.db.select().from(devices).where(eq(devices.id, b.deviceId));
      expect(da!.fcmToken).toBeNull();
      expect(db_!.fcmToken).toBe('fcm-b');
      // 만료 전인 액세스 토큰·갱신 토큰도 더는 안 된다
      expect((await logout(a.accessToken)).statusCode).toBe(401);
      expect((await refresh(a.refreshToken)).statusCode).toBe(401);
      expect((await logout(b.accessToken)).statusCode).toBe(204);
    });

    it('Bearer 가 없거나 틀리거나 만료되면 401', async () => {
      const s = await newSession(h);
      expect((await h.app.inject({ method: 'POST', url: '/v1/auth/logout' })).json().error.code).toBe('unauthorized');
      expect((await logout('garbage')).statusCode).toBe(401);
      h.clock.now += (h.config.accessTokenTtlSeconds + 1) * 1000;
      const res = await logout(s.accessToken);
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('token_expired');
    });

    it('다른 비밀로 서명한 토큰은 거부', async () => {
      const s = await newSession(h);
      const [row] = await h.t.db.select().from(sessions).where(eq(sessions.userId, s.user.id));
      const forged = await signAccessToken({ ...h.config, sessionJwtSecret: 'x'.repeat(40) }, s.user.id, row!.id, h.clock.now);
      expect((await logout(forged)).statusCode).toBe(401);
    });
  });

  describe('소유자 404 규칙', () => {
    it('남의 자원과 없는 자원이 똑같이 404 로 보인다', async () => {
      const a = await newSession(h);
      const b = await newSession(h);
      const [msg] = await h.t.db.insert(messages).values({ userId: a.user.id, role: 'user', kind: 'text', body: {} }).returning();
      const ctx = { db: h.t.db, config: h.config, now: () => h.clock.now } as Parameters<typeof requireAuth>[0];
      const mini = Fastify();
      mini.get('/m/:id', { preHandler: requireAuth(ctx) }, async (req) => {
        const [row] = await h.t.db.select().from(messages).where(eq(messages.id, (req.params as { id: string }).id));
        return { id: ownedOr404(row, req.auth!.userId).id };
      });
      mini.setErrorHandler((e, _req, reply) => reply.status((e as { status?: number }).status ?? 500).send({ error: { code: (e as { code?: string }).code } }));
      const get = (id: string, s: { accessToken: string }) => mini.inject({ method: 'GET', url: `/m/${id}`, headers: bearer(s) });
      expect((await get(msg!.id, a)).statusCode).toBe(200);
      const theirs = await get(msg!.id, b);
      const missing = await get(randomUUID(), b);
      expect(theirs.statusCode).toBe(404);
      expect(theirs.body).toBe(missing.body);
      expect(missing.statusCode).toBe(404);
    });
  });
});
