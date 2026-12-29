import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consumeInvite, events, invites, messages, users, vaultItems, permissionRequests, tasks } from '../src/index.js';
import { createTestDb, type TestDb } from '../src/testing.js';

// pg 오류 코드를 꺼낸다(drizzle 이 원인을 cause 에 싸 둔다).
async function pgCode(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code;
  }
  return undefined;
}

describe('제약', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.drop();
  });

  const newUser = async () => (await t.db.insert(users).values({}).returning())[0]!;

  it('messages: unique(user_id, client_id)', async () => {
    const a = await newUser();
    const b = await newUser();
    const row = (userId: string, clientId: string) => ({ userId, clientId, role: 'user', kind: 'text', body: {} });
    await t.db.insert(messages).values(row(a.id, 'c1'));
    expect(await pgCode(t.db.insert(messages).values(row(a.id, 'c1')))).toBe('23505');
    // 다른 사용자는 같은 clientId 를 쓸 수 있고, 피클 말풍선(clientId 없음)은 여러 개다.
    await t.db.insert(messages).values(row(b.id, 'c1'));
    const pickle = { userId: a.id, role: 'pickle', kind: 'text', body: {} };
    await t.db.insert(messages).values([pickle, pickle]);
  });

  it('messages: role 은 user|pickle 만', async () => {
    const a = await newUser();
    const bad = t.db.insert(messages).values({ userId: a.id, role: 'robot', kind: 'text', body: {} });
    expect(await pgCode(bad)).toBe('23514');
  });

  it('events: 기본키 (user_id, seq)', async () => {
    const a = await newUser();
    const row = { userId: a.id, seq: 1, type: 'x', payload: {} };
    await t.db.insert(events).values(row);
    expect(await pgCode(t.db.insert(events).values(row))).toBe('23505');
    await t.db.insert(events).values({ ...row, seq: 2 });
  });

  it('invites: 동시에 소모해도 하나만 성공한다', async () => {
    const [inv] = await t.db.insert(invites).values({ codeHash: 'h-concurrent' }).returning();
    const people = await Promise.all(Array.from({ length: 6 }, newUser));
    const results = await Promise.all(people.map((u) => consumeInvite(t.db, inv!.id, u.id)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const [after] = await t.db.select().from(invites);
    const winner = people[results.indexOf(true)]!;
    expect(after!.usedBy).toBe(winner.id);
    expect(after!.usedAt).toBeInstanceOf(Date);
  });

  it('invites: 이미 쓴 코드는 다시 못 쓴다', async () => {
    const [inv] = await t.db.insert(invites).values({ codeHash: 'h-once' }).returning();
    const [u1, u2] = [await newUser(), await newUser()];
    expect(await consumeInvite(t.db, inv!.id, u1.id)).toBe(true);
    expect(await consumeInvite(t.db, inv!.id, u2.id)).toBe(false);
  });

  it('invites: 소모 표시는 used_by·used_at 이 함께만', async () => {
    const u = await newUser();
    const bad = t.db.insert(invites).values({ codeHash: 'h-half', usedBy: u.id });
    expect(await pgCode(bad)).toBe('23514');
  });

  it('vault_items: 로그인은 (사용자, 사이트, 아이디)가 하나, 다른 종류는 겹쳐도 된다', async () => {
    const u = await newUser();
    const row = { userId: u.id, keyId: 'k', kind: 'login', site: 'shop.example', username: 'fake-user', record: {} };
    await t.db.insert(vaultItems).values(row);
    expect(await pgCode(t.db.insert(vaultItems).values(row))).toBe('23505');
    await t.db.insert(vaultItems).values([{ ...row, kind: 'secret' }, { ...row, kind: 'secret' }]);
  });

  it("takeover 는 kind='takeover' 인 행에만, 그리고 반드시 있다", async () => {
    const [u] = await t.db.insert(users).values({}).returning();
    const [k] = await t.db.insert(tasks).values({ userId: u!.id, title: '예약' }).returning();
    const row = { userId: u!.id, taskId: k!.id, callId: 'c', emoji: 'e', title: 't', rows: [], options: [], holdUntil: new Date() };
    const takeover = { host: 'shop.example', reason: '캡차', openedAt: null, capAt: new Date().toISOString(), session: 0, result: null };
    expect(await pgCode(t.db.insert(permissionRequests).values({ ...row, kind: 'takeover' }))).toBe('23514');
    expect(await pgCode(t.db.insert(permissionRequests).values({ ...row, takeover }))).toBe('23514');
    await t.db.insert(permissionRequests).values({ ...row, kind: 'takeover', takeover });
  });


  it('명세 15: 전화 번호 출처 phonebook 과 새 카드 종류를 받는다', async () => {
    const a = await newUser();
    await t.pool.query(`INSERT INTO phone_calls (user_id, label, purpose, status, number_source) VALUES ($1, '민수', '약속', 'completed', 'phonebook')`, [a.id]);
    for (const kind of ['calendar_change', 'calendar_delete']) await t.pool.query(`INSERT INTO pending_actions (user_id, kind, payload) VALUES ($1, $2, '{}')`, [a.id, kind]);
  });
});
