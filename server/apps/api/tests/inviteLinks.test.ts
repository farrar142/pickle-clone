import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { consumeInvite, hashInviteCode, invites, pickles, sessions, users, serverLimits } from '@pickle/db';
import type { CreatedInviteLink, InviteLinksResponse } from '@pickle/protocol';
import { signAccessToken } from '../src/session.js';
import { storeLimits } from '@pickle/events/testing';
import { bearer, createHarness, type Harness } from './helpers.js';

const DAY = 24 * 60 * 60 * 1000;

describe('초대 링크', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ inviteLinkTtlDays: 7 });
  });
  afterAll(() => h.close());

  async function member(): Promise<{ id: string; auth: () => Promise<Record<string, string>> }> {
    const [u] = await h.t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id });
    await h.t.db.insert(pickles).values({ userId: u!.id, name: '피클' });
    const [s] = await h.t.db.insert(sessions).values({ userId: u!.id, refreshHash: randomUUID(), expiresAt: new Date(h.clock.now + 365 * DAY) }).returning({ id: sessions.id });
    // 시험이 시각을 당기므로 부를 때마다 토큰을 새로 만든다.
    return { id: u!.id, auth: async () => bearer({ accessToken: await signAccessToken(h.config, u!.id, s!.id, h.clock.now) }) };
  }
  type Member = Awaited<ReturnType<typeof member>>;
  const create = async (m: Member) => h.app.inject({ method: 'POST', url: '/v1/invite-links', headers: await m.auth() });
  const list = async (m: Member) => (await h.app.inject({ url: '/v1/invite-links', headers: await m.auth() })).json() as InviteLinksResponse;
  const revoke = async (m: Member, id: string) => h.app.inject({ method: 'DELETE', url: `/v1/invite-links/${id}`, headers: await m.auth() });
  let ip = 0;
  const nextIp = () => `198.51.100.${++ip}`;
  const check = (code: string) => h.app.inject({ method: 'POST', url: '/v1/invites/check', payload: { code }, headers: { 'x-forwarded-for': nextIp() } });
  const join = (code: string, from = nextIp()) => h.app.inject({ url: `/join/${code}`, headers: { 'x-forwarded-for': from, 'user-agent': 'Mozilla/5.0 (Linux; Android 14)' } });
  const inviteId = async (code: string) => (await h.t.db.select().from(invites).where(eq(invites.codeHash, hashInviteCode(code))))[0]!.id;
  const newUserId = async () => (await h.t.db.insert(users).values({}).returning())[0]!.id;

  it('만들기: 링크·7일, check 는 만든 사람의 연락처 ID 를 준다', async () => {
    const a = await member();
    const res = await create(a);
    expect(res.statusCode).toBe(201);
    const made = res.json() as CreatedInviteLink;
    expect(made.url).toBe(`https://pickle.test/join/${made.code}`);
    expect(Date.parse(made.expiresAt) - h.clock.now).toBe(7 * DAY);

    const [p] = await h.t.db.select().from(pickles).where(eq(pickles.userId, a.id));
    expect((await check(made.code)).json()).toEqual({ inviteToken: expect.any(String), inviterContactId: p!.contactId });

    const page = await join(made.code);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain(made.code);
    expect(page.body).toContain('앱에서 열기');
    expect(page.body).toContain('releases/latest');
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['referrer-policy']).toBe('no-referrer');
  });

  it('5개까지. 취소·만료한 것은 돌려받고 쓴 것은 돌려받지 않는다', async () => {
    const a = await member();
    const made: CreatedInviteLink[] = [];
    for (let i = 0; i < 5; i++) made.push((await create(a)).json() as CreatedInviteLink);
    expect((await create(a)).statusCode).toBe(409);
    expect((await list(a)).blockedReason).toBe('invite_limit');

    expect(await consumeInvite(h.t.db, await inviteId(made[0]!.code), await newUserId(), new Date(h.clock.now))).toBe(true);
    expect((await revoke(a, made[0]!.id)).statusCode).toBe(409);
    expect((await revoke(a, made[1]!.id)).statusCode).toBe(204);
    expect((await revoke(a, made[1]!.id)).statusCode).toBe(204);
    expect((await list(a)).remaining).toBe(1);

    h.clock.now += 7 * DAY;
    const after = await list(a);
    expect(after.remaining).toBe(4);
    expect(after.items.map((x) => x.status).sort()).toEqual(['expired', 'expired', 'expired', 'revoked', 'used']);
    expect(JSON.stringify(after)).not.toContain(made[0]!.code);
  });

  it('만료·취소한 초대로는 가입할 수 없고, 토큰을 받은 뒤에 취소해도 같다', async () => {
    const a = await member();
    const revoked = (await create(a)).json() as CreatedInviteLink;
    const expired = (await create(a)).json() as CreatedInviteLink;
    const { inviteToken } = (await check(revoked.code)).json() as { inviteToken: string };
    await revoke(a, revoked.id);

    const start = await h.app.inject({ url: `/auth/start?provider=google&app_challenge=${'a'.repeat(43)}&invite_token=${inviteToken}`, headers: { 'x-forwarded-for': nextIp() } });
    expect(start.headers.location).toContain('error=invite_required');
    expect(await consumeInvite(h.t.db, await inviteId(revoked.code), await newUserId(), new Date(h.clock.now))).toBe(false);

    h.clock.now += 7 * DAY;
    expect(await consumeInvite(h.t.db, await inviteId(expired.code), await newUserId(), new Date(h.clock.now))).toBe(false);
    for (const code of [revoked.code, expired.code]) {
      const res = await check(code);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: { code: 'invite_closed', message: '쓸 수 없는 초대예요.' } });
      const page = await join(code);
      expect(page.statusCode).toBe(404);
      expect(page.body).toContain('쓸 수 없는 초대예요');
      expect(page.body).not.toContain(code);
    }
  });

  it('링크로 가입한 계정도 바로 만든다', async () => {
    const a = await member();
    const made = (await create(a)).json() as CreatedInviteLink;
    const b = await member();
    await consumeInvite(h.t.db, await inviteId(made.code), b.id, new Date(h.clock.now));
    expect(await list(b)).toMatchObject({ remaining: 5, blockedReason: null });
    expect((await create(b)).statusCode).toBe(201);
  });

  it('남의 초대는 404', async () => {
    const a = await member();
    const made = (await create(a)).json() as CreatedInviteLink;
    const other = await member();
    expect((await revoke(other, made.id)).statusCode).toBe(404);
    expect((await revoke(other, 'nope')).statusCode).toBe(404);
    expect((await list(other)).items).toEqual([]);
  });

  it('INVITE_LINK_TTL_DAYS 가 없으면 만료가 없고, INVITE_LINK_MAX 만큼 만든다', async () => {
    const a = await member();
    Object.assign(h.config, { inviteLinkTtlDays: null, inviteLinkMax: 2 });
    try {
      const made = (await create(a)).json() as CreatedInviteLink;
      // 지난 앱은 `expiresAt` 을 글로만 읽는다.
      expect(made.expiresAt).toBe('');
      h.clock.now += 300 * DAY;
      expect((await list(a)).items).toEqual([expect.objectContaining({ id: made.id, status: 'active', expiresAt: '' })]);
      expect((await check(made.code)).statusCode).toBe(200);
      expect((await create(a)).statusCode).toBe(201);
      expect((await create(a)).statusCode).toBe(409);
    } finally {
      Object.assign(h.config, { inviteLinkTtlDays: 7, inviteLinkMax: 5 });
    }
  });

  it('저장한 링크 수와 만료를 1분 안에 따른다. 만든 링크의 만료는 그대로다', async () => {
    const a = await member();
    const first = (await create(a)).json() as CreatedInviteLink;
    try {
      await storeLimits(h.t.db, { inviteLinkMax: 1, inviteLinkTtlDays: 1 });
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
      expect((await create(a)).statusCode).toBe(409);
      expect((await list(a)).remaining).toBe(0);
      await storeLimits(h.t.db, { inviteLinkMax: 2 });
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
      const second = (await create(a)).json() as CreatedInviteLink;
      expect(Date.parse(second.expiresAt) - h.clock.now).toBe(DAY);
      expect((await list(a)).items.find((i) => i.id === first.id)!.expiresAt).toBe(first.expiresAt);
    } finally {
      vi.useRealTimers();
      await h.t.db.delete(serverLimits);
    }
  });

  it('/join 은 IP 마다 횟수를 막는다', async () => {
    for (let i = 0; i < 30; i++) await join('nope', '203.0.113.7');
    expect((await join('nope', '203.0.113.7')).statusCode).toBe(429);
  });
});
