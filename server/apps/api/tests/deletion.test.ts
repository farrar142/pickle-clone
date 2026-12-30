/** 계정 삭제 접수(명세 16 §7). 지우는 일 자체는 worker 시험이 본다. */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { accountDeletions, invites, pickles, schedules, tasks, users } from '@pickle/db';
import { MemoryStore } from '@pickle/storage';
import { bearer, createHarness, appPair, login, newSession, type Harness } from './helpers.js';

const ledger = new MemoryStore();
let h: Harness;
let off: Harness;

beforeAll(async () => {
  h = await createHarness({ accountDeletion: true }, { deletionLedger: ledger });
  off = await createHarness();
});
afterAll(async () => {
  await h.close();
  await off.close();
});

type Signed = Awaited<ReturnType<typeof newSession>>;

async function withPickle(x: Harness, name = '콩이'): Promise<Signed> {
  const s = await newSession(x);
  await x.t.db.insert(pickles).values({ userId: s.user.id, name });
  return s;
}
const me = (x: Harness, s: Signed) => x.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) });
const remove = (x: Harness, s: Signed, pickleName?: string) => x.app.inject({ method: 'DELETE', url: '/v1/me', headers: bearer(s), payload: pickleName === undefined ? {} : { pickleName } });
const refresh = (s: Signed) => h.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: s.refreshToken } });
const code = (r: { json(): unknown }) => (r.json() as { error: { code: string } }).error.code;

describe('계정 삭제 접수', () => {
  it('꺼 둔 서버에는 길이 없고 앱에 알리지 않는다', async () => {
    const s = await withPickle(off);
    expect((await remove(off, s, '콩이')).statusCode).toBe(404);
    expect((await me(off, s)).json()).toMatchObject({ accountDeletion: false });
    expect((await me(h, await withPickle(h))).json()).toMatchObject({ accountDeletion: true });
  });

  it('5분 안의 로그인과 피클 이름이 없으면 거절한다', async () => {
    const s = await withPickle(h);
    expect([(await remove(h, s, '다른 이름')).statusCode, code(await remove(h, s))]).toEqual([400, 'pickle_name_mismatch']);
    await h.redis.del(`pickle:fresh-login:${(await h.t.db.query.sessions.findFirst({ where: (t, { eq: is }) => is(t.userId, s.user.id) }))!.id}`);
    const stale = await remove(h, s, '콩이');
    expect([stale.statusCode, code(stale)]).toEqual([403, 'reauth_required']);
    expect((await h.t.db.select().from(users).where(eq(users.id, s.user.id)))[0]!.deletingAt).toBeNull();
  });

  it('접수하면 지우는 중이 되고 작업·예약이 멈추고 장부가 남는다', async () => {
    const s = await withPickle(h);
    const [task] = await h.t.db.insert(tasks).values({ userId: s.user.id, title: 't', status: 'running' }).returning();
    const [schedule] = await h.t.db.insert(schedules).values({ userId: s.user.id, kind: 'task', madeBy: 'user', title: 's', rule: { kind: 'daily', time: '09:00' } as never, nextAt: new Date(h.clock.now + 1000) }).returning();
    expect((await h.app.inject({ method: 'GET', url: '/v1/me/deletion', headers: bearer(s) })).json()).toMatchObject({ pickleName: '콩이', tasks: 1, schedules: 1, calls: 0, connections: [] });

    expect((await remove(h, s, ' 콩이 ')).statusCode).toBe(202);
    const [u] = await h.t.db.select().from(users).where(eq(users.id, s.user.id));
    expect(u!.deletingAt?.getTime()).toBe(h.clock.now);
    expect((await h.t.db.select().from(tasks).where(eq(tasks.id, task!.id)))[0]!.cancelRequestedAt).not.toBeNull();
    expect((await h.t.db.select().from(schedules).where(eq(schedules.id, schedule!.id)))[0]).toMatchObject({ state: 'ended', nextAt: null });
    const [row] = await h.t.db.select().from(accountDeletions).where(eq(accountDeletions.userId, s.user.id));
    expect(row!.sessionIds).toHaveLength(1);
    expect(JSON.parse(new TextDecoder().decode((await ledger.get(`deletions/${s.user.id}.json`))!))).toMatchObject({ userId: s.user.id, sessionIds: row!.sessionIds });
  });

  it('바깥 장부는 커밋한 행에서 쓰고, 못 써도 접수한다', async () => {
    const s = await withPickle(h);
    const committed: boolean[] = [];
    const put = vi.spyOn(ledger, 'put').mockImplementationOnce(async (key, data, type) => {
      committed.push((await h.t.db.select().from(accountDeletions).where(eq(accountDeletions.userId, s.user.id))).length === 1);
      ledger.objects.set(key, { data, contentType: type });
      throw new Error('lost');
    });
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect((await remove(h, s, '콩이')).statusCode).toBe(202);
    expect(committed).toEqual([true]);
    expect((await h.t.db.select().from(users).where(eq(users.id, s.user.id)))[0]!.deletingAt).not.toBeNull();
    put.mockRestore();
  });

  it('접수하면 안 쓴 초대를 끊고, 지우는 중인 ID 는 연락처에 넣지 못한다', async () => {
    const s = await withPickle(h);
    const friend = await withPickle(h);
    await h.t.db.update(pickles).set({ contactId: `gone${h.clock.now}` }).where(eq(pickles.userId, s.user.id));
    const [invite] = await h.t.db.insert(invites).values({ codeHash: `del-invite-${s.user.id}`, inviterUserId: s.user.id }).returning();
    const post = (url: string) => h.app.inject({ method: 'POST', url, headers: bearer(friend), payload: { contactId: `gone${h.clock.now}` } });
    expect((await post('/v1/contacts/lookup')).statusCode).toBe(200);
    expect((await remove(h, s, '콩이')).statusCode).toBe(202);
    expect((await h.t.db.select().from(invites).where(eq(invites.id, invite!.id)))[0]!.revokedAt).not.toBeNull();
    for (const url of ['/v1/contacts/lookup', '/v1/contacts']) expect((await post(url)).statusCode).toBe(404);
  });

  it('다른 기기의 토큰은 행을 지운 뒤에도 account_deleted 를 받는다', async () => {
    const s = await withPickle(h);
    expect((await remove(h, s, '콩이')).statusCode).toBe(202);
    for (const gone of [false, true]) {
      if (gone) await h.t.db.delete(users).where(eq(users.id, s.user.id));
      const api = await me(h, s);
      expect([api.statusCode, code(api)]).toEqual([401, 'account_deleted']);
      const again = await refresh(s);
      expect([again.statusCode, code(again)]).toEqual([401, 'account_deleted']);
    }
  });

  it('지우는 동안 같은 계정으로 다시 로그인하면 account_deleting', async () => {
    const pair = appPair();
    const invite = await (await import('./helpers.js')).newInvite(h);
    const sub = `del-${h.clock.now}`;
    const redeem = async (ticket: string) => h.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: { ticket, appVerifier: pair.verifier, device: { id: crypto.randomUUID(), model: 'Pixel', appVersion: '1.0' } } });
    const first = await redeem((await login(h, { challenge: pair.challenge, sub, inviteToken: invite.token })).ticket!);
    expect((await remove(h, first.json() as Signed)).statusCode).toBe(202);
    const second = await redeem((await login(h, { challenge: pair.challenge, sub })).ticket!);
    expect([second.statusCode, code(second)]).toEqual([409, 'account_deleting']);
  });
});
