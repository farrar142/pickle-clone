import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { automations, automationUsage, loginBlocks, vaultItems, vaultKeys } from '@pickle/db';
import { createAutomation, createSchedule, type NewAutomation } from '@pickle/events';
import { loadConnectSettings, type AutomationTrigger } from '@pickle/protocol';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const on = loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate' });

const setup = async (h: Harness) => {
  const s = await newSession(h);
  const me = (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
  const call = (method: 'GET' | 'PATCH' | 'DELETE' | 'POST', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
  const make = (trigger: AutomationTrigger = { type: 'cycle', every: 'weekdays', time: '09:00' }, over: Partial<NewAutomation> = {}) =>
    createAutomation(h.t.db, h.redis, { userId: me, title: '뉴스 보기', instruction: '뉴스 보기', trigger, action: 'task', options: { repeat: 'every', ringAtNight: false }, ...over }, new Date(h.clock.now));
  return { me, call, make };
};

describe('자동화 API', () => {
  let h: Harness;
  const jobs: unknown[] = [];
  beforeAll(async () => {
    process.env.DEV_CLOCK_ALLOW = '1';
    h = await createHarness({}, { connect: on, automationQueue: { add: async (_name, job) => void jobs.push(job) as never } });
  });
  afterAll(async () => {
    delete process.env.DEV_CLOCK_ALLOW;
    await h.close();
  });

  it('보고 고치고 멈추고 다시 켜고 지운다. 판이 다르면 409, 남의 것은 404', async () => {
    const { call, make } = await setup(h);
    const a = await make();
    expect((await call('GET', '/v1/automations')).json().automations).toMatchObject([
      { id: a.id, triggerType: 'cycle', condition: '평일 09:00', action: 'task', instruction: '뉴스 보기', state: 'on', version: 0, ringAtNight: false, cycle: { every: 'weekdays', time: '09:00' } },
    ]);
    const other = await setup(h);
    for (const [method, url, body] of [
      ['GET', `/v1/automations/${a.id}/runs`, undefined],
      ['PATCH', `/v1/automations/${a.id}`, { version: 0, state: 'paused' }],
      ['DELETE', `/v1/automations/${a.id}`, undefined],
      ['POST', `/__dev/automations/${a.id}/due`, undefined],
    ] as const) {
      expect((await other.call(method, url, body)).statusCode).toBe(404);
    }
    expect((await call('PATCH', `/v1/automations/${a.id}`, { version: 0, cycle: { time: '10:30' } })).json()).toMatchObject({ condition: '평일 10:30', version: 1 });
    expect((await call('PATCH', `/v1/automations/${a.id}`, { version: 0, state: 'paused' })).statusCode).toBe(409);
    expect((await call('PATCH', `/v1/automations/${a.id}`, { version: 1, state: 'paused' })).json()).toMatchObject({ state: 'paused', pausedReason: 'user', nextCheckAt: null });
    expect((await call('PATCH', `/v1/automations/${a.id}`, { version: 2, state: 'on' })).json()).toMatchObject({ state: 'on', version: 3 });
    for (const bad of [{ state: 'on' }, { version: 3 }, { version: 3, state: 'ended' }, { version: 3, cycle: { hours: 3 } }, { version: 3, below: 10 }]) {
      expect((await call('PATCH', `/v1/automations/${a.id}`, bad)).statusCode).toBe(400);
    }
    expect((await call('POST', `/__dev/automations/${a.id}/due`)).statusCode).toBe(204);
    expect((await call('GET', `/v1/automations/${a.id}/runs`)).json()).toEqual({ runs: [] });
    expect((await call('DELETE', `/v1/automations/${a.id}`)).statusCode).toBe(204);
    expect((await call('DELETE', `/v1/automations/${a.id}`)).statusCode).toBe(404);
    expect((await call('GET', '/v1/automations')).json().automations).toEqual([]);
  });

  it('시험용 길이 그 사용자의 하루 셈과 모은 알림만 비운다', async () => {
    const mine = await setup(h);
    const other = await setup(h);
    for (const userId of [mine.me, other.me]) await h.t.db.insert(automationUsage).values({ userId, day: '2026-01-01', kind: 'notice' });
    expect((await mine.call('POST', '/__dev/automations/forget')).statusCode).toBe(204);
    const left = await h.t.db.select().from(automationUsage).where(inArray(automationUsage.userId, [mine.me, other.me]));
    expect(left.map((r) => r.userId)).toEqual([other.me]);
  });

  it('「이어서 로그인」은 로그인 때문에 멈춘 것만 worker 에 넘기고, 다시 켜면 그 사이트의 실패 표시를 지운다', async () => {
    const { me, call, make } = await setup(h);
    const a = await make({ type: 'web', url: 'https://shop.example/my', watch: 'text' });
    expect((await call('POST', `/v1/automations/${a.id}/login`, {})).statusCode).toBe(409);
    await h.t.db.update(automations).set({ state: 'paused', pausedReason: 'login' }).where(eq(automations.id, a.id));
    await h.t.db.insert(vaultKeys).values({ userId: me, keyId: 'fake-key', signPk: 's', logPk: 'l' });
    const [item] = await h.t.db.insert(vaultItems).values({ userId: me, keyId: 'fake-key', kind: 'login', site: 'shop.example', record: {}, bind: 'b' }).returning();
    await h.t.db.insert(loginBlocks).values({ userId: me, itemId: item!.id });
    expect((await (await setup(h)).call('POST', `/v1/automations/${a.id}/login`, {})).statusCode).toBe(404);
    expect((await call('POST', `/v1/automations/${a.id}/login`, {})).statusCode).toBe(204);
    expect(jobs).toEqual([{ kind: 'login', userId: me, automationId: a.id }]);
    expect((await call('PATCH', `/v1/automations/${a.id}`, { version: 0, state: 'on' })).statusCode).toBe(200);
    expect(await h.t.db.select().from(loginBlocks).where(eq(loginBlocks.userId, me))).toEqual([]);
  });

  it('켜진 것은 예약과 합쳐 10개, 주기는 하루 합쳐 20번까지다', async () => {
    const { me, make } = await setup(h);
    await make({ type: 'cycle', every: 'hours', hours: 2 });
    await expect(make({ type: 'cycle', every: 'hours', hours: 2 })).rejects.toMatchObject({ code: 'limit' });
    for (let i = 0; i < 9; i += 1) await make({ type: 'mail', from: [] });
    await expect(make({ type: 'mail', from: [] })).rejects.toMatchObject({ code: 'limit' });
    await expect(createSchedule(h.t.db, h.redis, { userId: me, kind: 'reminder', madeBy: 'user', title: '약', instruction: '약', rule: { every: 'daily', time: '09:00' } }, new Date(h.clock.now))).rejects.toMatchObject({ code: 'limit' });
  });
});
