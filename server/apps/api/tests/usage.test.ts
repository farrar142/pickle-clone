// 사용량 `GET /v1/usage`(명세 21 §3).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { invites, messages, phoneCalls, pickles, usageTickets, users } from '@pickle/db';
import { StubTicketStore, ticketStoreFromEnv, type AppTicketStore } from '@pickle/core/purchase/ticketStore.js';
import { changeAutonomyTx, chargeUsage, decideReview, ensureUsage, pendingReviews, phoneLimitReached } from '@pickle/events';
import { CALL_LIMITS, loadUsageSettings } from '@pickle/protocol';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

describe('사용량 API', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it('로그인한 사람의 남은 비율과 소진을 준다', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/v1/usage' })).statusCode).toBe(401);
    const s = await newSession(h);
    const userId = (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
    const read = async () => (await h.app.inject({ method: 'GET', url: '/v1/usage', headers: bearer(s) })).json();
    expect(await read()).toEqual({ enabled: true, percent: 0, resetAt: expect.any(String), exhausted: false, tickets: 0, auto: false, friends: 0, halfTickets: 0 });

    await chargeUsage(h.t.db, h.redis, userId, loadUsageSettings(process.env).dailyUnits * 2, new Date(h.clock.now));
    expect(await read()).toMatchObject({ percent: 100, exhausted: true, resetAt: expect.any(String) });
  });

  it('같은 키로 다시 센 사용량은 한 번만 더한다', async () => {
    const s = await newSession(h);
    const charge = () => chargeUsage(h.t.db, h.redis, s.user.id, loadUsageSettings(process.env).dailyUnits / 4, new Date(h.clock.now), loadUsageSettings(process.env), 'call:a:1');
    await charge();
    await charge();
    expect((await h.app.inject({ method: 'GET', url: '/v1/usage', headers: bearer(s) })).json()).toMatchObject({ percent: 25 });
  });

  let ip = 0;
  /** 온보딩 마지막 단계의 사람. */
  async function person() {
    const session = await newSession(h);
    const id = session.user.id;
    await h.t.db.update(users).set({ name: '가나', onboardingStep: 'autonomy' }).where(eq(users.id, id));
    await h.t.db.insert(pickles).values({ userId: id, name: '가나의 피클' });
    const address = `10.1.0.${++ip}`;
    const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(session), remoteAddress: address, ...(payload ? { payload } : {}) });
    const usage = async () => (await call('GET', '/v1/usage')).json();
    const spend = (units = 1000) => chargeUsage(h.t.db, h.redis, id, units, new Date(h.clock.now));
    const use = async (key: string) => (await call('POST', '/v1/usage/tickets/use', { key })).json();
    const onboard = () => h.t.db.transaction((tx) => changeAutonomyTx(tx, id, 'ask_always'));
    const told = async () => (await h.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, id), eq(messages.role, 'pickle')))).map((m) => (m.body as { text?: string }).text);
    return { id, call, usage, spend, use, onboard, told };
  }

  it('온보딩을 마치면 1장을 한 번 받고, 두 기기에서 함께 눌러도 한 장만 쓴다', async () => {
    const a = await person();
    await a.onboard();
    await a.onboard();
    expect((await a.usage()).tickets).toBe(1);
    await h.t.db.insert(usageTickets).values({ userId: a.id, reason: 'friends', seq: 0 });
    expect(await a.use('first')).toMatchObject({ result: 'unused', tickets: 2 });

    await a.spend(loadUsageSettings(process.env).dailyUnits);
    const [one, two] = await Promise.all([a.use('phone'), a.use('tablet')]);
    expect([one.result, two.result].sort()).toEqual(['unused', 'used']);
    expect(await a.usage()).toMatchObject({ percent: 0, exhausted: false, tickets: 1 });
    expect(await a.told()).toEqual(['티켓 1장을 사용했어요']);

    // 같은 요청을 다시 보내면 더 쓰지 않는다.
    await a.spend();
    const key = one.result === 'used' ? 'phone' : 'tablet';
    expect(await a.use(key)).toMatchObject({ result: 'used', tickets: 1 });

    // 2장을 보고 누른 늦은 기기는 다른 기기가 이미 쓴 뒤라 더 쓰지 않는다.
    expect((await a.call('POST', '/v1/usage/tickets/use', { key: 'late', have: 2 })).json()).toMatchObject({ result: 'used', tickets: 1 });
  });

  it('사용량이 0 이어도 오늘 전화 통수가 있으면 쓰고, 그 뒤의 전화부터 다시 센다', async () => {
    const a = await person();
    await a.onboard();
    const calledAt = new Date(h.clock.now - 60_000);
    await h.t.db.insert(phoneCalls).values(Array.from({ length: CALL_LIMITS.phonePerDay }, () => ({ userId: a.id, label: '치과', purpose: '확인', practice: true, status: 'completed' as const, calledAt })));
    expect(await phoneLimitReached(h.t.db, a.id, new Date(h.clock.now))).toBe(true);
    expect((await a.use('calls')).result).toBe('used');
    expect(await phoneLimitReached(h.t.db, a.id, new Date(h.clock.now))).toBe(false);
  });

  it('전화 통수의 하루는 새벽 4시(Asia/Seoul)에 바뀐다', async () => {
    const a = await person();
    const dawn = new Date('2027-01-06T04:00:00+09:00');
    const before = new Date(dawn.getTime() - 60_000);
    await h.t.db.insert(phoneCalls).values(Array.from({ length: CALL_LIMITS.phonePerDay }, () => ({ userId: a.id, label: '치과', purpose: '확인', practice: true, status: 'completed' as const, calledAt: before })));
    expect(await phoneLimitReached(h.t.db, a.id, before)).toBe(true);
    expect(await phoneLimitReached(h.t.db, a.id, dawn)).toBe(false);
  });

  it('자동 사용은 켠 사람의 소진에만 한 장 쓰고 채팅에 알린다', async () => {
    const a = await person();
    await a.onboard();
    await h.t.db.insert(usageTickets).values({ userId: a.id, reason: 'friends', seq: 0 });
    await a.spend(loadUsageSettings(process.env).dailyUnits);
    const start = () => ensureUsage(h.t.db, h.redis, a.id, new Date(h.clock.now));
    expect(await start()).toBe(false);
    expect((await a.call('PUT', '/v1/usage/auto', { auto: true })).json()).toMatchObject({ auto: true, tickets: 2 });
    expect(await Promise.all([start(), start()])).toEqual([true, true]);
    expect(await a.usage()).toMatchObject({ tickets: 1, exhausted: false });
    expect(await start()).toBe(true);
    expect((await a.usage()).tickets).toBe(1);
    expect(await a.told()).toEqual(['티켓 1장을 자동으로 사용했어요']);
  });

  it('서로 추가한 친구가 3명이 되면 3장을 한 번 받는다', async () => {
    const [me, ...friends] = [await person(), await person(), await person(), await person()];
    const contactId = async (p: (typeof friends)[number]) => (await p.call('GET', '/v1/contact-id')).json().contactId as string;
    const mine = await contactId(me!);
    for (const [i, friend] of friends.entries()) {
      expect((await me!.usage()).friends).toBe(i);
      await me!.call('POST', '/v1/contacts', { contactId: await contactId(friend) });
      await friend.call('POST', '/v1/contacts', { contactId: mine });
    }
    expect(await me!.usage()).toMatchObject({ tickets: 3 });
    expect((await me!.usage()).friends).toBeUndefined();
    const rows = await h.t.db.select().from(usageTickets).where(inArray(usageTickets.userId, friends.map((f) => f.id)));
    expect(rows).toEqual([]);
  });

  /** 환경값을 잠깐 바꾼다. */
  async function withEnv(env: Record<string, string>, run: () => Promise<void>) {
    Object.assign(process.env, env);
    try {
      await run();
    } finally {
      for (const key of Object.keys(env)) delete process.env[key];
    }
  }

  it('초대 링크로 온 사람이 가입을 마치면 초대한 사람과 함께 한 장씩 받는다', async () => {
    const [inviter, joined] = [await person(), await person()];
    await h.t.db.insert(invites).values({ codeHash: `invite-${joined.id}`, inviterUserId: inviter.id, usedBy: joined.id, usedAt: new Date(h.clock.now) });
    await joined.onboard();
    await joined.onboard();
    expect((await joined.usage()).tickets).toBe(2);
    expect((await inviter.usage()).tickets).toBe(1);
  });

  it('절반 티켓은 하루 양의 절반과 전화 통수의 절반을 되돌리고, 0 아래로 가지 않는다', async () => {
    const a = await person();
    const daily = loadUsageSettings(process.env).dailyUnits;
    await h.t.db.insert(usageTickets).values([0, 1].map((seq) => ({ userId: a.id, reason: 'purchase' as const, source: 'half', kind: 'half' as const, seq })));
    await h.t.db.insert(phoneCalls).values([3, 2, 1].map((ago) => ({ userId: a.id, label: '치과', purpose: '확인', practice: true, status: 'completed' as const, calledAt: new Date(h.clock.now - ago * 60_000) })));
    await a.spend(daily * 0.8);
    expect(await a.usage()).toMatchObject({ percent: 80, tickets: 0, halfTickets: 2 });
    const use = async (key: string) => (await a.call('POST', '/v1/usage/tickets/use', { key, kind: 'half' })).json();
    expect(await use('h1')).toMatchObject({ result: 'used', percent: 30, halfTickets: 1 });
    // 3통 가운데 2통을 되돌려 1통만 남는다.
    expect(await phoneLimitReached(h.t.db, a.id, new Date(h.clock.now))).toBe(false);
    expect(await use('h2')).toMatchObject({ result: 'used', percent: 0, halfTickets: 0 });
    expect(await a.told()).toEqual(['절반 티켓 1장을 사용했어요', '절반 티켓 1장을 사용했어요']);
  });

  it('자동 사용은 전체가 없으면 풀리는 경우에만 절반 티켓을 쓴다', async () => {
    const a = await person();
    const daily = loadUsageSettings(process.env).dailyUnits;
    await h.t.db.insert(usageTickets).values({ userId: a.id, reason: 'purchase', source: 'auto', kind: 'half' });
    await a.call('PUT', '/v1/usage/auto', { auto: true });
    await a.spend(daily * 1.6);
    const start = () => ensureUsage(h.t.db, h.redis, a.id, new Date(h.clock.now));
    expect(await start()).toBe(false);
    expect(await a.usage()).toMatchObject({ exhausted: true, halfTickets: 1 });

    const b = await person();
    await h.t.db.insert(usageTickets).values({ userId: b.id, reason: 'purchase', source: 'auto-b', kind: 'half' });
    await b.call('PUT', '/v1/usage/auto', { auto: true });
    await b.spend(daily * 1.2);
    // 시작하면 풀리므로 입력을 막지 않게 소진으로 답하지 않는다.
    expect(await b.usage()).toMatchObject({ percent: 100, exhausted: false, halfTickets: 1 });
    expect(await ensureUsage(h.t.db, h.redis, b.id, new Date(h.clock.now))).toBe(true);
    expect(await b.usage()).toMatchObject({ percent: 70, halfTickets: 0 });
  });

  it('주간 한도에 닿으면 다음 월요일 새벽 4시까지 소진이고 티켓으로 풀리지 않는다', async () => {
    const daily = loadUsageSettings(process.env).dailyUnits;
    await withEnv({ USAGE_WEEKLY_UNITS: String(daily / 2) }, async () => {
      const a = await person();
      await a.onboard();
      await a.spend(daily / 2);
      // 2026-12-21 은 월요일이다.
      const until = new Date('2026-12-28T04:00:00+09:00').toISOString();
      expect(await a.usage()).toMatchObject({ percent: 50, exhausted: true, period: 'week', resetAt: until });
      expect(await a.use('weekly')).toMatchObject({ result: 'unused', exhausted: true, tickets: 1 });
      // 일요일처럼 하루와 주가 같은 때에 풀려도 주간 한도다.
      const sunday = new Date('2026-12-27T12:00:00+09:00');
      await chargeUsage(h.t.db, h.redis, a.id, loadUsageSettings(process.env).dailyUnits, sunday);
      expect(await ensureUsage(h.t.db, h.redis, a.id, sunday)).toBe(false);
      await a.call('PUT', '/v1/usage/auto', { auto: true });
      expect(await ensureUsage(h.t.db, h.redis, a.id, new Date(h.clock.now))).toBe(false);
      const next = new Date(until);
      expect(await ensureUsage(h.t.db, h.redis, a.id, next)).toBe(true);
    });
  });

  it('후기 링크는 검토 중이 되고, 지급하면 1장을 받는다. 돌려보내면 다시 낼 수 있다', async () => {
    const a = await person();
    const submit = (url: string) => a.call('POST', '/v1/usage/reviews', { url });
    expect((await submit('javascript:alert(1)')).statusCode).toBe(400);
    expect((await submit('https://example.com/post/1')).json()).toMatchObject({ review: 'pending', tickets: 0 });
    expect((await submit('https://example.com/post/2')).statusCode).toBe(409);
    const mine = async () => (await pendingReviews(h.t.db)).find((r) => r.userId === a.id)!;
    expect(await decideReview(h.t.db, h.redis, (await mine()).id, false, new Date(h.clock.now))).toBe(true);
    expect(await a.usage()).toMatchObject({ review: 'rejected', tickets: 0 });
    h.clock.now += 1000;
    expect((await submit('https://example.com/post/3')).statusCode).toBe(200);
    const again = (await mine()).id;
    expect(await decideReview(h.t.db, h.redis, again, true, new Date(h.clock.now))).toBe(true);
    expect(await decideReview(h.t.db, h.redis, again, true, new Date(h.clock.now))).toBe(false);
    expect(await a.usage()).toMatchObject({ tickets: 1 });
  });

  it('기간 행사 중에 사용량을 읽으면 한 번 받는다', async () => {
    const a = await person();
    const day = 24 * 60 * 60_000;
    await withEnv({ USAGE_EVENT_ID: 'winter', USAGE_EVENT_FROM: new Date(h.clock.now - day).toISOString(), USAGE_EVENT_UNTIL: new Date(h.clock.now + day).toISOString(), USAGE_EVENT_TICKETS: '2' }, async () => {
      expect((await a.usage()).tickets).toBe(2);
      expect((await a.usage()).tickets).toBe(2);
    });
  });

  it('스토어가 없는 서버에는 구매가 없다', async () => {
    const a = await person();
    expect((await a.call('GET', '/v1/usage/shop')).statusCode).toBe(404);
    expect((await a.call('POST', '/v1/usage/purchases', { kind: 'full' })).statusCode).toBe(404);
  });
});

describe('티켓 구매(스텁 스토어)', () => {
  let h: Harness;
  const store = new StubTicketStore();
  beforeAll(async () => {
    h = await createHarness({}, { ticketStore: store });
  });
  afterAll(async () => {
    await h.close();
  });

  it('같은 키의 구매 요청은 다시 보내도 한 번만 산다', async () => {
    const s = await newSession(h);
    const call = (method: 'GET' | 'POST', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
    const buy = async () => (await call('POST', '/v1/usage/purchases', { kind: 'full', key: 'again' })).json();
    const first = await buy();
    expect(await buy()).toMatchObject({ id: first.id, status: 'paid' });
    expect((await call('GET', '/v1/usage')).json()).toMatchObject({ tickets: 1 });
  });

  it('값을 보이고, 결제가 확인되면 한 장을 주고, 환불하면 안 쓴 티켓을 지운다', async () => {
    const s = await newSession(h);
    const call = (method: 'GET' | 'POST', url: string, payload?: object, headers = {}) => h.app.inject({ method, url, headers: { ...bearer(s), ...headers }, ...(payload ? { payload } : {}) });
    const usage = async () => (await call('GET', '/v1/usage')).json();
    expect((await call('GET', '/v1/usage/shop')).json()).toEqual({ currency: 'KRW', items: [{ kind: 'half', price: 2300 }, { kind: 'full', price: 4600 }] });

    const full = (await call('POST', '/v1/usage/purchases', { kind: 'full' })).json();
    expect(full).toMatchObject({ status: 'paid', url: null });
    expect(await usage()).toMatchObject({ tickets: 1, halfTickets: 0 });

    store.instant = false;
    const half = (await call('POST', '/v1/usage/purchases', { kind: 'half' })).json();
    expect(half).toMatchObject({ status: 'pending', url: expect.stringContaining(half.id) });
    expect((await usage()).halfTickets).toBe(0);
    const notify = (orderId: string, type: string, secret = store.secret) => call('POST', '/v1/usage/purchases/notify', { orderId, type }, { 'x-store-secret': secret });
    expect((await notify(half.id, 'paid', 'wrong')).statusCode).toBe(404);
    await notify(half.id, 'paid');
    await notify(half.id, 'paid');
    expect(await usage()).toMatchObject({ tickets: 1, halfTickets: 1 });

    await notify(half.id, 'refunded');
    await notify(half.id, 'paid');
    expect(await usage()).toMatchObject({ tickets: 1, halfTickets: 0 });
    expect((await notify('00000000-0000-0000-0000-000000000000', 'paid')).statusCode).toBe(404);
  });
});

describe('앱 스토어 구매 확인', () => {
  let h: Harness;
  // 영수증이 곧 주문 id 인 가짜 스토어.
  // 환불 목록. 환불돼도 결제 조회는 계속 paid 로 답한다.
  const voids = new Set<string>();
  const play: AppTicketStore = {
    platform: 'android',
    productOf: (kind) => `ticket_${kind}`,
    check: async ({ receipt, voided }) => {
      if (voided) return voids.has(receipt) ? { store: 'play', ref: receipt, orderId: null, kind: null, state: 'refunded' } : null;
      return { store: 'play', ref: `ref-${receipt}`, orderId: receipt, kind: null, state: 'paid' };
    },
    notified: (body) => (body as { voided?: string }).voided ? [{ receipt: (body as { voided: string }).voided, voided: true }] : null,
  };
  beforeAll(async () => {
    h = await createHarness({}, { appStores: [play] });
  });
  afterAll(async () => {
    await h.close();
  });

  it('다른 계정의 구매는 주문한 계정에 주고, 확인한 앱에는 그렇게 답한다', async () => {
    const [a, b] = [await newSession(h), await newSession(h)];
    const call = (s: typeof a, method: 'GET' | 'POST', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
    const order = (await call(a, 'POST', '/v1/usage/purchases', { kind: 'full', platform: 'android' })).json();
    const confirm = async (s: typeof a) => (await call(s, 'POST', '/v1/usage/purchases/receipt', { platform: 'android', receipt: order.id, productId: 'ticket_full' })).json();
    expect(await confirm(b)).toEqual({ status: 'paid', mine: false });
    expect(await confirm(a)).toEqual({ status: 'paid' });
    expect((await call(a, 'GET', '/v1/usage')).json()).toMatchObject({ tickets: 1 });
    expect((await call(b, 'GET', '/v1/usage')).json()).toMatchObject({ tickets: 0 });
  });

  it('환불 알림이 영수증보다 먼저 와도 티켓을 주지 않는다', async () => {
    const s = await newSession(h);
    const call = (method: 'GET' | 'POST', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
    const order = (await call('POST', '/v1/usage/purchases', { kind: 'full', platform: 'android' })).json();
    expect((await h.app.inject({ method: 'POST', url: '/v1/usage/purchases/notify', payload: { voided: `ref-${order.id}` } })).statusCode).toBe(200);
    const confirm = () => call('POST', '/v1/usage/purchases/receipt', { platform: 'android', receipt: order.id, productId: 'ticket_full' });
    // 환불 목록에 아직 없으면 다시 확인하게 둔다.
    expect((await confirm()).statusCode).toBe(503);
    voids.add(`ref-${order.id}`);
    expect((await confirm()).json()).toEqual({ status: 'refunded' });
    expect((await call('GET', '/v1/usage')).json()).toMatchObject({ tickets: 0 });
  });
});

describe('값 없이 처음 띄운 서버의 구매', () => {
  let h: Harness;
  beforeAll(async () => {
    // start.sh 가 빈 설정에 채우는 값.
    const ticketStore = ticketStoreFromEnv({ TICKET_STORE_PROVIDER: 'stub', STUB_ALLOW: '1' });
    h = await createHarness({}, ticketStore ? { ticketStore } : {});
  });
  afterAll(async () => {
    await h.close();
  });

  it('가게 목록을 보고 사면 티켓이 는다', async () => {
    const s = await newSession(h);
    const call = (method: 'GET' | 'POST', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
    expect((await call('GET', '/v1/usage/shop?platform=android')).json().items).toHaveLength(2);
    expect((await call('POST', '/v1/usage/purchases', { kind: 'full', platform: 'android' })).json()).toMatchObject({ status: 'paid', url: null });
    expect((await call('GET', '/v1/usage')).json()).toMatchObject({ tickets: 1 });
  });

  it('STUB_ALLOW 가 없으면 스텁 스토어가 없다', () => {
    expect(ticketStoreFromEnv({ TICKET_STORE_PROVIDER: 'stub' })).toBeUndefined();
    expect(ticketStoreFromEnv({ STUB_ALLOW: '1' })).toBeUndefined();
  });
});
