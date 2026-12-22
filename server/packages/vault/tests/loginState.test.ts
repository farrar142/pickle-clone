import { createTestDb, type TestDb } from '@pickle/db/testing';
import { runMigrations, users } from '@pickle/db';
import { MemoryStore } from '@pickle/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbLoginStateRows, NodeLoginStateStore, type LoginState, type LoginStateRow, type LoginStateRows } from '../src/index.js';
import { FakeSecretVault, fakeRecord } from '../src/testing/index.js';

const state: LoginState = {
  cookies: [{ name: 'sid', value: 'fake-session-cookie-not-real', domain: 'shop.example', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' }],
  origins: [],
};

function memoryRows(): LoginStateRows {
  const rows = new Map<string, LoginStateRow>();
  const key = (userId: string, domain: string) => `${userId}\n${domain}`;
  return {
    get: async (userId, domain) => rows.get(key(userId, domain)) ?? null,
    async put(row) {
      const before = rows.get(key(row.userId, row.domain))?.objectKey ?? null;
      rows.set(key(row.userId, row.domain), row);
      return before;
    },
    domains: async (userId) => [...rows.values()].filter((r) => r.userId === userId).map((r) => r.domain),
    users: async () => [...new Set([...rows.values()].map((r) => r.userId))],
    async remove(userId, domain) {
      const gone = [...rows.values()].filter((r) => r.userId === userId && (domain === undefined || r.domain === domain));
      for (const r of gone) rows.delete(key(r.userId, r.domain));
      return gone.map((r) => r.objectKey);
    },
  };
}

describe('NodeLoginStateStore', () => {
  const setup = () => {
    const objects = new MemoryStore();
    const vault = new FakeSecretVault();
    const rows = memoryRows();
    return { objects, vault, rows, store: new NodeLoginStateStore({ rows, objects, vault }) };
  };
  const mine = { userId: 'u1', keyId: 'k1', domain: 'shop.example', state, context: '' };

  it('한도를 넘겨 놓아 준 저장은 늦게 풀려도 전에 저장한 것을 덮지 않고, 멈춘 자리를 알린다', async () => {
    const { objects, store } = setup();
    await store.save(mine);
    const before = [...objects.objects.keys()];
    const late = new AbortController();
    const steps: string[] = [];
    const put = objects.put.bind(objects);
    objects.put = async (...args) => {
      await put(...args);
      late.abort();
    };
    await expect(store.save({ ...mine, state: { cookies: [], origins: [] }, signal: late.signal, onStep: (at) => steps.push(at) })).rejects.toThrow();
    expect(steps).toEqual(['vault_store', 'object_put']);
    expect([...objects.objects.keys()]).toEqual(before);
    expect(await store.load(mine)).toEqual(state);
  });

  it('암호문만 두고 되살린다. 다시 저장하면 옛 객체를 지운다', async () => {
    const { objects, vault, store } = setup();
    await store.save(mine);
    await store.save(mine);
    expect(objects.objects.size).toBe(1);
    const [stored] = [...objects.objects.values()];
    expect(Buffer.from(stored!.data).includes('fake-session-cookie-not-real')).toBe(false);
    expect(await store.load(mine)).toEqual(state);
    expect(vault.calls.at(-1)).toMatchObject({ method: 'release', args: { origin: 'https://shop.example', field: 'value' } });
    expect(await store.load({ ...mine, userId: 'u2' })).toBeNull();
  });

  it('접근이 꺼지면 delegation_absent, 다른 도메인의 암호문은 열지 않는다', async () => {
    const { objects, vault, rows, store } = setup();
    await store.save(mine);
    vault.off.add('u1');
    await expect(store.load(mine)).rejects.toMatchObject({ code: 'delegation_absent' });
    vault.off.clear();
    const row = (await rows.get('u1', 'shop.example'))!;
    await rows.put({ ...row, domain: 'other.example' });
    await expect(store.load({ ...mine, domain: 'other.example' })).rejects.toMatchObject({ code: 'record_invalid' });
    await store.delete({ userId: 'u1' });
    expect([await store.domains('u1'), objects.objects.size]).toEqual([[], 0]);
  });
});

describe.runIf(process.env.TEST_DATABASE_URL)('vault_login_states 표', () => {
  let db: TestDb;
  let userId: string;

  beforeAll(async () => {
    db = await createTestDb({ migrate: false });
    await runMigrations(db.db);
    const [user] = await db.db.insert(users).values({ name: 'fake' }).returning();
    userId = user!.id;
  });
  afterAll(() => db?.drop());

  it('덮어쓰면 옛 객체 이름을 주고, 도메인 하나 또는 전부를 지운다', async () => {
    const rows = dbLoginStateRows(db.db);
    const row = { userId, domain: 'b.example', keyRecord: fakeRecord({ id: 'r1', userId, keyId: 'k1' }), objectKey: 'o1' };
    expect(await rows.put(row)).toBeNull();
    expect(await rows.put({ ...row, objectKey: 'o2' })).toBe('o1');
    await rows.put({ ...row, domain: 'a.example', objectKey: 'o3' });
    await rows.put({ ...row, domain: 'c.example', objectKey: 'o4' });
    expect(await rows.domains(userId)).toEqual(['a.example', 'b.example', 'c.example']);
    expect(await rows.get(userId, 'b.example')).toEqual({ ...row, objectKey: 'o2' });
    expect(await rows.remove(userId, 'b.example')).toEqual(['o2']);
    expect((await rows.remove(userId)).sort()).toEqual(['o3', 'o4']);
    expect(await rows.get(userId, 'a.example')).toBeNull();
  });
});
