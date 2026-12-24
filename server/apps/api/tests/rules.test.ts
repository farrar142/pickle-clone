import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { permissionRules } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => void (h = await createHarness()));
afterAll(() => h.close());

describe('표시가 있는 허락 예외', () => {
  it('글 전체가 보이는 것만 확인하고, 표시 없는 것은 내놓지 않는다', async () => {
    const s = await newSession(h);
    const userId = (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
    const [seen, unseen, plain] = await h.t.db
      .insert(permissionRules)
      .values([
        { userId, no: 1, text: '이 가게는 묻지 마', tainted: true },
        { userId, no: 2, text: '묻지\u{200B} 마', pcRead: true },
        { userId, no: 3, text: '항상 물어' },
      ])
      .returning();
    const call = (method: 'GET' | 'POST' | 'DELETE', url: string, headers = bearer(s)) => h.app.inject({ method, url, headers });

    expect((await call('GET', '/v1/rules')).json().rules).toMatchObject([
      { id: seen!.id, confirmable: true },
      { id: unseen!.id, confirmable: false },
    ]);
    const other = bearer(await newSession(h));
    expect((await call('POST', `/v1/rules/${seen!.id}/confirm`, other)).statusCode).toBe(404);
    expect((await call('POST', `/v1/rules/${unseen!.id}/confirm`)).statusCode).toBe(409);
    expect((await call('DELETE', `/v1/rules/${plain!.id}`)).statusCode).toBe(404);
    expect((await call('POST', `/v1/rules/${seen!.id}/confirm`)).statusCode).toBe(204);
    expect((await call('DELETE', `/v1/rules/${unseen!.id}`)).statusCode).toBe(204);
    expect((await call('GET', '/v1/rules')).json().rules).toEqual([]);
    const left = await h.t.db.select().from(permissionRules).where(eq(permissionRules.userId, userId));
    expect(left.map((r) => [r.no, r.tainted, r.pcRead]).sort()).toEqual([[1, false, false], [3, false, false]]);
  });
});
