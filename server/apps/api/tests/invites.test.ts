import { jwtVerify } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consumeInvite, hashInviteCode, invites, issueInvites, normalizeInviteCode, sessions, users } from '@pickle/db';
import { eq } from 'drizzle-orm';
import { createHarness, TEST_ENV, type Harness } from './helpers.js';

describe('초대 코드', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  const check = (code: unknown, headers: Record<string, string> = {}, ip = '198.51.100.1') =>
    h.app.inject({ method: 'POST', url: '/v1/invites/check', payload: { code }, headers: { 'x-forwarded-for': ip, ...headers } });

  it('발급: 10자 이상 무작위, 해시만 저장, 서로 다름', async () => {
    const codes = await issueInvites(h.t.db, 5, 'test');
    expect(new Set(codes).size).toBe(5);
    for (const c of codes) expect(normalizeInviteCode(c).length).toBeGreaterThanOrEqual(10);
    const rows = await h.t.db.select().from(invites).where(eq(invites.codeHash, hashInviteCode(codes[0]!)));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.codeHash).not.toContain(normalizeInviteCode(codes[0]!));
    expect(rows[0]!.usedBy).toBeNull();
  });

  it('맞는 코드(소문자·하이픈 없이도) → inviteToken, 수명은 환경 값', async () => {
    const [code] = await issueInvites(h.t.db, 1, 'test');
    const res = await check(code!.toLowerCase().replaceAll('-', ''), {}, '198.51.100.2');
    expect(res.statusCode).toBe(200);
    const { inviteToken } = res.json() as { inviteToken: string };
    const { payload } = await jwtVerify(inviteToken, new TextEncoder().encode(TEST_ENV.SESSION_JWT_SECRET!), {
      currentDate: new Date(h.clock.now),
    });
    expect(payload.typ).toBe('invite');
    expect(payload.exp! - payload.iat!).toBe(600);
  });

  it('틀린 코드 → 400 invite_invalid', async () => {
    const res = await check('AAAA-AAAA-AAAA', {}, '198.51.100.3');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: { code: 'invite_invalid', message: expect.any(String) } });
  });

  it('이미 쓴 코드 → 409 invite_used', async () => {
    const [code] = await issueInvites(h.t.db, 1, 'test');
    const [inv] = await h.t.db.select().from(invites).where(eq(invites.codeHash, hashInviteCode(code!)));
    const [u] = await h.t.db.insert(users).values({}).returning();
    expect(await consumeInvite(h.t.db, inv!.id, u!.id)).toBe(true);
    await h.t.db.insert(sessions).values({ userId: u!.id, refreshHash: 'h', expiresAt: new Date(h.clock.now + 1000) });
    const res = await check(code, {}, '198.51.100.4');
    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('invite_used');
  });

  it('코드가 없거나 문자열이 아니면 400', async () => {
    expect((await check(undefined, {}, '198.51.100.5')).statusCode).toBe(400);
    expect((await check(12345, {}, '198.51.100.5')).statusCode).toBe(400);
  });

  it('같은 IP 가 한도(3회)를 넘으면 429, 창이 지나면 풀린다', async () => {
    for (let i = 0; i < 3; i++) expect((await check('ZZZZ-ZZZZ-ZZZZ', {}, '198.51.100.11')).statusCode).toBe(400);
    const blocked = await check('ZZZZ-ZZZZ-ZZZZ', {}, '198.51.100.11');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    // 다른 IP 는 영향 없음
    expect((await check('ZZZZ-ZZZZ-ZZZZ', {}, '198.51.100.12')).statusCode).toBe(400);
    h.clock.now += 601_000;
    expect((await check('ZZZZ-ZZZZ-ZZZZ', {}, '198.51.100.11')).statusCode).toBe(400);
  });

  it('같은 기기가 IP 를 바꿔도 한도를 넘으면 429', async () => {
    const dev = { 'x-device-id': 'device-abc' };
    for (let i = 0; i < 3; i++) await check('ZZZZ-ZZZZ-ZZZZ', dev, `203.0.113.${i + 1}`);
    expect((await check('ZZZZ-ZZZZ-ZZZZ', dev, '203.0.113.9')).statusCode).toBe(429);
  });

  it('맞는 코드는 한도에 세지 않는다(같은 공인 IP 의 다른 사용자)', async () => {
    const codes = await issueInvites(h.t.db, 5, 'test');
    for (const c of codes) expect((await check(c, {}, '198.51.100.21')).statusCode).toBe(200);
    expect((await check('ZZZZ-ZZZZ-ZZZZ', {}, '198.51.100.21')).statusCode).toBe(400);
  });

  it('X-Forwarded-For 왼쪽에 값을 바꿔 적어도 프록시가 붙인 실제 주소로 센다', async () => {
    // 프록시(믿는 연결)가 맨 오른쪽에 실제 클라이언트 주소를 덧붙인다.
    for (let i = 0; i < 3; i++) await check('ZZZZ-ZZZZ-ZZZZ', {}, `203.0.113.${100 + i}, 198.51.100.31`);
    const res = await check('ZZZZ-ZZZZ-ZZZZ', {}, '203.0.113.200, 198.51.100.31');
    expect(res.statusCode).toBe(429);
  });

  it('믿는 프록시가 아닌 연결이 보낸 X-Forwarded-For 는 무시한다', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/v1/invites/check',
      remoteAddress: '192.0.2.10',
      payload: { code: 'ZZZZ-ZZZZ-ZZZZ' },
      headers: { 'x-forwarded-for': '203.0.113.50' },
    });
    expect(res.statusCode).toBe(400);
    for (let i = 0; i < 3; i++) {
      await h.app.inject({ method: 'POST', url: '/v1/invites/check', remoteAddress: '192.0.2.10', payload: { code: 'ZZZZ-ZZZZ-ZZZZ' }, headers: { 'x-forwarded-for': `203.0.113.${60 + i}` } });
    }
    const blocked = await h.app.inject({ method: 'POST', url: '/v1/invites/check', remoteAddress: '192.0.2.10', payload: { code: 'ZZZZ-ZZZZ-ZZZZ' }, headers: { 'x-forwarded-for': '203.0.113.99' } });
    expect(blocked.statusCode).toBe(429);
  });
});
