// 기억 `/v1/memories`(명세 06 §11): 보기·맞아요·삭제·모두 삭제.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memories, users } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

describe('기억 API', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it('만료·삭제를 뺀 내 것만 보이고, 지우면 글을 비워 해시만 남긴다', async () => {
    const make = async () => {
      const s = await newSession(h);
      const id = (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
      const call = (method: 'GET' | 'POST' | 'DELETE', url: string) => h.app.inject({ method, url, headers: bearer(s) });
      return { id, call };
    };
    const me = await make();
    const other = await make();
    const row = { userId: me.id, source: 'gmail', observedAt: new Date(h.clock.now) };
    const [a, b] = await h.t.db
      .insert(memories)
      .values([
        { ...row, kind: 'person', text: '하늘님', textHash: 'a' },
        { ...row, kind: 'work', text: '견적 일', textHash: 'b', observedAt: new Date(h.clock.now - 1000) },
        { ...row, kind: 'upcoming', text: '지난 일', textHash: 'c', expiresAt: new Date(h.clock.now - 1) },
      ])
      .returning({ id: memories.id });

    expect((await me.call('GET', '/v1/memories')).json().memories).toEqual([
      { id: a!.id, kind: 'person', text: '하늘님', source: 'gmail', observedAt: row.observedAt.toISOString(), confirmed: false },
      { id: b!.id, kind: 'work', text: '견적 일', source: 'gmail', observedAt: expect.any(String), confirmed: false },
    ]);
    expect((await other.call('GET', '/v1/memories')).json().memories).toEqual([]);
    expect((await other.call('POST', `/v1/memories/${a!.id}/confirm`)).statusCode).toBe(404);
    expect((await other.call('DELETE', `/v1/memories/${a!.id}`)).statusCode).toBe(404);
    expect((await me.call('DELETE', '/v1/memories/x')).statusCode).toBe(404);

    expect((await me.call('POST', `/v1/memories/${a!.id}/confirm`)).statusCode).toBe(204);
    expect((await me.call('GET', '/v1/memories')).json().memories[0].confirmed).toBe(true);
    const version = async () => (await h.t.db.select({ v: users.shareVersion }).from(users).where(eq(users.id, me.id)))[0]!.v;
    const before = await version();
    expect((await me.call('DELETE', `/v1/memories/${a!.id}`)).statusCode).toBe(204);
    expect(await version()).toBeGreaterThan(before);
    expect((await h.t.db.select().from(memories).where(eq(memories.id, a!.id)))[0]).toMatchObject({ text: '', textHash: 'a', confirmedAt: null });
    await h.t.db.insert(memories).values({ ...row, kind: 'upcoming', text: '치과', textHash: 'e', expiresAt: new Date('2099-12-31T00:00:00Z') });
    expect((await me.call('GET', '/v1/memories')).json().memories).toContainEqual(expect.objectContaining({ text: '치과', date: '2099-12-24' }));
    expect((await me.call('DELETE', '/v1/memories')).statusCode).toBe(204);
    expect((await me.call('GET', '/v1/memories')).json().memories).toEqual([]);
  });
});
