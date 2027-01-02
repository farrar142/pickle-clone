// 관리자 화면의 승인 칸과 번호 차단 칸(명세 24): 가입 대기, 후기, 파트너 업체, 번호 차단.
import { spawn } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { and, eq, isNotNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { adminActions, partnerApplications, reviewSubmissions, signupWaitlist, usageTickets, users } from '@pickle/db';
import { checkRealPhone, sealVerifiedNumber, submitReview, type SmsSender } from '@pickle/events';
import { loadPhoneSettings, REVIEW_TICKETS } from '@pickle/protocol';
import { newAdminSession } from '../src/admin/session.js';
import { loadConfig } from '../src/config.js';
import { admitWaitlist } from '../src/waitlist.js';
import { bearer, createHarness, newSession, TEST_ENV, type Harness } from './helpers.js';

const config = loadConfig({ ...TEST_ENV, SMS_PROVIDER: 'stub' });
const HASH_KEY = 'test-hash-key';
const admins = new Set<string>();

/** 받은 문자. `hold` 를 걸면 풀 때까지 첫 통이 끝나지 않는다. */
const texts: string[] = [];
const dead = new Set<string>();
let hold: Promise<void> | null = null;
let sending: () => void = () => {};
const smsSender: SmsSender = {
  send: async (to) => {
    texts.push(to);
    sending();
    await hold;
    return dead.has(to) ? { ok: false, error: 'invalid_number' } : { ok: true, id: 'test' };
  },
};

let h: Harness;
let off: Harness;

beforeAll(async () => {
  h = await createHarness({ admins, sms: config.sms }, { smsSender });
  off = await createHarness({ admins, sms: null });
  for (const app of [h, off]) {
    const [user] = await app.t.db.insert(users).values({ onboardingStep: 'done', name: '운영자' }).returning({ id: users.id });
    admins.add(user!.id);
  }
});
afterAll(async () => {
  await h.close();
  await off.close();
});
beforeEach(() => {
  process.env.PHONE_NUMBER_HASH_KEY = HASH_KEY;
});
afterEach(async () => {
  delete process.env.PHONE_NUMBER_HASH_KEY;
  delete process.env.USAGE_DAILY_UNITS;
  texts.length = 0;
  dead.clear();
  hold = null;
  sending = () => {};
  vi.restoreAllMocks();
  for (const app of [h, off]) {
    await app.t.db.delete(signupWaitlist);
    await app.t.db.delete(reviewSubmissions);
    await app.t.db.delete(partnerApplications);
  }
});

/** 시험 DB 마다 그 안에 만든 관리자로 들어간다. */
async function cookieOf(app: Harness): Promise<{ id: string; cookie: string }> {
  const id = [...admins][app === h ? 0 : 1]!;
  const token = await newAdminSession(app.t.db, { now: () => app.clock.now } as never, id);
  return { id, cookie: `__Host-pickle_admin=${token}` };
}
const get = async (url: string, app = h) => app.app.inject({ method: 'GET', url, headers: { cookie: (await cookieOf(app)).cookie } });
const post = async (url: string, form: Record<string, string> = {}, app = h) =>
  app.app.inject({
    method: 'POST',
    url,
    headers: { cookie: (await cookieOf(app)).cookie, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams(form).toString(),
  });

/** POST 뒤 다음 화면이 읽어 주는 말. */
async function told(res: Awaited<ReturnType<typeof post>>): Promise<string> {
  expect(res.statusCode).toBe(303);
  const cookie = [res.headers['set-cookie'] ?? []].flat().map((c) => c.split(';')[0]).join('; ');
  const page = await h.app.inject({ method: 'GET', url: res.headers.location as string, headers: { cookie: `${(await cookieOf(h)).cookie}; ${cookie}` } });
  return /role="status"[^>]*>([^<]*)</.exec(page.body)?.[1] ?? '';
}
const badge = (body: string): number => Number(/href="\/admin\/approvals"[^>]*>승인(?: <span class="n">(\d+)<)?/.exec(body)![1] ?? 0);

const mobile = () => `010${randomInt(10_000_000, 99_999_999)}`;
async function waiting(o: { at?: string; failedAt?: string; app?: Harness } = {}): Promise<string> {
  const app = o.app ?? h;
  const number = mobile();
  const numberHash = randomBytes(32).toString('hex');
  await app.t.db.insert(signupWaitlist).values({
    numberHash,
    record: sealVerifiedNumber({ secret: app.config.phonebookKey!, userId: numberHash, number }),
    locale: 'ko',
    createdAt: new Date(o.at ?? '2026-12-20T00:00:00Z'),
    failedAt: o.failedAt ? new Date(o.failedAt) : null,
  });
  return number;
}
const admit = (count: number) => admitWaitlist({ db: h.t.db, send: smsSender, secret: h.config.phonebookKey!, publicBaseUrl: 'https://pickle.test', count, now: new Date(h.clock.now) });

describe('가입 대기', () => {
  it('수와 첫 신청일이 보이고, 명령과 같은 순서로 보내 보낸 수와 못 보낸 수를 말한다', async () => {
    const failedBefore = await waiting({ at: '2026-12-01T00:00:00Z', failedAt: '2026-12-02T00:00:00Z' });
    const late = await waiting({ at: '2026-12-19T00:00:00Z' });
    const early = await waiting({ at: '2026-12-10T00:00:00Z' });
    dead.add(late);
    const before = await get('/admin/approvals');
    expect(before.body).toContain('가입 대기 <span class="s">3명</span>');
    expect(before.body).toContain('첫 신청 12월 1일');
    expect(badge(before.body)).toBe(3);

    expect(await told(await post('/admin/approvals/waitlist', { count: '2' }))).toBe('1명에게 보냈어요 · 보내지 못한 사람 1명');
    expect(texts).toEqual([early, late]);
    texts.length = 0;
    // 전에 보내지 못한 사람은 맨 뒤이고, 둘 사이는 먼저 못 보낸 쪽이 앞이다.
    dead.clear();
    expect(await told(await post('/admin/approvals/waitlist', { count: '100' }))).toBe('2명에게 보냈어요 · 보내지 못한 사람 0명');
    expect(texts).toEqual([failedBefore, late]);
    expect(badge((await get('/admin/approvals')).body)).toBe(0);
  });

  it('1부터 100까지가 아니면 보내지 않고 그 칸에 말한다', async () => {
    await waiting();
    for (const count of ['0', '101', '', '1.5', '-1']) {
      const res = await post('/admin/approvals/waitlist', { count });
      expect([res.statusCode, res.body.includes('id="admit-error">인원은 1부터 100까지')]).toEqual([400, true]);
    }
    expect(texts).toEqual([]);
  });

  it('문자를 켜지 않은 서버는 단추가 없고 요청도 되지 않으며 세지 않는다', async () => {
    await waiting({ app: off });
    const page = await get('/admin/approvals', off);
    expect(page.body).toContain('문자 발송이 꺼져 있어요');
    expect(page.body).not.toContain('action="/admin/approvals/waitlist');
    expect(badge(page.body)).toBe(0);
    expect((await post('/admin/approvals/waitlist', { count: '1' }, off)).statusCode).toBe(404);
    expect(texts).toEqual([]);
  });

  it('화면이 보내는 동안 명령과 다른 화면은 새로 시작하지 않고, 한 사람에게 한 번만 간다', async () => {
    const numbers = [await waiting(), await waiting({ at: '2026-12-21T00:00:00Z' })];
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    const started = new Promise<void>((r) => (sending = r));
    const first = post('/admin/approvals/waitlist', { count: '2' });
    await started;

    expect(await admit(2)).toBeNull();
    expect(await told(await post('/admin/approvals/waitlist', { count: '2' }))).toBe('보내는 중이에요');
    release();
    expect(await told(await first)).toBe('2명에게 보냈어요 · 보내지 못한 사람 0명');
    expect(texts).toEqual(numbers);
    expect(await admit(2)).toEqual({ sent: 0, failed: 0 });
  });

  it('보내던 프로세스가 죽으면 잠금이 풀린다', async () => {
    await waiting();
    // 명령처럼 따로 뜬 프로세스가 문자 업체의 답을 기다리는 채로 있다.
    const script = `
      import { createDb } from '@pickle/db';
      import { admitWaitlist } from './src/waitlist.ts';
      const { db } = createDb(process.env.HELD_DB_URL, { max: 1 });
      const send = { send: () => { process.stdout.write('sending'); return new Promise(() => {}); } };
      await admitWaitlist({ db, send, secret: process.env.HELD_SECRET, publicBaseUrl: 'https://pickle.test', count: 1, now: new Date() });
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, HELD_DB_URL: h.t.url, HELD_SECRET: h.config.phonebookKey! },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const exited = once(child, 'exit');
    onTestFinished(() => void child.kill('SIGKILL'));
    await once(child.stdout, 'data');
    expect(await told(await post('/admin/approvals/waitlist', { count: '1' }))).toBe('보내는 중이에요');
    expect(texts).toEqual([]);

    child.kill('SIGKILL');
    await exited;
    // DB 가 끊긴 것을 알고 잠금을 놓을 때까지 기다린다.
    const client = await h.t.pool.connect();
    await client.query("SELECT pg_advisory_lock(hashtext('pickle:waitlist'))");
    await client.query("SELECT pg_advisory_unlock(hashtext('pickle:waitlist'))");
    client.release();
    expect(await told(await post('/admin/approvals/waitlist', { count: '1' }))).toBe('1명에게 보냈어요 · 보내지 못한 사람 0명');
    expect(texts).toHaveLength(1);
  });
});

async function reviewer(name: string, url: string): Promise<{ userId: string; id: string }> {
  const [user] = await h.t.db.insert(users).values({ onboardingStep: 'done', name }).returning({ id: users.id });
  expect(await submitReview(h.t.db, user!.id, url)).toBe(true);
  const [row] = await h.t.db.select({ id: reviewSubmissions.id }).from(reviewSubmissions).where(eq(reviewSubmissions.userId, user!.id));
  return { userId: user!.id, id: row!.id };
}
const reviewTickets = async (userId: string) => (await h.t.db.select().from(usageTickets).where(and(eq(usageTickets.userId, userId), eq(usageTickets.reason, 'review')))).length;

describe('후기', () => {
  it('하나씩 승인·거절하고, 두 번 눌러도 티켓은 한 번만 준다', async () => {
    const yes = await reviewer('<script>후기', 'https://blog.example.com/review');
    const no = await reviewer('거절할 사람', 'javascript:alert(1)');
    const page = await get('/admin/approvals');
    expect(page.body).toContain('후기 링크 <span class="s">2건</span>');
    expect(page.body).toContain('<a class="s one" href="https://blog.example.com/review" target="_blank" rel="noopener noreferrer">');
    expect(page.body).toContain('<div class="s one">javascript:alert(1)</div>');
    expect(page.body).not.toContain('<script>');
    expect(page.headers['referrer-policy']).toBe('same-origin');
    expect(badge(page.body)).toBe(2);

    const url = `/admin/approvals/reviews/${yes.id}`;
    expect(await told(await post(url, { decision: 'approve' }))).toBe('승인하고 티켓을 줬어요');
    expect(await told(await post(url, { decision: 'approve' }))).toBe('이미 결정한 후기예요');
    expect(await reviewTickets(yes.userId)).toBe(REVIEW_TICKETS);
    expect(await told(await post(`/admin/approvals/reviews/${no.id}`, { decision: 'reject' }))).toBe('거절했어요');
    expect(await reviewTickets(no.userId)).toBe(0);
    const after = await get('/admin/approvals');
    expect(after.body).toContain('후기 링크 <span class="s">0건</span>');
    expect(badge(after.body)).toBe(0);
  });

  it('50개씩 보이고 더 보기로 잇는다', async () => {
    const made = await h.t.db.insert(users).values(Array.from({ length: 51 }, (_, i) => ({ name: `후기 ${i}`, onboardingStep: 'done' }))).returning({ id: users.id });
    await h.t.db.insert(reviewSubmissions).values(made.map((u, i) => ({ userId: u.id, url: `https://blog.example.com/${i}` })));
    const shown = (body: string) => body.match(/href="https:\/\/blog\.example\.com/g)!.length;
    const first = await get('/admin/approvals');
    expect(shown(first.body)).toBe(50);
    expect(first.body).toContain('href="/admin/approvals?reviews=100#more-reviews"');
    const all = await get('/admin/approvals?reviews=100');
    expect(shown(all.body)).toBe(51);
    expect(all.body).toContain('id="more-reviews"');
    expect(all.body).toContain('?reviews=100"><button');
  });

  it('사용량 한도를 끈 서버는 보이지 않고 요청도 되지 않는다', async () => {
    const one = await reviewer('한도 끔', 'https://blog.example.com/off');
    process.env.USAGE_DAILY_UNITS = '0';
    const page = await get('/admin/approvals');
    expect(page.body).not.toContain('후기 링크');
    expect(badge(page.body)).toBe(0);
    expect((await post(`/admin/approvals/reviews/${one.id}`, { decision: 'approve' })).statusCode).toBe(404);
    expect(await reviewTickets(one.userId)).toBe(0);
  });
});

const application = { name: '<script>꽃집', kind: 'gift', method: 'browser', url: 'https://shop.example.com', description: '<b>꽃</b> 주문', contact: '담당자' };

describe('파트너 업체', () => {
  it('신청 화면으로 들어온 것을 승인하면 앱의 목록에 오르고, 내리면 빠진다', async () => {
    const listed = async () => {
      const me = await newSession(h);
      return (await h.app.inject({ method: 'GET', url: '/v1/partners', headers: bearer(me) })).json().partners.map((p: { name: string }) => p.name) as string[];
    };
    const applied = await h.app.inject({ method: 'POST', url: '/partners/apply', remoteAddress: `10.${[...randomBytes(3)].join('.')}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(application).toString() });
    expect(applied.statusCode).toBe(200);

    const page = await get('/admin/approvals');
    for (const shown of ['&#60;script&#62;꽃집', '<span class="chip">선물</span>', '&#60;b&#62;꽃&#60;/b&#62; 주문', '브라우저 · https://shop.example.com', '연락처 담당자']) expect(page.body).toContain(shown);
    expect(page.body).not.toContain('<script>');
    expect(badge(page.body)).toBe(1);
    expect(await listed()).not.toContain(application.name);

    const [row] = await h.t.db.select({ id: partnerApplications.id }).from(partnerApplications);
    const url = `/admin/approvals/partners/${row!.id}`;
    expect(await told(await post(url, { decision: 'approve' }))).toBe('승인했어요');
    // 다른 관리자가 옛 화면에서 누른 거절은 덮어쓰지 않는다.
    expect(await told(await post(url, { decision: 'reject' }))).toBe('다른 관리자가 이미 결정했어요');
    expect(await listed()).toContain(application.name);
    const approved = await get('/admin/approvals');
    expect(approved.body).toContain('승인한 업체 <span class="s">1건</span>');
    expect(badge(approved.body)).toBe(0);
    expect((await h.t.db.select({ by: partnerApplications.decidedBy }).from(partnerApplications))[0]!.by).toBe((await cookieOf(h)).id);

    expect(await told(await post(url, { decision: 'remove' }))).toBe('목록에서 내렸어요');
    expect(await listed()).not.toContain(application.name);
    expect(await told(await post(url, { decision: 'remove' }))).toBe('다른 관리자가 이미 결정했어요');
  });

  it('거절한 것은 승인으로 덮어쓰지 않고, 모르는 요청은 받지 않는다', async () => {
    const [row] = await h.t.db.insert(partnerApplications).values({ ...application, method: 'browser' }).returning({ id: partnerApplications.id });
    const url = `/admin/approvals/partners/${row!.id}`;
    expect(await told(await post(url, { decision: 'reject' }))).toBe('거절했어요');
    expect(await told(await post(url, { decision: 'approve' }))).toBe('다른 관리자가 이미 결정했어요');
    expect((await post(url, {})).statusCode).toBe(400);
    expect((await post('/admin/approvals/partners/1', { decision: 'approve' })).statusCode).toBe(400);
    expect(await h.t.db.select().from(partnerApplications).where(and(eq(partnerApplications.status, 'rejected'), isNotNull(partnerApplications.decidedAt)))).toHaveLength(1);
  });
});

describe('번호 차단', () => {
  const number = '0223456789';
  const actions = async () => h.t.db.select({ action: adminActions.action, target: adminActions.target }).from(adminActions);
  const call = async () => {
    const [user] = await h.t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id });
    const settings = loadPhoneSettings({}, false);
    return checkRealPhone(
      h.t.db,
      { userId: user!.id, number, source: 'web', now: new Date('2026-12-21T03:00:00Z'), terms: {}, existing: null },
      { sip: { number: '07000000000', numberHashKey: HASH_KEY }, plan: settings.phonePlan },
    );
  };

  it('차단하면 전화가 걸리지 않고 풀면 걸린다. 번호는 어디에도 남지 않는다', async () => {
    const printed: string[] = [];
    for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args) => void printed.push(args.map(String).join(' ')));
    await h.t.db.delete(adminActions);
    const typed = '02-2345-6789';

    const blocked = await post('/admin/phone/block', { number: typed });
    expect(blocked.headers.location).toBe('/admin/phone');
    expect(await told(blocked)).toBe('차단했어요');
    // 두 번 눌러도 기록은 하나다.
    await post('/admin/phone/block', { number: typed });
    expect(await call()).toMatchObject({ ok: false, reason: 'opted_out' });
    expect(await told(await post('/admin/phone/unblock', { number }))).toBe('풀었어요');
    expect(await call()).toMatchObject({ ok: true });
    expect(await told(await post('/admin/phone/unblock', { number }))).toBe('차단 목록에 없어요');

    expect(await actions()).toEqual([
      { action: 'phone.block', target: null },
      { action: 'phone.unblock', target: null },
    ]);
    expect(printed.join('\n')).not.toMatch(/2345.?6789/);
    expect((await get('/admin/phone')).body).not.toMatch(/2345.?6789/);
  });

  it('잘못된 번호는 그 자리에 말하고 아무것도 남기지 않는다', async () => {
    await h.t.db.delete(adminActions);
    for (const path of ['block', 'unblock']) {
      const res = await post(`/admin/phone/${path}`, { number: '번호 아님' });
      expect([res.statusCode, res.body.includes('id="number-error">전화번호를 확인해 주세요')]).toEqual([400, true]);
    }
    expect(await actions()).toEqual([]);
  });

  it('키가 없는 서버는 꺼져 있고 요청도 되지 않는다', async () => {
    delete process.env.PHONE_NUMBER_HASH_KEY;
    await h.t.db.delete(adminActions);
    const page = await get('/admin/phone');
    expect(page.body).toContain('번호 차단이 꺼져 있어요');
    expect(page.body).not.toContain('<input');
    for (const path of ['block', 'unblock']) expect((await post(`/admin/phone/${path}`, { number })).statusCode).toBe(404);
    expect(await actions()).toEqual([]);
  });

  it('다른 사이트에서 온 요청은 막는다', async () => {
    const { cookie } = await cookieOf(h);
    const res = await h.app.inject({ method: 'POST', url: '/admin/phone/block', headers: { cookie, 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded' }, payload: `number=${number}` });
    expect(res.statusCode).toBe(403);
  });
});
