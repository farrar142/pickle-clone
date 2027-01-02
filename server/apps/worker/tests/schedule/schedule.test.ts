import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { automationEvents, automations, cards, connections, messages, scheduleRuns, schedules, users } from '@pickle/db';
import { createAutomation, createSchedule, removeSchedule, setTimeZone, updateSchedule, type NewSchedule, pullSchedule } from '@pickle/events';
import { briefingJitterMs, briefingLeadMs, loadConnectSettings, type AutomationTrigger, type NoticePushData } from '@pickle/protocol';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { fairOrder, scheduleEngineFeature, sweepSchedules } from '../../src/schedule/engine.js';
import { historyOf } from '@pickle/core/chat/turn.js';
import { deliverableRun, finishRun, startRun } from '@pickle/core/schedule/runs.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const at = (iso: string) => new Date(iso);
/** 서울 2026-12-23 08:00. */
const START = '2026-12-22T23:00:00Z';

describe('예약 엔진', () => {
  let e: Env;
  let clock = at(START);
  let pushes: Array<{ userId: string } & NoticePushData>;
  let deps: FeatureDeps;

  beforeAll(async () => {
    e = await createEnv();
    deps = {
      db: e.t.db,
      redis: e.redis,
      now: () => clock,
      router: undefined as never,
      push: { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async (userId, data) => void pushes.push({ userId, ...data }) },
      connect: loadConnectSettings({}),
      queues: e.queues,
    };
  });
  afterAll(() => e.close());
  beforeEach(async () => {
    clock = at(START);
    pushes = [];
    await e.t.db.delete(schedules);
    await e.queues.schedule.obliterate({ force: true });
  });

  const reminder = async (userId: string, over: Partial<NewSchedule> = {}) =>
    (await createSchedule(e.t.db, e.redis, { userId, kind: 'reminder', madeBy: 'user', title: '약 먹기', instruction: '약 먹기', rule: { every: 'daily', time: '09:00' }, ...over }, clock)).schedule;
  const once = (userId: string) => reminder(userId, { rule: { every: 'once', date: '2026-12-23', time: '09:00' } });
  const runs = (scheduleId: string) => e.t.db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, scheduleId)).orderBy(asc(scheduleRuns.slot));
  const row = async (id: string) => (await e.t.db.select().from(schedules).where(eq(schedules.id, id)))[0]!;
  const texts = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
  const jobIds = async () => (await e.queues.schedule.getJobs(['waiting', 'delayed', 'prioritized'])).map((j) => j.id).sort();
  const remind = (runId: string, userId: string) => scheduleEngineFeature.scheduleJobs!.reminder!(deps, { kind: 'reminder', runId, userId });

  it('두 정리가 겹쳐도 한 때에 한 번만 돌고, 알림 말풍선과 푸시가 한 번 간다', async () => {
    const userId = await newSettingUser(e);
    const s = await reminder(userId);
    clock = at('2026-12-23T00:00:10Z');
    await Promise.all([sweepSchedules(deps), sweepSchedules(deps), sweepSchedules(deps)]);
    const [run, ...rest] = await runs(s.id);
    expect(rest).toEqual([]);
    expect(run).toMatchObject({ status: 'queued', slot: at('2026-12-23T09:00:00Z') });
    expect((await row(s.id)).nextAt).toEqual(at('2026-12-24T00:00:00Z'));
    expect(await jobIds()).toEqual([`run-${run!.id}`]);

    await remind(run!.id, userId);
    await remind(run!.id, userId);
    expect(await texts(userId)).toEqual(['약 먹기']);
    expect(pushes).toEqual([{ userId, type: 'schedule', scheduleId: s.id, title: '약 먹기' }]);
    expect((await runs(s.id))[0]).toMatchObject({ status: 'succeeded' });
  });

  it('보낸 예약 알림은 모델 이력에 보낸 시각이 있는 기록 줄로 실린다', async () => {
    const userId = await newSettingUser(e);
    const s = await reminder(userId);
    clock = at('2026-12-23T00:00:10Z');
    await sweepSchedules(deps);
    await remind((await runs(s.id))[0]!.id, userId);
    const sent = await e.t.db.select().from(messages).where(eq(messages.userId, userId));
    const [line] = await historyOf({ db: e.t.db }, sent);
    expect(line!.text).toMatch(/^\[기록\] \d+\/\d+ \d\d:\d\d에 예약 알림을 채팅에 보냈다: 「약 먹기」$/);
  });

  it('남은 「줄섬」은 1분 뒤 다시 넣고, 멎은 알림은 5분 뒤 다시 보낸다', async () => {
    const userId = await newSettingUser(e);
    const s = await reminder(userId);
    clock = at('2026-12-23T00:00:00Z');
    await sweepSchedules(deps);
    await e.queues.schedule.obliterate({ force: true });
    clock = at('2026-12-23T00:00:30Z');
    await sweepSchedules(deps);
    expect(await jobIds()).toEqual([]);
    clock = at('2026-12-23T00:01:01Z');
    await sweepSchedules(deps);
    const [run] = await runs(s.id);
    expect(await jobIds()).toEqual([`run-${run!.id}`]);

    expect(await startRun(deps, run!.id)).not.toBeNull();
    expect(await startRun(deps, run!.id)).toBeNull();
    clock = at('2026-12-23T00:07:00Z');
    await sweepSchedules(deps);
    expect((await runs(s.id))[0]).toMatchObject({ status: 'queued' });
    await remind(run!.id, userId);
    expect(await texts(userId)).toEqual(['약 먹기']);
    expect((await runs(s.id))[0]).toMatchObject({ status: 'succeeded' });
  });

  it('한 번짜리 알림은 보내다 실패해도 잃지 않고 다시 보낸다', async () => {
    const userId = await newSettingUser(e);
    const s = await once(userId);
    clock = at('2026-12-23T00:00:00Z');
    await sweepSchedules(deps);
    const [run] = await runs(s.id);
    const broken = { ...deps, push: { ...deps.push, sendNotice: async () => { throw new Error('fake'); } } };
    await expect(scheduleEngineFeature.scheduleJobs!.reminder!(broken, { kind: 'reminder', runId: run!.id, userId })).rejects.toThrow('fake');
    clock = at('2026-12-23T00:06:00Z');
    await sweepSchedules(deps);
    await remind(run!.id, userId);
    expect(await texts(userId)).toEqual(['약 먹기']);
    expect((await runs(s.id))[0]).toMatchObject({ status: 'succeeded' });
  });

  it('밀린 것은 가장 늦은 하나만 보고, 놓친 한 번짜리는 채팅에 알린다', async () => {
    const userId = await newSettingUser(e);
    const daily = await reminder(userId);
    const single = await once(userId);
    clock = at('2026-12-26T03:00:00Z');
    await sweepSchedules(deps);
    await sweepSchedules(deps);
    expect((await runs(daily.id)).map((r) => [r.status, r.slot.toISOString().slice(0, 10)])).toEqual([['missed', '2026-12-26']]);
    expect((await runs(single.id)).map((r) => r.status)).toEqual(['missed']);
    expect(await row(single.id)).toMatchObject({ state: 'ended', nextAt: null });
    expect(await texts(userId)).toEqual(['제때 하지 못했어요: 「약 먹기」']);

    // 줄에 선 채 놓침 기준을 넘긴 것도 같다.
    clock = at(START);
    const late = await once(userId);
    clock = at('2026-12-23T00:00:00Z');
    await sweepSchedules(deps);
    clock = at('2026-12-24T00:00:01Z');
    await sweepSchedules(deps);
    expect((await runs(late.id)).map((r) => r.status)).toEqual(['missed']);
    expect(await texts(userId)).toHaveLength(2);
  });

  it('앞 실행이 안 끝났으면 건너뛰고 세 번째에 한 번 알린다. 기다리던 앞 실행은 만료시키고 새로 돈다', async () => {
    const userId = await newSettingUser(e);
    const s = await reminder(userId);
    const day = async (n: number) => {
      clock = at(`2026-12-${23 + n}T00:00:00Z`);
      await sweepSchedules(deps);
    };
    await day(0);
    const [first] = await runs(s.id);
    await e.t.db.update(scheduleRuns).set({ status: 'running', heartbeatAt: at('2027-01-01T00:00:00Z') }).where(eq(scheduleRuns.id, first!.id));
    for (const n of [1, 2, 3, 4]) await day(n);
    expect((await runs(s.id)).map((r) => r.status)).toEqual(['running', 'skipped', 'skipped', 'skipped', 'skipped']);
    expect(await texts(userId)).toEqual(['앞 실행이 끝나지 않아 3번 건너뛰었어요: 「약 먹기」']);

    await e.t.db.update(scheduleRuns).set({ status: 'waiting' }).where(eq(scheduleRuns.id, first!.id));
    await day(5);
    expect((await runs(s.id)).map((r) => r.status)).toEqual(['expired', 'skipped', 'skipped', 'skipped', 'skipped', 'queued']);
  });

  it('하루 20번을 넘기면 건너뛰고, 연결이 없으면 브리핑·답장 확인을 건너뛴다', async () => {
    const userId = await newSettingUser(e);
    const [other] = await e.t.db.insert(schedules).values({ userId, kind: 'reminder', madeBy: 'user', title: 't', rule: { every: 'daily', time: '01:00' }, state: 'ended' }).returning();
    await e.t.db.insert(scheduleRuns).values(Array.from({ length: 20 }, (_, i) => ({ scheduleId: other!.id, slot: at(`2026-12-23T01:${String(i).padStart(2, '0')}:00Z`), status: 'succeeded' as const })));
    const s = await reminder(userId);
    const check = await reminder(await newSettingUser(e), { kind: 'check_reply', madeBy: 'pickle', rule: { every: 'once', date: '2026-12-23', time: '09:00' } });
    clock = at('2026-12-23T00:00:00Z');
    await sweepSchedules(deps);
    expect((await runs(s.id)).map((r) => r.status)).toEqual(['skipped']);
    expect((await runs(check.id)).map((r) => r.status)).toEqual(['skipped']);
  });

  it('다섯 번 잇따라 실패하면 멈추고 알린다. 성공하면 다시 센다', async () => {
    const userId = await newSettingUser(e);
    const s = await reminder(userId);
    const fail = async (n: number, outcome: 'failed' | 'succeeded' = 'failed') => {
      const [r] = await e.t.db.insert(scheduleRuns).values({ scheduleId: s.id, slot: at(`2026-11-${10 + n}T09:00:00Z`), status: 'running' }).returning();
      expect(await finishRun(deps, r!.id, outcome)).toBe(true);
      expect(await finishRun(deps, r!.id, 'failed')).toBe(false);
    };
    for (const n of [1, 2, 3, 4]) await fail(n);
    await fail(5, 'succeeded');
    expect((await row(s.id)).failures).toBe(0);
    for (const n of [6, 7, 8, 9]) await fail(n);
    expect((await row(s.id)).state).toBe('on');
    await fail(10);
    expect(await row(s.id)).toMatchObject({ state: 'paused', nextAt: null });
    expect(await texts(userId)).toEqual(['잇따라 실패해 멈췄어요: 「약 먹기」']);
  });

  /** 서울에서 사용자가 정한 때가 [iso] 인 브리핑을 흩어 보내는 때. */
  const spread = (userId: string, iso: string) => new Date(at(iso).getTime() + briefingJitterMs(userId, new Date(at(iso).getTime() + 9 * 3_600_000)));

  it('브리핑은 준비 job 과 보내는 때의 지연 job 을 넣고, 지연 job 을 잃으면 다시 넣는다. 4시간 뒤는 놓침이다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(connections).values({ userId, provider: 'google', accountEmail: 'a@example.com', accountKey: `google:${userId}`, mailOn: true, calendarOn: true, granted: [], keyRecord: 'CONN_x' });
    clock = at('2026-12-22T22:00:00Z');
    const s = await reminder(userId, { kind: 'briefing', title: '아침 브리핑', instruction: '', rule: { every: 'daily', time: '09:00' } });
    expect(s.nextAt).toEqual(new Date(at('2026-12-23T00:00:00Z').getTime() - briefingLeadMs(userId)));
    clock = s.nextAt!;
    await sweepSchedules(deps);
    const [run] = await runs(s.id);
    expect(run).toMatchObject({ status: 'queued', deliverAt: spread(userId, '2026-12-23T00:00:00Z') });
    expect(await jobIds()).toEqual([`deliver-${run!.id}`, `run-${run!.id}`]);

    // 준비가 멎으면 요약 없이 보낼 때를 기다린다.
    await startRun(deps, run!.id);
    await e.queues.schedule.obliterate({ force: true });
    clock = new Date(clock.getTime() + 6 * 60_000);
    await sweepSchedules(deps);
    expect((await runs(s.id))[0]).toMatchObject({ status: 'delivering' });
    expect(await jobIds()).toEqual([`deliver-${run!.id}`]);

    clock = new Date(run!.deliverAt!.getTime() + 4 * 3_600_000 + 1_000);
    expect(await deliverableRun(deps, run!.id)).toBeNull();
    expect((await runs(s.id))[0]).toMatchObject({ status: 'missed' });
  });

  it('당긴 브리핑은 보낼 때가 이미 됐으므로 지연 job 없이 준비 job 만 넣는다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(connections).values({ userId, provider: 'google', accountEmail: 'b@example.com', accountKey: `google:${userId}`, mailOn: true, calendarOn: true, granted: [], keyRecord: 'CONN_x' });
    const s = await reminder(userId, { kind: 'briefing', title: '아침 브리핑', instruction: '', rule: { every: 'daily', time: '09:00' } });
    await pullSchedule(e.t.db, userId, s.id, clock);
    await sweepSchedules(deps);
    const [run] = await runs(s.id);
    expect(await jobIds()).toEqual([`run-${run!.id}`]);
  });

  const connect = (userId: string) => e.t.db.insert(connections).values({ userId, provider: 'google', accountEmail: 'a@example.com', accountKey: `google:${userId}`, mailOn: true, calendarOn: true, granted: [], keyRecord: 'CONN_x' });
  const briefing = (userId: string, time: string) => reminder(userId, { kind: 'briefing', title: '아침 브리핑', instruction: '', rule: { every: 'daily', time } });
  const retime = (userId: string, id: string, time: string) => updateSchedule(e.t.db, e.redis, { userId, id, rule: { every: 'daily', time } }, clock);
  const sends = async (id: string) => new Date((await row(id)).nextAt!.getTime() + briefingLeadMs((await row(id)).userId));
  const live = async (id: string) => (await runs(id)).filter((r) => r.status !== 'cancelled');

  it('브리핑은 준비 시간이 지났어도 보내는 때가 남았으면 오늘 간다. 그날 받았으면 다음 날이다', async () => {
    const userId = await newSettingUser(e);
    await connect(userId);
    clock = at('2026-12-22T22:40:00Z'); // 서울 07:40
    const s = await briefing(userId, '08:00');
    expect(await sends(s.id)).toEqual(at('2026-12-22T23:00:00Z'));
    await sweepSchedules(deps);
    expect(await live(s.id)).toMatchObject([{ status: 'queued', deliverAt: spread(userId, '2026-12-22T23:00:00Z') }]);

    // 아직 보내지 않았으면 새 시각으로 다시 만든다.
    await retime(userId, s.id, '07:43');
    await sweepSchedules(deps);
    const [run, ...more] = await live(s.id);
    expect(more).toEqual([]);
    expect(run).toMatchObject({ status: 'queued', deliverAt: spread(userId, '2026-12-22T22:43:00Z') });

    await finishRun(deps, run!.id, 'succeeded');
    await retime(userId, s.id, '21:00');
    expect(await sends(s.id)).toEqual(at('2026-12-24T12:00:00Z'));
    // 지우고 다시 켜도 그날은 다시 가지 않는다.
    await removeSchedule(e.t.db, e.redis, { userId, id: s.id }, clock);
    const again = await briefing(userId, '21:00');
    expect(await sends(again.id)).toEqual(at('2026-12-24T12:00:00Z'));
  });

  it('브리핑을 멈췄다 켜거나 시간대를 바꿔도 남은 오늘 것은 간다', async () => {
    const userId = await newSettingUser(e);
    await connect(userId);
    clock = at('2026-12-22T22:40:00Z');
    const s = await briefing(userId, '08:00');
    await sweepSchedules(deps);
    await updateSchedule(e.t.db, e.redis, { userId, id: s.id, state: 'paused' }, clock);
    await updateSchedule(e.t.db, e.redis, { userId, id: s.id, state: 'on' }, clock);
    await sweepSchedules(deps);
    expect(await live(s.id)).toMatchObject([{ status: 'queued', deliverAt: spread(userId, '2026-12-22T23:00:00Z') }]);

    // 방콕 05:40: 오늘 08:00 은 2시간 20분 뒤다. 준비하던 서울 08:00 것은 버린다.
    await setTimeZone(e.t.db, e.redis, userId, 'Asia/Bangkok', clock);
    expect(await live(s.id)).toEqual([]);
    expect(await sends(s.id)).toEqual(at('2026-12-23T01:00:00Z'));
  });

  it('시간대가 바뀌면 다음 때를 다시 잡고, 지난 회차는 다시 돌지 않는다', async () => {
    const userId = await newSettingUser(e);
    const s = await reminder(userId);
    expect(await setTimeZone(e.t.db, e.redis, userId, 'America/New_York', clock)).toBe(true);
    expect((await row(s.id)).nextAt).toEqual(at('2026-12-23T14:00:00Z'));
    expect(await setTimeZone(e.t.db, e.redis, userId, 'America/New_York', clock)).toBe(false);
    clock = at('2026-12-23T14:00:00Z');
    await sweepSchedules(deps);
    // 서쪽으로 더 가면 같은 날짜·시각이 다시 오지만 행은 하나다.
    await setTimeZone(e.t.db, e.redis, userId, 'America/Los_Angeles', clock);
    clock = at('2026-12-23T17:00:00Z');
    await sweepSchedules(deps);
    expect(await runs(s.id)).toHaveLength(1);
    expect((await row(s.id)).nextAt).toEqual(at('2026-12-24T17:00:00Z'));
  });

  it('시간대가 바뀌면 주기 자동화의 다음 때도 다시 잡고, 돈 날짜에는 다시 돌지 않는다', async () => {
    const userId = await newSettingUser(e);
    const make = (trigger: AutomationTrigger) => createAutomation(e.t.db, e.redis, { userId, instruction: '확인해', trigger, action: 'task', options: { repeat: 'every', ringAtNight: false } }, clock);
    const next = async (id: string) => (await e.t.db.select().from(automations).where(eq(automations.id, id)))[0]!.nextCheckAt;
    clock = at('2026-12-22T21:00:00Z');
    const morning = await make({ type: 'cycle', every: 'weekdays', time: '09:00' });
    const often = await make({ type: 'cycle', every: 'hours', hours: 3, exceptDays: [] });
    const everyThree = await next(often.id);
    await setTimeZone(e.t.db, e.redis, userId, 'Asia/Bangkok', clock);
    expect(await next(morning.id)).toEqual(at('2026-12-23T02:00:00Z'));
    expect(await next(often.id)).toEqual(everyThree);

    // 방콕 09:00 회차를 돈 뒤 서쪽으로 가면 같은 날짜의 09:00 이 다시 온다.
    clock = at('2026-12-23T02:00:00Z');
    await e.t.db.insert(automationEvents).values({ automationId: morning.id, dedupeKey: `cycle:${clock.toISOString()}`, summary: '확인해', status: 'delivered', createdAt: clock });
    await e.t.db.update(automations).set({ nextCheckAt: at('2026-12-24T02:00:00Z') }).where(eq(automations.id, morning.id));
    await setTimeZone(e.t.db, e.redis, userId, 'America/New_York', clock);
    expect(await next(morning.id)).toEqual(at('2026-12-24T14:00:00Z'));
  });

  it('멈추면 줄에 선 실행을, 지우면 도는 실행까지 취소한다', async () => {
    const userId = await newSettingUser(e);
    const s = await reminder(userId);
    clock = at('2026-12-23T00:00:00Z');
    await sweepSchedules(deps);
    const paused = await updateSchedule(e.t.db, e.redis, { userId, id: s.id, state: 'paused' }, clock);
    expect([paused.state, paused.nextAt]).toEqual(['paused', null]);
    expect((await runs(s.id))[0]).toMatchObject({ status: 'cancelled' });
    const resumed = await updateSchedule(e.t.db, e.redis, { userId, id: s.id, state: 'on' }, clock);
    expect(resumed.nextAt).toEqual(at('2026-12-24T00:00:00Z'));
    await e.t.db.insert(scheduleRuns).values({ scheduleId: s.id, slot: at('2026-12-01T00:00:00Z'), status: 'running' });
    await removeSchedule(e.t.db, e.redis, { userId, id: s.id }, clock);
    expect((await runs(s.id)).map((r) => r.status)).toEqual(['cancelled', 'cancelled']);
    expect(await row(s.id)).toMatchObject({ instruction: '', deletedAt: clock });
  });

  it('켜진 것은 10개, 피클이 만드는 것은 3개·하루 2개이고 지운 것은 되살리지 않는다. 브리핑은 하나다', async () => {
    const userId = await newSettingUser(e);
    const pickle = (key: string) => reminder(userId, { madeBy: 'pickle', key, rule: { every: 'once', date: '2026-12-30', time: '09:00' } });
    const a = await pickle('a');
    expect(a.expiresAt).toEqual(new Date(clock.getTime() + 14 * 86_400_000));
    await expect(pickle('a')).rejects.toMatchObject({ code: 'revived' });
    await removeSchedule(e.t.db, e.redis, { userId, id: a.id }, clock);
    await expect(pickle('a')).rejects.toMatchObject({ code: 'revived' });
    await pickle('b');
    await expect(pickle('c')).rejects.toMatchObject({ code: 'limit' });
    clock = at('2026-12-24T00:00:00Z');
    await pickle('c');
    await pickle('d');
    clock = at('2026-12-25T00:00:00Z');
    await expect(pickle('e')).rejects.toMatchObject({ code: 'limit' });

    for (let i = 0; i < 7; i++) await reminder(userId);
    await expect(reminder(userId)).rejects.toMatchObject({ code: 'limit' });
    const briefing = () => createSchedule(e.t.db, e.redis, { userId, kind: 'briefing', madeBy: 'pickle', title: '아침 브리핑', rule: { every: 'daily', time: '08:00' } }, clock);
    const both = await Promise.all([briefing(), briefing()]);
    expect(both.map((b) => b.created).sort()).toEqual([false, true]);
    await removeSchedule(e.t.db, e.redis, { userId, id: both[0].schedule.id }, clock);
    expect((await e.t.db.select({ s: users.briefingState }).from(users).where(eq(users.id, userId)))[0]!.s).toBe('removed');
  });

  it('수명이 끝나면 끝내고, 30일 지난 실행과 90일 지난 지운 예약을 치운다. 브리핑 카드가 가리키는 것은 남긴다', async () => {
    const userId = await newSettingUser(e);
    const gone = await reminder(userId);
    const kept = await reminder(userId);
    const short = await reminder(userId, { expiresAt: at('2026-12-23T00:00:00Z') });
    await e.t.db.insert(scheduleRuns).values({ scheduleId: gone.id, slot: at('2026-12-01T00:00:00Z'), status: 'succeeded' });
    const [carded] = await e.t.db.insert(scheduleRuns).values({ scheduleId: kept.id, slot: at('2026-12-01T00:00:00Z'), status: 'succeeded' }).returning();
    const [m] = await e.t.db.insert(messages).values({ userId, role: 'pickle', kind: 'card', body: {} }).returning();
    await e.t.db.insert(cards).values({ userId, messageId: m!.id, briefingRunId: carded!.id, bundleRef: 'briefing-card@1', state: {} });
    for (const s of [gone, kept]) await removeSchedule(e.t.db, e.redis, { userId, id: s.id }, clock);
    clock = at('2027-03-24T00:00:00Z');
    await sweepSchedules(deps);
    expect((await e.t.db.select({ id: schedules.id }).from(schedules).where(and(eq(schedules.userId, userId)))).map((r) => r.id).sort()).toEqual([kept.id, short.id].sort());
    expect(await runs(kept.id)).toHaveLength(1);
    expect((await row(short.id)).state).toBe('ended');
  });
});

it('같은 때면 사용자를 돌아가며 넣는다', () => {
  const t = at(START);
  const later = new Date(t.getTime() + 1);
  const due = [
    { userId: 'a', nextAt: t, n: 1 },
    { userId: 'a', nextAt: t, n: 2 },
    { userId: 'b', nextAt: t, n: 3 },
    { userId: 'c', nextAt: later, n: 4 },
  ];
  expect(fairOrder(due).map((d) => d.n)).toEqual([1, 3, 2, 4]);
});
