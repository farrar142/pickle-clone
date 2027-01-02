import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connections, scheduleRuns, schedules, users } from '@pickle/db';
import { createSchedule } from '@pickle/events';
import { loadConnectSettings, wallTime } from '@pickle/protocol';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const on = loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate' });

const setup = async (h: Harness) => {
  const s = await newSession(h);
  const me = (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
  const call = (method: 'GET' | 'PATCH' | 'DELETE' | 'POST', url: string, payload?: object, headers: Record<string, string> = {}) =>
    h.app.inject({ method, url, headers: { ...bearer(s), ...headers }, ...(payload ? { payload } : {}) });
  const make = async () =>
    (await createSchedule(h.t.db, h.redis, { userId: me, kind: 'reminder', madeBy: 'user', title: '약 먹기', instruction: '약 먹기', rule: { every: 'daily', time: '09:00' } }, new Date(h.clock.now))).schedule;
  return { me, call, make };
};

describe('예약 API', () => {
  let h: Harness;
  beforeAll(async () => {
    process.env.DEV_CLOCK_ALLOW = '1';
    h = await createHarness({}, { connect: on });
  });
  afterAll(async () => {
    delete process.env.DEV_CLOCK_ALLOW;
    await h.close();
  });

  it('보고 고치고 멈추고 다시 켜고 지운다. 판이 다르면 409', async () => {
    const { call, make } = await setup(h);
    const s = await make();
    expect((await call('GET', '/v1/schedules')).json().schedules).toEqual([
      { id: s.id, kind: 'reminder', madeBy: 'user', title: '약 먹기', instruction: '약 먹기', rule: { every: 'daily', time: '09:00' }, nextAt: '2026-12-22T00:00:00.000Z', state: 'on', version: 0 },
    ]);
    const edited = await call('PATCH', `/v1/schedules/${s.id}`, { version: 0, instruction: '물 마시기', rule: { every: 'weekly', weekday: 1, time: '10:00' } });
    expect(edited.json()).toMatchObject({ title: '물 마시기', version: 1, nextAt: '2026-12-21T01:00:00.000Z' });
    expect((await call('PATCH', `/v1/schedules/${s.id}`, { version: 0, state: 'paused' })).statusCode).toBe(409);
    expect((await call('PATCH', `/v1/schedules/${s.id}`, { version: 1, state: 'paused' })).json()).toMatchObject({ state: 'paused', nextAt: null });
    expect((await call('PATCH', `/v1/schedules/${s.id}`, { version: 2, rule: { every: 'once', date: '2026-12-01', time: '10:00' } })).statusCode).toBe(200);
    expect((await call('PATCH', `/v1/schedules/${s.id}`, { version: 3, state: 'on' })).json().error.code).toBe('past');
    for (const bad of [{ state: 'on' }, { version: 3 }, { version: 3, state: 'ended' }, { version: 3, rule: { every: 'hourly' } }]) {
      expect((await call('PATCH', `/v1/schedules/${s.id}`, bad)).statusCode).toBe(400);
    }
    expect((await call('DELETE', `/v1/schedules/${s.id}`)).statusCode).toBe(204);
    expect((await call('DELETE', `/v1/schedules/${s.id}`)).statusCode).toBe(404);
    expect((await call('GET', '/v1/schedules')).json().schedules).toEqual([]);
  });

  it('실행 기록을 새것부터 보이고, 남의 것은 404', async () => {
    const { call, make } = await setup(h);
    const s = await make();
    await h.t.db.insert(scheduleRuns).values([
      { scheduleId: s.id, slot: new Date('2026-12-19T09:00:00Z'), status: 'missed' },
      { scheduleId: s.id, slot: new Date('2026-12-20T09:00:00Z'), status: 'succeeded', startedAt: new Date('2026-12-20T00:00:01Z'), finishedAt: new Date('2026-12-20T00:00:02Z') },
    ]);
    const runs = (await call('GET', `/v1/schedules/${s.id}/runs`)).json().runs;
    expect(runs.map((r: { status: string; scheduledAt: string }) => [r.status, r.scheduledAt])).toEqual([
      ['succeeded', '2026-12-20T00:00:00.000Z'],
      ['missed', '2026-12-19T00:00:00.000Z'],
    ]);
    const other = await setup(h);
    for (const [method, url, body] of [
      ['GET', `/v1/schedules/${s.id}/runs`, undefined],
      ['PATCH', `/v1/schedules/${s.id}`, { version: 0, state: 'paused' }],
      ['DELETE', `/v1/schedules/${s.id}`, undefined],
      ['POST', `/__dev/schedules/${s.id}/due`, undefined],
    ] as const) {
      expect((await other.call(method, url, body)).statusCode).toBe(404);
    }
    expect((await h.app.inject({ method: 'GET', url: '/v1/schedules' })).statusCode).toBe(401);
  });

  it('X-Time-Zone 을 적고 다음 때를 다시 잡는다. 모르는 이름은 버린다', async () => {
    const { me, call, make } = await setup(h);
    const s = await make();
    const zone = async () => (await h.t.db.select({ z: users.timezone }).from(users).where(eq(users.id, me)))[0]!.z;
    await call('GET', '/v1/me', undefined, { 'x-time-zone': 'Mars/Base' });
    expect(await zone()).toBe('Asia/Seoul');
    // 같은 요청의 답에 새 때가 보인다.
    const listed = await call('GET', '/v1/schedules', undefined, { 'x-time-zone': 'America/New_York' });
    expect(listed.json().schedules).toMatchObject([{ id: s.id, nextAt: '2026-12-21T14:00:00.000Z' }]);
    await call('GET', '/v1/me', undefined, { 'x-time-zone': 'Europe/Paris' });
    expect(await zone()).toBe('Europe/Paris');
  });

  it('준비 중인 브리핑의 때는 흩은 때가 아니라 정한 때다', async () => {
    const { me, call } = await setup(h);
    const now = new Date(h.clock.now);
    const { schedule } = await createSchedule(h.t.db, h.redis, { userId: me, kind: 'briefing', madeBy: 'user', title: '아침 브리핑', rule: { every: 'daily', time: '09:00' } }, now);
    const [user] = await h.t.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, me));
    const nominal = new Date(now.getTime() + 20 * 60_000);
    await h.t.db.insert(scheduleRuns).values({ scheduleId: schedule.id, slot: wallTime(nominal, user!.timezone), deliverAt: new Date(nominal.getTime() + 5 * 60_000), status: 'running' });
    expect((await call('GET', '/v1/schedules')).json().schedules[0].nextAt).toBe(nominal.toISOString());
  });

  it('시험용 당기기는 그 예약의 때를 지금으로 만든다', async () => {
    const { call, make } = await setup(h);
    const s = await make();
    expect((await call('POST', `/__dev/schedules/${s.id}/due`)).statusCode).toBe(204);
    const [row] = await h.t.db.select().from(schedules).where(eq(schedules.id, s.id));
    expect(row!.nextAt).toEqual(new Date(h.clock.now));
  });

  it('메일 확인의 `ready` 는 첫 확인이 끝나도 연결 직후의 메일 훑기가 남았으면 아니다', async () => {
    const { me, call } = await setup(h);
    const [row] = await h.t.db
      .insert(connections)
      .values({ userId: me, provider: 'google', accountEmail: 'me@example.com', accountKey: `google:${me}`, mailOn: true, cursors: { greet: { mail: true, calendar: true } } })
      .returning({ id: connections.id });
    const ready = async () => (await call('POST', '/__dev/proactive/check')).json().ready;
    const left = (cursors: object) => h.t.db.update(connections).set({ cursors }).where(eq(connections.id, row!.id));
    const watch = { mail: { position: '1000' } };
    expect(await ready()).toBe(false);
    await left({ watch, greet: { mail: true } });
    expect(await ready()).toBe(false);
    // 일정의 훑기는 제안을 만들지 않아 기다리지 않는다.
    await left({ watch, greet: { calendar: true } });
    expect(await ready()).toBe(true);
    expect((await call('POST', '/__dev/proactive/greet')).statusCode).toBe(204);
    expect(await ready()).toBe(false);
  });
});

describe('예약 API 가 꺼진 배포', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, { connect: loadConnectSettings({}) });
  });
  afterAll(() => h.close());

  it('목록은 비고 고치기·지우기·당기기는 없으며 시간대를 적지 않는다', async () => {
    const { me, call, make } = await setup(h);
    const s = await make();
    expect((await call('GET', '/v1/schedules', undefined, { 'x-time-zone': 'Europe/Paris' })).json()).toEqual({ schedules: [], disabled: true });
    expect((await call('PATCH', `/v1/schedules/${s.id}`, { version: 0, state: 'paused' })).statusCode).toBe(404);
    expect((await call('DELETE', `/v1/schedules/${s.id}`)).statusCode).toBe(404);
    expect((await call('POST', `/__dev/schedules/${s.id}/due`)).statusCode).toBe(404);
    expect((await h.t.db.select({ z: users.timezone }).from(users).where(eq(users.id, me)))[0]!.z).toBe('Asia/Seoul');
  });
});
