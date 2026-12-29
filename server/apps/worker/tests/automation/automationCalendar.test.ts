// 일정으로 시작하는 자동화의 확인(명세 11 §8, #889). 캘린더는 가짜 구글, 시각은 시험의 시계.
import { createHash } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { automationEvents, automations, connectFlows, connections, messages, pendingActions, tasks, vaultKeys } from '@pickle/db';
import { updateAutomation } from '@pickle/events';
import { loadConnectSettings, type CalendarTrigger } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { alertAt, calendarWatcher } from '../../src/automation/calendar.js';
import type { AutomationRow, CheckResult } from '@pickle/core/base/automationContract.js';
import { commitCheck, runAutomationJob } from '@pickle/core/automation/engine.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let deps: FeatureDeps;
const scripted = scriptedRouter(() => textReply(''));
let clock = new Date(Date.now() - MINUTE);

beforeAll(async () => {
  e = await createEnv();
  google = await startDevGoogle({ host: '127.0.0.1', port: 0 });
  const connect = loadConnectSettings({
    PERSONAL_DATA_PROVIDERS: 'anthropic',
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_TOKEN_URL: `${google.url}/token`, GOOGLE_REVOKE_URL: `${google.url}/revoke`, GMAIL_API_URL: google.url, CALENDAR_API_URL: `${google.url}/calendar/v3`,
  });
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: scripted.router, connect, queues: e.queues, vault: new FakeSecretVault(), push: { sendNotice: async () => {} } as never };
});
afterAll(async () => {
  google.server.close();
  await e.close();
});

async function googleUser(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x', accessUntil: new Date(clock.getTime() + 30 * DAY) });
  const verifier = `verifier-${Math.random()}`;
  const url = new URL(`${google.url}/o/oauth2/approve`);
  url.search = new URLSearchParams([
    ['redirect_uri', deps.connect.google!.redirectUri], ['state', 's'], ['code_challenge', createHash('sha256').update(verifier).digest('base64url')],
    ['account', `${userId}@example.com`], ['decision', 'allow'], ['grant', 'mail'], ['grant', 'calendar'],
  ]).toString();
  const res = await fetch(url, { redirect: 'manual' });
  const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
  const state = `flow-${Math.random()}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), codeVerifier: verifier, appChallenge: 'a', code, expiresAt: new Date(Date.now() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  return userId;
}

async function automation(userId: string, trigger: Omit<CalendarTrigger, 'type'> & { minutes?: number }, more: Partial<typeof automations.$inferInsert> = {}): Promise<AutomationRow> {
  const [row] = await e.t.db
    .insert(automations)
    .values({ userId, title: '일정 알림', instruction: '일정 알려 줘', trigger: { type: 'calendar', ...trigger }, action: 'notify', options: {}, baselineAt: clock, ...more })
    .returning();
  return row!;
}

/** 확인 하나를 하고 엔진처럼 위치를 적는다. */
async function check(userId: string, list: AutomationRow[]): Promise<CheckResult> {
  const [connection] = await e.t.db.select().from(connections).where(eq(connections.userId, userId));
  const result = await calendarWatcher.check(deps, { connection: connection!, automations: list });
  await e.t.db.transaction(async (tx) => result.commit?.(tx));
  return result;
}
/** 확인하는 사이에 [meanwhile] 이 일어난 확인 하나를 엔진의 적기까지 돌린다. */
async function checkWhile(userId: string, list: AutomationRow[], meanwhile: () => Promise<unknown>): Promise<void> {
  const [connection] = await e.t.db.select().from(connections).where(eq(connections.userId, userId));
  const result = await calendarWatcher.check(deps, { connection: connection!, automations: list });
  await meanwhile();
  await commitCheck(deps, list, result);
}
const rowOf = async (a: AutomationRow) => (await e.t.db.select().from(automations).where(eq(automations.id, a.id)))[0]!;
const recorded = async (a: AutomationRow) => (await e.t.db.select().from(automationEvents).where(eq(automationEvents.automationId, a.id))).map((ev) => ev.summary);
const edit = (a: AutomationRow, patch: { instruction?: string; ringAtNight?: boolean }) => updateAutomation(e.t.db, e.redis, { ...patch, userId: a.userId, id: a.id }, clock);
const summaries = (r: CheckResult) => r.automations.flatMap((a) => a.signals.map((s) => s.summary));
const put = (userId: string, id: string, event: Record<string, unknown>) => fetch(`${google.url}/__dev/calendar`, { method: 'POST', body: JSON.stringify({ account: `${userId}@example.com`, id, ...event }) });
/** 지금에서 [ms] 뒤의 시각(분 단위). */
const later = (ms: number) => new Date(Math.floor((clock.getTime() + ms) / MINUTE) * MINUTE);
const at = (start: Date) => ({ start: { dateTime: start.toISOString() }, end: { dateTime: new Date(start.getTime() + HOUR).toISOString() } });
const advance = (ms: number) => (clock = new Date(clock.getTime() + ms));

beforeEach(() => void (clock = new Date(Date.now() - MINUTE)));

describe('알릴 때', () => {
  const day = new Date('2026-12-23T15:00:00Z'); // 서울의 12월 24일 0시
  it('시각이 있으면 그만큼 앞, 종일이면 그날 08:00 이고 날 단위면 N일 전 08:00', () => {
    expect(alertAt(new Date('2026-12-24T06:00:00Z'), false, 30, 'Asia/Seoul').toISOString()).toBe('2026-12-24T05:30:00.000Z');
    expect(alertAt(day, true, 30, 'Asia/Seoul').toISOString()).toBe('2026-12-23T23:00:00.000Z');
    expect(alertAt(day, true, 36 * 60, 'Asia/Seoul').toISOString()).toBe('2026-12-23T23:00:00.000Z');
    expect(alertAt(day, true, 2 * 24 * 60, 'Asia/Seoul').toISOString()).toBe('2026-12-21T23:00:00.000Z');
  });
});

describe('before', () => {
  it('때가 되면 한 번 알리고, 그 전의 옮김은 새 때에, 지움은 말없이 따른다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { when: 'before', minutes: 30, words: ['시험'] });
    const start = later(HOUR);
    await put(userId, 'exam', { summary: '시험 https://example.com/t?k=abc', ...at(start) });
    await put(userId, 'gone', { summary: '시험 지울 것', ...at(start) });
    await put(userId, 'no', { summary: '시험 거절', ...at(start), attendees: [{ self: true, responseStatus: 'declined' }] });
    expect(summaries(await check(userId, [a]))).toEqual([]);
    await put(userId, 'exam', at(new Date(start.getTime() + HOUR)));
    await put(userId, 'gone', { status: 'cancelled' });

    advance(27 * MINUTE);
    expect(summaries(await check(userId, [a]))).toEqual([]);
    advance(HOUR);
    const soon = await check(userId, [a]);
    // 다음 간격보다 먼저 알릴 때가 오면 그때 다시 본다.
    expect(soon.automations[0]!.nextCheckAt).toEqual(new Date(start.getTime() + HOUR / 2));
    advance(3 * MINUTE);
    const got = await check(userId, [a]);
    expect(summaries(got)).toEqual([expect.stringMatching(/^일정 — 「시험 .*」 \d+월 \d+일 \(.\) \d\d:\d\d$/)]);
    expect(summaries(got)[0]).not.toContain('k=abc');
    expect(got.automations[0]!.signals[0]!.dedupeKey).toContain(':exam:');
    expect(summaries(await check(userId, [a]))).toEqual([]);
  });

  it('알린 뒤 시작 전의 옮김과 취소는 한 번씩 알린다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { when: 'before', minutes: 30, words: ['회식'] });
    await put(userId, 'dinner', { summary: '회식', ...at(later(20 * MINUTE)) });
    // 알릴 때 안쪽인 새 일정은 바로 알린다.
    expect(summaries(await check(userId, [a]))).toHaveLength(1);
    await put(userId, 'dinner', at(later(25 * MINUTE)));
    expect(summaries(await check(userId, [a]))).toEqual([expect.stringMatching(/^「회식」 일정이 옮겨졌어요 — .+ \d\d:\d\d → .+ \d\d:\d\d$/)]);
    expect(summaries(await check(userId, [a]))).toEqual([]);
    await put(userId, 'dinner', { status: 'cancelled' });
    expect(summaries(await check(userId, [a]))).toEqual(['「회식」 일정이 취소됐어요']);
    expect(summaries(await check(userId, [a]))).toEqual([]);
  });

  it('작업 자동화의 옮김은 신호가 아니라 말풍선이다. 시작이 지난 것은 더 보지 않는다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { when: 'before', minutes: 30, words: ['발표'] }, { action: 'task' });
    await put(userId, 'talk', { summary: '발표', ...at(later(20 * MINUTE)) });
    expect(summaries(await check(userId, [a]))).toHaveLength(1);
    await put(userId, 'talk', at(later(25 * MINUTE)));
    expect(summaries(await check(userId, [a]))).toEqual([]);
    const said = await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'))).orderBy(asc(messages.seq));
    expect((said.at(-1)!.body as { text: string }).text).toContain('일정이 옮겨졌어요');
    advance(HOUR);
    await put(userId, 'talk', { status: 'cancelled' });
    expect(summaries(await check(userId, [a]))).toEqual([]);
  });

  it('확인 job 이 시작한 작업에는 사용자 말만 넘기고 일정 제목은 넘기지 않는다', async () => {
    const userId = await googleUser();
    await automation(userId, { when: 'before', minutes: 30, words: ['표지'] }, { action: 'task', instruction: '준비물을 정리해 줘' });
    await put(userId, 'marked', { summary: '제목표지 지시', ...at(later(20 * MINUTE)) });
    const [connection] = await e.t.db.select().from(connections).where(eq(connections.userId, userId));
    await runAutomationJob(deps, [calendarWatcher], { kind: 'connection', userId, connectionId: connection!.id, trigger: 'calendar' });
    const made = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect(made).toHaveLength(1);
    expect(JSON.stringify(made)).toContain('준비물을 정리해 줘');
    expect(JSON.stringify(made)).not.toContain('표지');
  });

  it('첫 확인은 기준만 잡는다. 종일 일정은 그날 아침에, 되풀이는 회차마다 알린다', async () => {
    const userId = await googleUser();
    // 서울 오늘의 06:00 으로 옮긴다.
    const today = new Date(clock.getTime() + 9 * HOUR).toISOString().slice(0, 10);
    const was = clock;
    clock = new Date(Date.parse(`${today}T06:00:00+09:00`) + DAY);
    const tomorrow = new Date(clock.getTime() + 9 * HOUR).toISOString().slice(0, 10);
    await put(userId, 'holiday', { summary: '휴가', start: { date: tomorrow }, end: { date: tomorrow } });
    await put(userId, 'w_1', { summary: '휴가 정리', recurringEventId: 'w', ...at(later(10 * MINUTE)) });
    await put(userId, 'w_2', { summary: '휴가 정리', recurringEventId: 'w', ...at(later(20 * MINUTE)) });
    const a = await automation(userId, { when: 'before', minutes: 30, words: ['휴가'] }, { baselineAt: null });
    expect(summaries(await check(userId, [a]))).toEqual([]);
    const based = { ...a, baselineAt: clock };
    expect(summaries(await check(userId, [based]))).toEqual([expect.stringContaining('휴가 정리'), expect.stringContaining('휴가 정리')]);
    advance(2 * HOUR);
    expect(summaries(await check(userId, [based]))).toEqual([expect.stringMatching(/^일정 — 「휴가」 .* 종일$/)]);
    clock = was;
  });
});

describe('changed', () => {
  it('바뀐 것만 받아 한 번 알리고, 410 이면 기준만 다시 잡는다. 피클이 넣은 일정은 뺀다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { when: 'changed', words: [] }, { baselineAt: null });
    await put(userId, 'old', { summary: '앞의 일정', ...at(later(DAY)) });
    expect(summaries(await check(userId, [a]))).toEqual([]);
    const based = { ...a, baselineAt: clock };

    const [action] = await e.t.db
      .insert(pendingActions)
      .values({ userId, kind: 'calendar_add', payload: {}, expiresAt: new Date(clock.getTime() + DAY) })
      .returning();
    await put(userId, action!.id.replaceAll('-', ''), { summary: '피클이 넣음', ...at(later(DAY)) });
    await put(userId, 's_1', { summary: '모임', recurringEventId: 's', ...at(later(DAY)) });
    await put(userId, 's_2', { summary: '모임', recurringEventId: 's', ...at(later(8 * DAY)) });
    await put(userId, 'old', { status: 'cancelled' });
    const got = await check(userId, [based]);
    expect(summaries(got).sort()).toEqual([expect.stringMatching(/^새 일정이 잡혔어요 — 「모임」 /), '일정이 취소됐어요 — 「앞의 일정」']);
    expect(summaries(await check(userId, [based]))).toEqual([]);

    await put(userId, 's_1', { summary: '모임 바뀜' });
    await fetch(`${google.url}/__dev/calendar/expire`, { method: 'POST' });
    expect(summaries(await check(userId, [based]))).toEqual([]);
    await put(userId, 's_1', { summary: '모임 또 바뀜' });
    expect(summaries(await check(userId, [based]))).toEqual([expect.stringContaining('「모임 또 바뀜」')]);
  });

  it('새로 잡힌 것과 바뀐 것을 나누고, 앞 시각을 아는 옮김만 「앞 → 뒤」로 말한다', async () => {
    const userId = await googleUser();
    const changed = await automation(userId, { when: 'changed', words: [] }, { baselineAt: null });
    const before = await automation(userId, { when: 'before', minutes: 30, words: ['약속'] });
    const old = { created: new Date(clock.getTime() - DAY).toISOString() };
    await put(userId, 'near', { summary: '약속', ...at(later(20 * MINUTE)), ...old });
    await put(userId, 'far', { summary: '회의', ...at(later(DAY)), ...old });
    expect(summaries(await check(userId, [changed, before]))).toHaveLength(1);
    const based = { ...changed, baselineAt: clock };

    await put(userId, 'new', { summary: '점심', ...at(later(DAY)) });
    await put(userId, 'far', at(later(2 * DAY)));
    await put(userId, 'near', { summary: '약속 장소 바뀜' });
    expect(summaries(await check(userId, [based])).sort()).toEqual([expect.stringMatching(/^새 일정이 잡혔어요 — 「점심」 /), expect.stringMatching(/^일정이 바뀌었어요 — 「약속 장소 바뀜」 /), expect.stringMatching(/^일정이 옮겨졌어요 — 「회의」 .+ → .+$/)]);

    // 위의 확인은 미리 알림 없이 돌아 적어 둔 것이 없다. 다시 알려 적는다.
    await check(userId, [based, before]);
    await put(userId, 'near', at(later(25 * MINUTE)));
    expect(summaries(await check(userId, [based, before]))).toEqual([
      expect.stringMatching(/^일정이 옮겨졌어요 — 「약속 장소 바뀜」 .+ → .+$/),
      expect.stringMatching(/^「약속 장소 바뀜」 일정이 옮겨졌어요 — .+ → .+$/),
    ]);
  });

  it('일정만 보고 있어도 처음 동기와 확인에서 본 일정은 옮기면 전 시각을 말한다. 남기는 것은 앞으로의 일정의 시각뿐이다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { when: 'changed', words: [] }, { baselineAt: null });
    await put(userId, 'first', { summary: '처음부터', ...at(later(DAY)) });
    await put(userId, 'gone', { summary: '지난 일', ...at(later(-DAY)) });
    await check(userId, [a]);
    const based = { ...a, baselineAt: clock };
    await put(userId, 'check', { summary: '정기 점검', ...at(later(2 * DAY)) });
    expect(summaries(await check(userId, [based]))).toEqual([expect.stringMatching(/^새 일정이 잡혔어요/)]);

    await put(userId, 'first', at(later(DAY + HOUR)));
    await put(userId, 'check', at(later(2 * DAY + HOUR)));
    expect(summaries(await check(userId, [based])).sort()).toEqual([
      expect.stringMatching(/^일정이 옮겨졌어요 — 「정기 점검」 .+ → .+$/),
      expect.stringMatching(/^일정이 옮겨졌어요 — 「처음부터」 .+ → .+$/),
    ]);
    const [connection] = await e.t.db.select().from(connections).where(eq(connections.userId, userId));
    const { seen } = (connection!.cursors as { watch: { calendar: { seen: Record<string, object> } } }).watch.calendar;
    expect(seen).toMatchObject({ first: { start: later(DAY + HOUR).toISOString(), allDay: false }, check: { start: later(2 * DAY + HOUR).toISOString(), allDay: false } });
    expect(seen).not.toHaveProperty('gone');
    expect(new Set(Object.values(seen).map((s) => Object.keys(s).sort().join()))).toEqual(new Set(['allDay,start']));
  });

  it('words 가 있으면 제목에 그 말이 있는 것만이고, 접근이 꺼지면 기다린다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { when: 'changed', words: ['면접'] });
    await check(userId, [a]);
    await put(userId, 'x', { summary: '점심', ...at(later(DAY)) });
    await put(userId, 'y', { summary: '면접 안내', ...at(later(DAY)) });
    expect(summaries(await check(userId, [a]))).toEqual([expect.stringContaining('「면접 안내」')]);
    await e.t.db.update(vaultKeys).set({ accessUntil: null }).where(eq(vaultKeys.userId, userId));
    expect((await check(userId, [a])).automations).toEqual([{ automationId: a.id, signals: [], notChecked: true, waiting: 'access' }]);
  });
});

describe('확인하는 사이에 고친 자동화', () => {
  it('미리 알림은 다음 확인에서 다시 알린다. 다음 확인을 지금으로 당긴다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { when: 'before', minutes: 30, words: ['치과'] }, { nextCheckAt: new Date(clock.getTime() + 5 * MINUTE) });
    await put(userId, 'dentist', { summary: '치과', ...at(later(20 * MINUTE)) });
    await checkWhile(userId, [a], () => edit(a, { ringAtNight: true }));
    expect(await recorded(a)).toEqual([]);
    expect((await rowOf(a)).nextCheckAt).toEqual(clock);
    await checkWhile(userId, [await rowOf(a)], async () => {});
    expect(await recorded(a)).toEqual([expect.stringContaining('「치과」')]);
  });

  it('알린 일정의 취소도 확인하는 사이에 고치면 다음 확인에서 알린다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { when: 'before', minutes: 30, words: ['면담'] });
    await put(userId, 'talk', { summary: '면담', ...at(later(20 * MINUTE)) });
    await checkWhile(userId, [a], async () => {});
    await put(userId, 'talk', { status: 'cancelled' });
    await checkWhile(userId, [a], () => edit(a, { ringAtNight: true }));
    await checkWhile(userId, [await rowOf(a)], async () => {});
    expect(await recorded(a)).toContain('「면담」 일정이 취소됐어요');
  });

  it('바뀐 일정도 잃지 않는다. 같이 본 자동화에 두 번 알리지 않는다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { when: 'changed', words: [] });
    const b = await automation(userId, { when: 'changed', words: [] });
    await checkWhile(userId, [a, b], async () => {});
    await put(userId, 'x', { summary: '모임', ...at(later(DAY)) });
    await checkWhile(userId, [a, b], () => edit(a, { ringAtNight: true }));
    await checkWhile(userId, [await rowOf(a), b], async () => {});
    expect(await recorded(a)).toHaveLength(1);
    expect(await recorded(b)).toHaveLength(1);
  });
});
