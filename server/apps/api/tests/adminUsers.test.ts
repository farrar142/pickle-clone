// 관리자 화면의 사용자 칸(명세 24): 목록·찾기, 바로 초기화, 티켓 주기, 대화 열람, 정지.
import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { adminActions, calls, devices, events, messages, phoneCalls, pickles, sessions, staffAccessLogs, usageTickets, usageWindows, users } from '@pickle/db';
import { chargeUsage, phoneCountedSince, useTicket } from '@pickle/events';
import { loadUsageSettings } from '@pickle/protocol';
import type { RoomService } from '@pickle/voice';
import { newAdminSession } from '../src/admin/session.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const admins = new Set<string>();
const closed: string[] = [];
const rooms: RoomService = { createRoom: async () => {}, token: async () => 'token', deleteRoom: async (room) => void closed.push(room) };
const DAILY = loadUsageSettings(process.env).dailyUnits;
let h: Harness;
let adminId: string;
let cookie: string;

beforeAll(async () => {
  h = await createHarness({ admins }, { rooms });
  adminId = await person({ name: '운영자' });
  admins.add(adminId);
});
afterAll(async () => {
  await h.close();
});
afterEach(() => {
  delete process.env.USAGE_DAILY_UNITS;
  delete process.env.USAGE_WEEKLY_UNITS;
});

const now = () => new Date(h.clock.now);

async function person(o: Partial<typeof users.$inferInsert> & { pickleId?: string } = {}): Promise<string> {
  const { pickleId, ...columns } = o;
  const [user] = await h.t.db.insert(users).values({ onboardingStep: 'done', ...columns }).returning({ id: users.id });
  if (pickleId) await h.t.db.insert(pickles).values({ userId: user!.id, contactId: pickleId });
  return user!.id;
}

/** 시계를 옮긴 시험 뒤에도 쓰도록 그때그때 연다. */
async function signIn(): Promise<void> {
  cookie = `__Host-pickle_admin=${await h.t.db.transaction((tx) => newAdminSession(tx, { now: () => h.clock.now } as never, adminId))}`;
}

const get = async (url: string) => {
  await signIn();
  return h.app.inject({ method: 'GET', url, headers: { cookie } });
};
const post = async (url: string, form: Record<string, string> = {}) => {
  await signIn();
  return h.app.inject({ method: 'POST', url, headers: { cookie, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(form).toString() });
};

const actions = async (target: string) => (await h.t.db.select({ by: adminActions.adminId, action: adminActions.action }).from(adminActions).where(eq(adminActions.target, target))).map((a) => (expect(a.by).toBe(adminId), a.action));
const unused = async (userId: string) => {
  const rows = await h.t.db.select({ kind: usageTickets.kind }).from(usageTickets).where(and(eq(usageTickets.userId, userId), isNull(usageTickets.usedAt)));
  return { full: rows.filter((r) => r.kind === 'full').length, half: rows.filter((r) => r.kind === 'half').length };
};
const told = (userId: string) => h.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle')));
const changes = async (userId: string) => (await h.t.db.select({ payload: events.payload }).from(events).where(and(eq(events.userId, userId), eq(events.type, 'usage.changed'))).orderBy(events.seq)).map((e) => e.payload as Record<string, unknown>);
const used = async (userId: string) => (await h.t.db.select({ used: usageWindows.used }).from(usageWindows).where(eq(usageWindows.userId, userId)))[0]?.used ?? 0;

/** 목록의 이름들(보이는 차례). */
const listed = (body: string) => [...body.matchAll(/<div class="t"><span>([^<]*)<\/span>/g)].map((m) => m[1]);

describe('목록', () => {
  it('마지막으로 쓴 순이고 기기 접속과 세션 갱신 가운데 늦은 때를 본다', async () => {
    const tag = '순서';
    const at = (hours: number) => new Date(h.clock.now - hours * 3_600_000);
    const device = await person({ name: `${tag} 기기`, pickleId: 'ORDERAAAA2' });
    const renewed = await person({ name: `${tag} 갱신`, suspendedAt: now() });
    const never = await person({ name: `${tag} <script>`, onboardingStep: 'terms' });
    await person({ name: `${tag} 지움`, deletedAt: now() });
    await person({ name: `${tag} 지우는 중`, deletingAt: now() });
    await h.t.db.insert(devices).values([{ userId: device, lastSeenAt: at(2) }, { userId: renewed, lastSeenAt: at(30) }]);
    await h.t.db.insert(sessions).values({ userId: renewed, refreshHash: randomUUID(), expiresAt: at(-1), rotatedAt: at(1) });
    await chargeUsage(h.t.db, h.redis, device, DAILY / 4, now());

    const res = await get(`/admin/users?q=${encodeURIComponent(tag)}`);
    expect(res.statusCode).toBe(200);
    expect(listed(res.body)).toEqual([`${tag} 갱신`, `${tag} 기기`, `${tag} &#60;script&#62;`]);
    expect(res.body).toContain('<span class="chip r">정지</span>');
    expect(res.body).toContain('<span class="chip a">가입 중</span>');
    expect(res.body).toContain('<span class="s">25%</span>');
    expect(res.body).toContain('ORDERAAAA2 · 오늘 07:00');
    expect(res.body).toContain('3명 찾음');

    const detail = await get(`/admin/users/${never}`);
    expect(detail.body).toContain(`${tag} &#60;script&#62;`);
    expect(detail.body).not.toContain('<script>');
  });

  it('이름이나 피클 ID 로 찾고 50명씩 더 본다', async () => {
    await h.t.db.insert(users).values(Array.from({ length: 51 }, (_, i) => ({ name: `여럿 ${i}`, onboardingStep: 'done' })));
    await person({ name: '백_퍼%', pickleId: 'ABCDE23456' });
    const search = async (q: string, more = '') => (await get(`/admin/users?q=${encodeURIComponent(q)}${more}`)).body;

    expect(listed(await search('abcde-234 56'))).toEqual(['백_퍼%']);
    expect(listed(await search('_퍼%'))).toEqual(['백_퍼%']);
    expect(await search('없는 사람')).toContain('아직 없어요');

    const first = await search('여럿');
    expect(listed(first)).toHaveLength(50);
    expect(first).toContain('50명 넘게 찾음');
    expect(first).toContain(`href="/admin/users?q=${new URLSearchParams({ q: '여럿' }).toString().slice(2)}&#38;show=100#more"`);
    const all = await search('여럿', '&show=100');
    expect(listed(all)).toHaveLength(51);
    expect(all).not.toContain('더 보기');
    // 찾지 않은 목록도 50명씩이다.
    expect(listed((await get('/admin/users')).body)).toHaveLength(50);
  });

  it('없는 사람과 지운 사람은 404', async () => {
    const gone = await person({ deletedAt: now() });
    for (const id of [gone, randomUUID(), 'x']) expect((await get(`/admin/users/${id}`)).statusCode).toBe(404);
    expect((await post(`/admin/users/${gone}/suspend`, { reason: '까닭' })).statusCode).toBe(404);
  });
});

describe('한 사람', () => {
  it('가입일·마지막 사용·사용량·초기화 때·닿은 기간 한도·티켓 수를 보인다', async () => {
    const was = h.clock.now;
    // 2027-01-01 (금) 12:00 KST. 주 한도는 1월 4일에 초기화된다.
    h.clock.now = Date.parse('2027-01-01T03:00:00Z');
    process.env.USAGE_WEEKLY_UNITS = String(DAILY / 2);
    const id = await person({ name: '상세', pickleId: 'DETAILAAA2', createdAt: new Date('2026-12-21T03:00:00Z') });
    await h.t.db.insert(usageTickets).values([
      { userId: id, reason: 'admin', source: 'a', seq: 0 },
      { userId: id, reason: 'admin', source: 'b', seq: 0, kind: 'half' },
      { userId: id, reason: 'admin', source: 'c', seq: 0, usedAt: now() },
    ]);
    await chargeUsage(h.t.db, h.redis, id, DAILY / 2, now());
    const { body } = await get(`/admin/users/${id}`);
    for (const text of ['DETAILAAA2', '2026년 12월 21일', '50% <span class="s">· 새벽 4시에 초기화', '이번 주 한도에 닿음 · 1월 4일 초기화', '전체 1장 · 절반 1장']) expect(body).toContain(text);
    h.clock.now = was;
  });

  it('사용량 한도를 끈 서버는 사용량·티켓·초기화가 없고 요청도 되지 않는다', async () => {
    const id = await person({ name: '한도 없음' });
    await h.t.db.insert(usageWindows).values({ userId: id, used: 7, resetAt: new Date(h.clock.now + 3_600_000) });
    process.env.USAGE_DAILY_UNITS = '0';
    const { body } = await get(`/admin/users/${id}`);
    expect(body).toContain('대화 열람');
    for (const text of ['오늘 사용량', '티켓', '초기화']) expect(body).not.toContain(text);
    expect(body).not.toMatch(/\d%<\/span>/);
    expect((await post(`/admin/users/${id}/reset`)).statusCode).toBe(404);
    expect((await post(`/admin/users/${id}/tickets`, { kind: 'full', count: '1', key: randomUUID() })).statusCode).toBe(404);
    expect(await used(id)).toBe(7);
    expect(await unused(id)).toEqual({ full: 0, half: 0 });
    expect(await actions(id)).toEqual([]);
  });
});

describe('바로 초기화', () => {
  it('오늘 사용량과 전화 통수를 되돌리고 티켓은 그대로이며 앱에 알리되 말은 걸지 않는다', async () => {
    const s = await newSession(h);
    const id = s.user.id;
    await h.t.db.insert(usageTickets).values({ userId: id, reason: 'onboarding' });
    await chargeUsage(h.t.db, h.redis, id, DAILY, now());
    await h.t.db.insert(phoneCalls).values({ userId: id, label: '가게', purpose: '예약', status: 'completed', calledAt: now() });
    const usage = async () => (await h.app.inject({ method: 'GET', url: '/v1/usage', headers: bearer(s) })).json();
    expect(await usage()).toMatchObject({ exhausted: true, percent: 100 });
    const before = await told(id);

    const res = await post(`/admin/users/${id}/reset?q=abc`);
    expect([res.statusCode, res.headers.location]).toEqual([303, `/admin/users/${id}?q=abc`]);
    expect(await usage()).toMatchObject({ exhausted: false, percent: 0, tickets: 1 });
    expect((await changes(id)).at(-1)).toMatchObject({ exhausted: false, percent: 0, tickets: 1 });
    // 티켓을 쓴 때처럼 그 뒤의 전화만 센다.
    expect(await phoneCountedSince(h.t.db, id, new Date(h.clock.now - 3_600_000))).toEqual(now());
    expect(await told(id)).toEqual(before);
    expect(await actions(id)).toEqual(['usage.reset']);
  });

  it('주 한도에 닿아 있어도 되고 입력칸은 막힌 채이며 주 한도가 남아 보인다', async () => {
    process.env.USAGE_WEEKLY_UNITS = String(DAILY);
    const s = await newSession(h);
    await chargeUsage(h.t.db, h.redis, s.user.id, DAILY, now());
    expect((await post(`/admin/users/${s.user.id}/reset`)).statusCode).toBe(303);
    expect((await h.app.inject({ method: 'GET', url: '/v1/usage', headers: bearer(s) })).json()).toMatchObject({ exhausted: true, percent: 0, period: 'week' });
    expect((await get(`/admin/users/${s.user.id}`)).body).toContain('이번 주 한도에 닿음');
  });

  it('지난 창은 새 창으로 넘긴다', async () => {
    const id = await person();
    await h.t.db.insert(usageWindows).values({ userId: id, used: DAILY, resetAt: new Date(h.clock.now - 1) });
    await post(`/admin/users/${id}/reset`);
    const [w] = await h.t.db.select().from(usageWindows).where(eq(usageWindows.userId, id));
    expect(w!.used).toBe(0);
    expect(w!.resetAt.getTime()).toBeGreaterThan(h.clock.now);
  });

  it('사용량이 쌓이는 중이거나 티켓을 쓰는 중에 눌러도 셈이 맞는다', async () => {
    const id = await person();
    await h.t.db.insert(usageTickets).values({ userId: id, reason: 'onboarding' });
    await chargeUsage(h.t.db, h.redis, id, DAILY, now());
    await signIn();
    const reset = () => h.app.inject({ method: 'POST', url: `/admin/users/${id}/reset`, headers: { cookie, 'sec-fetch-site': 'same-origin' } });

    const [, ticket] = await Promise.all([reset(), useTicket(h.t.db, h.redis, id, { key: 'together', now: now() })]);
    // 티켓이 먼저면 한 장을 쓰고, 초기화가 먼저면 되돌릴 것이 없어 남는다.
    expect(await unused(id)).toEqual({ full: ticket === 'used' ? 0 : 1, half: 0 });
    expect(['used', 'unused']).toContain(ticket);
    expect(await used(id)).toBe(0);

    const charges = Array.from({ length: 10 }, () => chargeUsage(h.t.db, h.redis, id, 10, now()));
    await Promise.all([...charges.slice(0, 5), reset(), ...charges.slice(5)]);
    // 초기화 뒤에 쌓인 몫만 남는다.
    const left = await used(id);
    expect(left % 10).toBe(0);
    expect(left).toBeLessThanOrEqual(100);
    await reset();
    await chargeUsage(h.t.db, h.redis, id, 10, now());
    expect(await used(id)).toBe(10);
  });
});

describe('티켓 주기', () => {
  it('함께 온 같은 요청은 한 번만 주고 새로 준 것은 따로 는다', async () => {
    const id = await person();
    const key = randomUUID();
    await signIn();
    const give = (form: Record<string, string>) =>
      h.app.inject({ method: 'POST', url: `/admin/users/${id}/tickets`, headers: { cookie, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(form).toString() });

    const together = await Promise.all(Array.from({ length: 5 }, () => give({ kind: 'full', count: '3', key })));
    expect(together.map((r) => r.statusCode)).toEqual([303, 303, 303, 303, 303]);
    expect(await unused(id)).toEqual({ full: 3, half: 0 });
    expect((await give({ kind: 'full', count: '3', key })).statusCode).toBe(303);
    expect(await unused(id)).toEqual({ full: 3, half: 0 });
    expect(await actions(id)).toEqual(['ticket.grant']);

    // 다시 연 화면은 새 키를 준다.
    const next = /name="key" value="([^"]+)"/.exec((await get(`/admin/users/${id}`)).body)![1]!;
    expect(next).not.toBe(key);
    await give({ kind: 'full', count: '3', key: next });
    await give({ kind: 'half', count: '100', key: randomUUID() });
    expect(await unused(id)).toEqual({ full: 6, half: 100 });
    expect((await changes(id)).at(-1)).toMatchObject({ tickets: 6, halfTickets: 100 });
    expect(await told(id)).toEqual([]);
  });

  it('범위 밖이거나 숫자가 아니면 주지 않고 그 칸에 말한다', async () => {
    const id = await person();
    for (const count of ['0', '101', '-1', '1.5', 'abc', '', '1e2']) {
      const res = await post(`/admin/users/${id}/tickets`, { kind: 'full', count, key: randomUUID() });
      expect([count, res.statusCode]).toEqual([count, 400]);
      expect(res.body).toContain('id="count-error">장수는 1부터 100까지 적어 주세요');
      expect(res.body).toMatch(/name="count"[^>]*aria-describedby="count-error" autofocus/);
    }
    expect((await post(`/admin/users/${id}/tickets`, { kind: 'double', count: '1', key: randomUUID() })).statusCode).toBe(400);
    expect((await post(`/admin/users/${id}/tickets`, { kind: 'full', count: '1', key: '' })).statusCode).toBe(400);
    expect(await unused(id)).toEqual({ full: 0, half: 0 });
    expect(await actions(id)).toEqual([]);
  });
});

describe('대화 열람', () => {
  it('까닭이 비면 까닭 칸으로 가고, 있으면 기록을 남긴 뒤 가려서 보인다', async () => {
    const id = await person();
    await h.t.db.insert(messages).values({ userId: id, seq: 1, role: 'user', kind: 'text', body: { text: '<i>카드</i> 4111 1111 1111 1111' }, createdAt: now() });
    const logs = () => h.t.db.select({ staff: staffAccessLogs.staff, reason: staffAccessLogs.reason }).from(staffAccessLogs).where(eq(staffAccessLogs.targetUserId, id));
    expect((await get(`/admin/users/${id}`)).body).not.toContain('4111 1111');

    const blank = await post(`/admin/users/${id}/transcript`, { reason: '  ' });
    expect(blank.statusCode).toBe(400);
    expect(blank.body).toMatch(/name="reason" placeholder="까닭"[^>]*aria-describedby="reason-error" autofocus/);
    expect(blank.body).not.toContain('4111 1111');
    expect(await logs()).toEqual([]);

    const res = await post(`/admin/users/${id}/transcript`, { reason: '신고 확인' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toContain('&#60;i&#62;카드&#60;/i&#62;');
    expect(res.body).toContain('<b>사용자</b>');
    expect(res.body).not.toContain('4111 1111');
    expect(res.body).not.toContain('신고 확인');
    expect(await logs()).toEqual([{ staff: adminId, reason: '신고 확인' }]);
    expect(await actions(id)).toEqual([]);
  });
});

describe('정지', () => {
  it('까닭이 있어야 하고 통화를 끊고 앱을 막으며 풀면 다시 쓴다', async () => {
    const s = await newSession(h);
    const id = s.user.id;
    const [call] = await h.t.db.insert(calls).values({ userId: id, kind: 'user', status: 'active', activeAt: now() }).returning({ id: calls.id });
    const app = async () => (await h.app.inject({ method: 'GET', url: '/v1/usage', headers: bearer(s) })).statusCode;
    const row = async () => (await h.t.db.select({ at: users.suspendedAt, reason: users.suspensionReason }).from(users).where(eq(users.id, id)))[0];

    const page = (await get(`/admin/users/${id}`)).body;
    expect(page).toContain('까닭(사용자에게 보여요)');
    const blank = await post(`/admin/users/${id}/suspend`, { reason: ' ' });
    expect(blank.statusCode).toBe(400);
    expect(blank.body).toMatch(/name="reason"[^>]*aria-describedby="suspend-error" autofocus/);
    expect(await row()).toEqual({ at: null, reason: null });

    expect((await post(`/admin/users/${id}/suspend`, { reason: '약관 위반' })).statusCode).toBe(303);
    expect(await row()).toEqual({ at: now(), reason: '약관 위반' });
    expect(closed).toContain(call!.id);
    expect((await h.t.db.select({ status: calls.status }).from(calls).where(eq(calls.id, call!.id)))[0]).toEqual({ status: 'ended' });
    expect(await app()).toBe(403);
    const after = (await get(`/admin/users/${id}`)).body;
    expect(after).toContain('<dd>약관 위반</dd>');
    expect(after).toContain('정지 풀기');

    expect((await post(`/admin/users/${id}/unsuspend`)).statusCode).toBe(303);
    expect(await row()).toEqual({ at: null, reason: null });
    expect(await app()).toBe(200);
    expect(await actions(id)).toEqual(['user.suspend', 'user.unsuspend']);
    expect(JSON.stringify(await h.t.db.select().from(adminActions))).not.toContain('약관 위반');
  });

  it('두 번 눌러도 바뀐 때만 기록한다', async () => {
    const id = await person();
    await post(`/admin/users/${id}/unsuspend`);
    expect(await actions(id)).toEqual([]);
    for (let i = 0; i < 2; i += 1) await post(`/admin/users/${id}/suspend`, { reason: '도배' });
    for (let i = 0; i < 2; i += 1) await post(`/admin/users/${id}/unsuspend`);
    expect(await actions(id)).toEqual(['user.suspend', 'user.unsuspend']);
  });

  it('관리자 자신과 다른 관리자는 정지할 수 없다', async () => {
    const other = await person({ name: '다른 관리자' });
    admins.add(other);
    for (const id of [adminId, other, other.toUpperCase()]) {
      expect((await get(`/admin/users/${id}`)).body).not.toContain('/suspend');
      expect((await post(`/admin/users/${id}/suspend`, { reason: '까닭' })).statusCode).toBe(403);
    }
    expect((await h.t.db.select({ at: users.suspendedAt }).from(users).where(eq(users.id, other)))[0]).toEqual({ at: null });
    expect(await actions(other)).toEqual([]);
    admins.delete(other);
  });
});
