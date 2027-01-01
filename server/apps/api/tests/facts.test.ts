import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { facts, users } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

describe('피클이 아는 것', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  const setup = async () => {
    const s = await newSession(h);
    const me = (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
    const [f] = await h.t.db.insert(facts).values({ userId: me, text: '클라이밍을 해', category: 'hobby', minLevel: 'acquaintance' }).returning();
    const call = (method: 'GET' | 'PATCH' | 'DELETE', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
    const version = async () => (await h.t.db.select({ v: users.shareVersion }).from(users).where(eq(users.id, me)))[0]!.v;
    return { call, id: f!.id, version };
  };

  it('보고 고치고 지운다. 바뀔 때마다 공유 판이 오른다', async () => {
    const { call, id, version } = await setup();
    expect((await call('GET', '/v1/facts')).json()).toEqual({ facts: [{ id, text: '클라이밍을 해', category: 'hobby', minLevel: 'acquaintance' }] });
    expect((await call('PATCH', `/v1/facts/${id}`, { minLevel: 'close', text: '볼더링을 해' })).json()).toMatchObject({ text: '볼더링을 해', minLevel: 'close' });
    expect(await version()).toBe(1);
    expect((await call('DELETE', `/v1/facts/${id}`)).statusCode).toBe(204);
    expect(await version()).toBe(2);
    expect((await call('GET', '/v1/facts')).json()).toEqual({ facts: [] });
  });

  it('민감한 분류는 전부 공유 아래로 내리지 못한다. 분류를 바꾸면 그 분류의 처음 값이다', async () => {
    const { call, id } = await setup();
    expect((await call('PATCH', `/v1/facts/${id}`, { category: 'health' })).json()).toMatchObject({ category: 'health', minLevel: 'all' });
    expect((await call('PATCH', `/v1/facts/${id}`, { minLevel: 'close' })).statusCode).toBe(400);
    expect((await call('PATCH', `/v1/facts/${id}`, { category: 'place' })).json()).toMatchObject({ category: 'place', minLevel: 'all' });
    expect((await call('PATCH', `/v1/facts/${id}`, { text: '비밀번호 1234' })).statusCode).toBe(400);
    expect((await call('PATCH', `/v1/facts/${id}`, { category: 'x' })).statusCode).toBe(400);
  });

  it('남의 것은 404 이고 로그인해야 한다', async () => {
    const { id } = await setup();
    const other = await setup();
    expect((await other.call('PATCH', `/v1/facts/${id}`, { minLevel: 'close' })).statusCode).toBe(404);
    expect((await other.call('DELETE', `/v1/facts/${id}`)).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: '/v1/facts' })).statusCode).toBe(401);
  });

  it('고른 값이라고 하지 않으면 그 분류의 처음 값보다 넓히지 않는다', async () => {
    const { call, id } = await setup();
    expect((await call('PATCH', `/v1/facts/${id}`, { category: 'place', minLevel: 'close' })).json()).toMatchObject({ minLevel: 'all' });
    expect((await call('PATCH', `/v1/facts/${id}`, { category: 'hobby' })).json()).toMatchObject({ minLevel: 'acquaintance' });
    expect((await call('PATCH', `/v1/facts/${id}`, { category: 'general', minLevel: 'acquaintance', chosen: true })).json()).toMatchObject({ minLevel: 'acquaintance' });
  });
});
