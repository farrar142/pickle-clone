import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { calls, usageTickets, users } from '@pickle/db';
import { claimSkipNotice, ensureUsage, isGone, releaseAccount, suspendAccount, usageStanding } from '@pickle/events';
import { MemoryStore } from '@pickle/storage';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

describe('계정 정지', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ accountDeletion: true }, { deletionLedger: new MemoryStore() });
  });
  afterAll(() => h.close());

  it('정지하면 상태 읽기·삭제 밖의 API 가 막히고, 풀면 같은 세션이 다시 된다', async () => {
    const s = await newSession(h);
    const [user] = await h.t.db.select({ id: users.id }).from(users);
    const id = user!.id;
    const get = (url: string) => h.app.inject({ method: 'GET', url, headers: bearer(s) });
    await h.t.db.insert(calls).values({ userId: id, kind: 'user', status: 'active' });
    expect(await suspendAccount(h.t.db, h.redis, id, '운영 규칙 위반')).toBe(true);
    // 붙어 있는 통화는 세션을 끊어도 남으므로 닫는다.
    expect((await h.t.db.select({ status: calls.status }).from(calls))[0]!.status).toBe('ended');

    const me = await get('/v1/me');
    expect(me.statusCode).toBe(403);
    expect(me.json().error.code).toBe('account_suspended');
    expect((await get('/v1/ws')).statusCode).toBe(403);
    expect((await get('/v1/account/suspension')).json()).toEqual({ suspended: true, reason: '운영 규칙 위반', accountDeletion: true });
    expect((await get('/v1/me/deletion')).statusCode).toBe(200);

    await h.t.db.insert(usageTickets).values({ userId: id, reason: 'friends' });
    await h.t.db.update(users).set({ ticketAuto: true }).where(eq(users.id, id));
    expect(await isGone(h.t.db, id)).toBe(true);
    expect(await usageStanding(h.t.db, id)).toBe('over');
    expect(await ensureUsage(h.t.db, h.redis, id)).toBe(false);
    expect((await h.t.db.select().from(usageTickets))[0]!.usedAt).toBeNull();
    expect(await claimSkipNotice(h.t.db, id)).toBe(false);

    await releaseAccount(h.t.db, id);
    expect((await get('/v1/me')).statusCode).toBe(200);
    expect(await isGone(h.t.db, id)).toBe(false);
  });
});
