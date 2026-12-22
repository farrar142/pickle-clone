import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/index.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const TABLES = [
  'users', 'auth_identities', 'invites', 'auth_flows', 'auth_tickets', 'devices', 'sessions',
  'pickles', 'messages', 'tasks', 'task_steps', 'cards', 'artifacts', 'events',
  'permission_rules', 'permission_requests',
  'vault_keys', 'vault_items', 'vault_card_sites', 'vault_one_time', 'vault_login_states',
];

describe('마이그레이션', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb({ migrate: false });
  });
  afterAll(async () => {
    await t.drop();
  });

  const state = async () => {
    const tables = await t.pool.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`,
    );
    const applied = await t.pool.query(`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`);
    return { tables: tables.rows.map((r) => r.table_name), applied: applied.rows[0].n };
  };

  it('빈 DB 에 적용되고 다시 적용해도 변화 없다', async () => {
    await runMigrations(t.db);
    const first = await state();
    expect(first.tables).toEqual([...TABLES].sort());
    await runMigrations(t.db);
    expect(await state()).toEqual(first);
  });
});
