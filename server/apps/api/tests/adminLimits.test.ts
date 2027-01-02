// 관리자 화면의 한도 칸(명세 24): 보이는 값, 고친 칸만 저장, 틀린 값, 「환경값 사용」, 함께 고치기, 저장한 값이 바로 쓰이는지.
import { eq, ne, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminActions, calls, phoneCalls, serverLimits, users } from '@pickle/db';
import { chargeUsage, LIMIT_KEYS, limitStatus, type LimitKey } from '@pickle/events';
import { storeLimits } from '@pickle/events/testing';
import { loadCallSettings } from '@pickle/protocol';
import { LoopbackTransport, StubVoiceGateway } from '@pickle/voice/testing';
import { newAdminSession } from '../src/admin/session.js';
import { Browser } from './adminBrowser.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const settings = loadCallSettings({
  CALLS_ENABLED: '1',
  LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test',
  LIVEKIT_URL: 'ws://livekit:7880',
  LIVEKIT_API_KEY: 'key',
  LIVEKIT_API_SECRET: 'secret',
  VOICE_API_URL: 'http://voice.test',
  VOICE_API_TOKEN: 'token',
  PHONE_LINE: 'practice',
});
const admins = new Set<string>();
let h: Harness;
let adminId: string;
let browser: Browser;

beforeAll(async () => {
  h = await createHarness({ admins }, { calls: settings, rooms: new LoopbackTransport(), voiceGateway: new StubVoiceGateway(), voiceQueue: { add: async () => undefined as never }, phoneQueue: { add: async () => undefined as never } });
  const [user] = await h.t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id });
  adminId = user!.id;
  admins.add(adminId);
});
afterAll(async () => {
  await h.close();
});

let ahead = 0;
/** 읽어 둔 한도가 낡는 1분 뒤로 시계를 당긴다. */
function passMinute(): void {
  ahead += 61_000;
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ahead });
}

beforeEach(async () => {
  for (const name of ['USAGE_DAILY_UNITS', 'USAGE_WEEKLY_UNITS', 'USAGE_MONTHLY_UNITS', 'USAGE_YEARLY_UNITS', 'CALLS_MAX_MINUTES', 'CALLS_MAX_CONCURRENT', 'CALLS_STARTS_PER_MINUTE', 'DICTATION_MAX_SECONDS', 'INVITE_LINK_MAX', 'INVITE_LINK_TTL_DAYS', 'EXPLORE_REFRESHES_PER_DAY', 'TAKEOVER_HOLD_SECONDS', 'TAKEOVER_DRIVE_SECONDS', 'REPORTS_PER_DAY']) vi.stubEnv(name, '');
  await h.t.db.delete(serverLimits);
  await h.t.db.delete(adminActions);
  await h.t.db.update(calls).set({ status: 'ended' }).where(ne(calls.status, 'ended'));
  await h.t.db.delete(phoneCalls);
  passMinute();
  browser = await signedIn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function signedIn(): Promise<Browser> {
  const next = new Browser(() => h.app);
  next.jar.set('__Host-pickle_admin', await h.t.db.transaction((tx) => newAdminSession(tx, { now: () => h.clock.now } as never, adminId)));
  return next;
}

const text = (escaped: string) => escaped.replace(/&#(\d+);/g, (_, c: string) => String.fromCharCode(Number(c)));

/** 화면의 폼을 브라우저가 보내는 대로 읽는다(체크하지 않은 칸은 빠진다). */
function formOf(body: string): Record<string, string> {
  const sent: Record<string, string> = {};
  for (const [tag] of body.matchAll(/<input[^>]*>/g)) {
    const name = /\bname="([^"]*)"/.exec(tag)?.[1];
    if (!name || (tag.includes('type="checkbox"') && !/ checked\b/.test(tag))) continue;
    sent[name] = text(/\bvalue="([^"]*)"/.exec(tag)?.[1] ?? '');
  }
  return sent;
}

const open = async (who = browser) => {
  const res = await who.get('/admin/limits');
  expect(res.statusCode).toBe(200);
  return res.body;
};
/** 화면을 열어 `typed` 만 고쳐 저장을 누른다. */
const save = async (typed: Record<string, string>) => browser.post('/admin/limits', { ...formOf(await open()), ...typed });

const stored = async () => (await h.t.db.select().from(serverLimits))[0]?.saved ?? {};
const recorded = async () => (await h.t.db.select({ by: adminActions.adminId, action: adminActions.action, target: adminActions.target }).from(adminActions)).map((a) => (expect(a).toMatchObject({ by: adminId, target: null }), a.action));
const inputOf = (body: string, key: LimitKey) => new RegExp(`<input class="in" id="${key}"[^>]*>`).exec(body)![0];
const errorOf = (body: string, key: LimitKey) => new RegExp(`<p class="error" id="error-${key}">([^<]*)</p>`).exec(body)?.[1];

describe('보이는 값', () => {
  it('열넷이 이름과 함께 보이고, 저장한 적이 없으면 환경값(없으면 기본)이다', async () => {
    vi.stubEnv('USAGE_WEEKLY_UNITS', '70000000');
    vi.stubEnv('CALLS_MAX_MINUTES', '30');
    const body = await open();
    const labels = [...body.matchAll(/<label for="(\w+)">([^<]*)<\/label>/g)].map((m) => [m[1], m[2]]);
    expect(labels.map(([key]) => key)).toEqual([...LIMIT_KEYS]);
    expect(labels.map(([, label]) => label)).toEqual(['하루', '한 주', '한 달', '한 해', '통화 한 번', '동시 통화', '1분에 거는 통화', '받아쓰기 한 번', '초대 링크', '초대 링크 만료', '하루 제안 새로 고침', '화면 넘겨받고 기다리기', '화면 직접 조작', '하루 문제 신고']);
    expect(formOf(body)).toMatchObject({ revision: '0', usageDailyUnits: '10,000,000', usageWeeklyUnits: '70,000,000', usageMonthlyUnits: '', callMaxMinutes: '30', dictationMaxSeconds: '600', inviteLinkMax: '5' });
    expect(inputOf(body, 'usageMonthlyUnits')).toContain('placeholder="제한 없음"');
    for (const key of ['usageDailyUnits', 'dictationMaxSeconds', 'inviteLinkMax'] as const) expect(inputOf(body, key)).not.toContain('placeholder');
    expect(body).toContain('<div class="s" id="source-callMaxMinutes">환경값</div>');
    expect(body).toContain('<div class="s" id="source-usageDailyUnits">기본값</div>');
    expect(body).not.toContain('환경값 사용');
    expect(body).not.toContain('꺼짐');
    expect(body).toContain('<a class="b" href="/admin/limits">되돌리기</a>');
  });

  it('「제한 없음」으로 저장한 칸은 저장한 적 없는 빈 칸과 갈린다', async () => {
    await storeLimits(h.t.db, { callMaxConcurrent: null });
    const body = await open();
    expect(body).toContain('name="env-callMaxConcurrent"');
    expect(body).toContain('aria-label="통화·받아쓰기 동시 통화 환경값 사용"');
    expect(body).not.toContain('name="env-callMaxMinutes"');
    expect(body).not.toContain('id="source-callMaxConcurrent"');
    expect(formOf(body)).toMatchObject({ callMaxConcurrent: '', callMaxMinutes: '' });
  });

  it('하루를 0 으로 저장하면 주·월·년 자리에 꺼짐이 보인다', async () => {
    vi.stubEnv('USAGE_WEEKLY_UNITS', '100');
    expect((await save({ usageDailyUnits: '0' })).statusCode).toBe(303);
    const body = await open();
    for (const key of ['usageWeeklyUnits', 'usageMonthlyUnits', 'usageYearlyUnits']) expect(body).toContain(`id="off-${key}">하루 한도가 0 이라 꺼짐`);
    expect(body).not.toContain('id="off-usageDailyUnits"');
  });
});

describe('저장', () => {
  it('고친 칸만 저장해 기록하고, 손대지 않은 칸은 환경값을 계속 따른다', async () => {
    vi.stubEnv('CALLS_MAX_MINUTES', '30');
    const res = await save({ usageWeeklyUnits: ' 70,000,000 ', reportsPerDay: '3' });
    expect([res.statusCode, res.headers.location]).toEqual([303, '/admin/limits']);
    expect(await stored()).toEqual({ usageWeeklyUnits: 70_000_000, reportsPerDay: 3 });
    expect(await recorded()).toEqual(['limits.save']);
    expect((await browser.get('/admin/limits')).body).toContain('role="status" tabindex="-1" autofocus>저장했어요');

    vi.stubEnv('CALLS_MAX_MINUTES', '45');
    expect(formOf(await open()).callMaxMinutes).toBe('45');
  });

  it('비울 수 있는 칸을 비우면 「제한 없음」으로 저장한다', async () => {
    vi.stubEnv('CALLS_MAX_MINUTES', '30');
    expect((await save({ callMaxMinutes: '' })).statusCode).toBe(303);
    expect(await stored()).toEqual({ callMaxMinutes: null });
    expect((await limitStatus(h.t.db)).limits.callMaxMinutes).toEqual({ value: null, source: 'saved' });
  });

  it('고친 것이 없으면 저장도 기록도 하지 않는다', async () => {
    const res = await save({ usageDailyUnits: '10000000' });
    expect(res.statusCode).toBe(303);
    expect((await browser.get('/admin/limits')).body).toContain('바뀐 것이 없어요');
    expect(await h.t.db.select().from(serverLimits)).toEqual([]);
    expect(await recorded()).toEqual([]);
  });

  it('「환경값 사용」은 그 칸의 저장을 지우고, 적은 값보다 앞선다', async () => {
    vi.stubEnv('CALLS_MAX_MINUTES', '30');
    await storeLimits(h.t.db, { callMaxMinutes: 10, reportsPerDay: 3 });
    const res = await save({ 'env-callMaxMinutes': '1', callMaxMinutes: '글자' });
    expect(res.statusCode).toBe(303);
    expect(await stored()).toEqual({ reportsPerDay: 3 });
    expect(await recorded()).toEqual(['limits.save']);
    expect(formOf(await open()).callMaxMinutes).toBe('30');
  });

  it.each<[LimitKey, string, string]>([
    ['usageDailyUnits', '', '비울 수 없어요'],
    ['dictationMaxSeconds', '', '비울 수 없어요'],
    ['inviteLinkMax', '', '비울 수 없어요'],
    ['callMaxMinutes', '<b>', '정수로 적어 주세요'],
    ['callMaxMinutes', '1.5', '정수로 적어 주세요'],
    ['callMaxMinutes', '1,5', '정수로 적어 주세요'],
    ['callMaxMinutes', '0', '1 이상으로 적어 주세요'],
    ['usageWeeklyUnits', '0', '1 이상으로 적어 주세요'],
    ['usageDailyUnits', '-1', '0 이상으로 적어 주세요'],
    ['dictationMaxSeconds', '601', '600 이하로 적어 주세요'],
    ['inviteLinkTtlDays', '99999999999', '너무 큰 수예요'],
    ['usageDailyUnits', '9'.repeat(400), '너무 큰 수예요'],
  ])('%s 의 「%s」 는 그 칸에 까닭을 말하고 아무것도 저장하지 않는다', async (key, typed, reason) => {
    const res = await save({ [key]: typed, reportsPerDay: '7' });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.body, key)).toBe(reason);
    expect(res.body).toContain('<p class="error" id="unsaved">저장하지 않았어요</p>');
    expect(inputOf(res.body, key)).toContain('aria-invalid="true" autofocus');
    expect(inputOf(res.body, key)).toContain(`aria-describedby="unsaved error-${key}`);
    // 적던 값이 남는다.
    expect(formOf(res.body)).toMatchObject({ [key]: typed, reportsPerDay: '7', revision: '0' });
    expect(await h.t.db.select().from(serverLimits)).toEqual([]);
    expect(await recorded()).toEqual([]);
  });

  it('틀린 칸을 고쳐 다시 보내면 함께 적어 둔 칸까지 저장한다', async () => {
    const wrong = await save({ callMaxMinutes: 'x', reportsPerDay: '7' });
    const res = await browser.post('/admin/limits', { ...formOf(wrong.body), callMaxMinutes: '5' });
    expect(res.statusCode).toBe(303);
    expect(await stored()).toEqual({ callMaxMinutes: 5, reportsPerDay: 7 });
  });
});

describe('두 사람이 함께 고치기', () => {
  it('나중에 저장하는 쪽은 저장하지 않고 적던 값을 남기며, 보고 다시 저장하면 고친 칸만 덮는다', async () => {
    const other = await signedIn();
    const mine = formOf(await open());
    const theirs = formOf(await open(other));
    expect((await other.post('/admin/limits', { ...theirs, reportsPerDay: '9', callMaxMinutes: '20' })).statusCode).toBe(303);

    const late = await browser.post('/admin/limits', { ...mine, callMaxMinutes: '10', inviteLinkMax: '8' });
    expect(late.statusCode).toBe(409);
    expect(late.body).toContain('role="alert" tabindex="-1" autofocus>다른 곳에서 바뀌었어요');
    expect(await stored()).toEqual({ reportsPerDay: 9, callMaxMinutes: 20 });
    expect(await recorded()).toEqual(['limits.save']);
    expect(formOf(late.body)).toMatchObject({ revision: '1', callMaxMinutes: '10', inviteLinkMax: '8', reportsPerDay: '9' });
    expect(late.body).toContain('id="note-callMaxMinutes">지금 값: 20');
    expect(late.body).not.toContain('id="note-inviteLinkMax"');

    expect((await browser.post('/admin/limits', formOf(late.body))).statusCode).toBe(303);
    expect(await stored()).toEqual({ reportsPerDay: 9, callMaxMinutes: 10, inviteLinkMax: 8 });
  });

  it('두 요청이 같은 때에 와도 하나만 저장된다', async () => {
    await h.t.db.insert(serverLimits).values({ id: 1 });
    const other = await signedIn();
    const mine = formOf(await open());
    const theirs = formOf(await open(other));
    // 두 요청이 모두 쓰기 직전에 멈춘 뒤에 푼다.
    const { both } = await h.t.db.transaction(async (tx) => {
      await tx.select().from(serverLimits).where(eq(serverLimits.id, 1)).for('update');
      const both = Promise.all([browser.post('/admin/limits', { ...mine, reportsPerDay: '1' }), other.post('/admin/limits', { ...theirs, reportsPerDay: '2' })]);
      await vi.waitFor(async () => {
        const { rows } = await h.t.db.execute(sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        expect(rows[0]!.n).toBe(2);
      });
      return { both };
    });
    const results = (await both).map((r) => r.statusCode);
    expect([...results].sort()).toEqual([303, 409]);
    expect(await stored()).toEqual({ reportsPerDay: results[0] === 303 ? 1 : 2 });
    expect(await recorded()).toEqual(['limits.save']);
  });
});

describe('저장한 값은 다시 띄우지 않고 쓴다', () => {
  const user = async () => {
    const s = await newSession(h);
    const call = (method: 'GET' | 'POST', url: string) => h.app.inject({ method, url, headers: bearer(s) });
    return { id: s.user.id, call };
  };

  it('동시 통화 한도가 없던 서버에서 1 을 저장하면 1분 뒤 다른 사용자의 통화가 막힌다', async () => {
    const [a, b] = [await user(), await user()];
    expect((await a.call('POST', '/v1/calls')).statusCode).toBe(200);
    expect((await save({ callMaxConcurrent: '1' })).statusCode).toBe(303);
    passMinute();
    expect((await b.call('POST', '/v1/calls')).json().error.code).toBe('calls_busy');
  });

  it('동시 통화 1 로 띄운 서버에서 3 을 저장하면 1분 뒤 세 사람이 모두 연결된다', async () => {
    vi.stubEnv('CALLS_MAX_CONCURRENT', '1');
    settings.maxConcurrent = 1;
    try {
      const people = [await user(), await user(), await user()];
      expect((await people[0]!.call('POST', '/v1/calls')).statusCode).toBe(200);
      expect((await people[1]!.call('POST', '/v1/calls')).statusCode).toBe(409);
      expect(formOf(await open()).callMaxConcurrent).toBe('1');
      expect((await save({ callMaxConcurrent: '3' })).statusCode).toBe(303);
      passMinute();
      expect([(await people[1]!.call('POST', '/v1/calls')).statusCode, (await people[2]!.call('POST', '/v1/calls')).statusCode]).toEqual([200, 200]);
    } finally {
      settings.maxConcurrent = Infinity;
    }
  });

  it('바꾼 사용량 한도는 앱이 다시 읽을 때 따른다', async () => {
    await save({ usageDailyUnits: '1,000' });
    passMinute();
    const me = await user();
    await chargeUsage(h.t.db, h.redis, me.id, 500, new Date(h.clock.now));
    expect((await me.call('GET', '/v1/usage')).json().percent).toBe(50);
    await save({ usageDailyUnits: '2,000' });
    passMinute();
    expect((await me.call('GET', '/v1/usage')).json().percent).toBe(25);
  });
});
