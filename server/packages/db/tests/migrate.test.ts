import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, permissionRules, runMigrations, schedules } from '../src/index.js';
import { migrationsFolder } from '../src/migrate.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const TABLES = [
  'users', 'auth_identities', 'invites', 'auth_flows', 'auth_tickets', 'devices', 'sessions',
  'pickles', 'messages', 'tasks', 'task_steps', 'cards', 'artifacts', 'events',
  'permission_rules', 'permission_requests',
  'vault_keys', 'vault_items', 'vault_card_sites', 'vault_one_time', 'vault_login_states',
  'contacts', 'blocks', 'peer_errands', 'peer_messages', 'peer_questions', 'peer_proposals', 'peer_usage', 'facts', 'never_items', 'connect_flows', 'connections', 'sync_jobs', 'memories', 'pending_actions', 'schedules', 'schedule_runs', 'automations', 'automation_events', 'held_notices', 'automation_usage', 'login_blocks', 'explore_cards', 'calls', 'phone_calls', 'phone_lines', 'phone_questions', 'phone_usage', 'phone_blocks', 'phone_inbound', 'phone_inbound_lines', 'user_phone', 'pcs', 'pc_pairings', 'pc_commands', 'password_credentials', 'auth_codes', 'trusted_devices', 'recovery_codes', 'checkpoint_migrations', 'checkpoints', 'checkpoint_blobs', 'checkpoint_writes',
  'upload_reservations', 'phonebook_entries', 'phonebook_syncs', 'phonebook_deleted', 'calendar_devices', 'device_requests',
  'contact_groups', 'contact_group_members', 'reports', 'account_deletions',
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

  // 다음 판의 마이그레이션이 지울 열. 배포 중에는 이 판의 코드가 그 스키마에서 돈다.
  it('쓰지 않는 pc_read 열이 없어도 그 표를 읽고 쓴다', async () => {
    await t.pool.query(['messages', 'permission_rules', 'schedules'].map((name) => `ALTER TABLE ${name} DROP COLUMN pc_read;`).join(''));
    const { rows } = await t.pool.query(`INSERT INTO users DEFAULT VALUES RETURNING id`);
    const userId = rows[0].id as string;
    await t.db.insert(messages).values({ userId, role: 'user', kind: 'text', body: {} }).returning();
    await t.db.insert(permissionRules).values({ userId, no: 1, text: '예외' }).returning();
    await t.db.insert(schedules).values({ userId, kind: 'task', madeBy: 'user', title: '예약', rule: {} }).returning();
    for (const table of [messages, permissionRules, schedules]) expect(await t.db.select().from(table)).toHaveLength(1);
  });
});

describe('0045 상태에서 올리기', () => {
  it('생년월일이 있고 사용 국가가 빈 계정은 저장한 시간대로 채운다', async () => {
    const t = await createTestDb({ migrate: false });
    const old = await mkdtemp(join(tmpdir(), 'drizzle-0045-'));
    try {
      await cp(migrationsFolder, old, { recursive: true });
      const journal = join(old, 'meta', '_journal.json');
      const j = JSON.parse(await readFile(journal, 'utf8')) as { entries: Array<{ idx: number }> };
      await writeFile(journal, JSON.stringify({ ...j, entries: j.entries.filter((e) => e.idx <= 45) }));
      await migrate(t.db, { migrationsFolder: old });
      await t.pool.query(`INSERT INTO users (name, birth_date, country, timezone) VALUES
        ('kr', '2000-01-01', NULL, 'Asia/Seoul'), ('jp', '2000-01-01', NULL, 'Asia/Tokyo'),
        ('fr', '2000-01-01', NULL, 'Europe/Paris'), ('us', '2000-01-01', 'US', 'Asia/Seoul'), ('new', NULL, NULL, 'Asia/Seoul')`);
      await runMigrations(t.db);
      const { rows } = await t.pool.query(`SELECT name, country FROM users ORDER BY name`);
      expect(rows.map((r) => [r.name, r.country])).toEqual([['fr', null], ['jp', 'JP'], ['kr', 'KR'], ['new', null], ['us', 'US']]);
    } finally {
      await rm(old, { recursive: true, force: true });
      await t.drop();
    }
  });
});

describe('0009 상태에서 올리기', () => {
  it('허락 요청이 있는 DB 에 0010 이 걸린다', async () => {
    const t = await createTestDb({ migrate: false });
    const old = await mkdtemp(join(tmpdir(), 'drizzle-0009-'));
    try {
      await cp(migrationsFolder, old, { recursive: true });
      const journal = join(old, 'meta', '_journal.json');
      const j = JSON.parse(await readFile(journal, 'utf8')) as { entries: Array<{ idx: number }> };
      await writeFile(journal, JSON.stringify({ ...j, entries: j.entries.filter((e) => e.idx <= 9) }));
      await migrate(t.db, { migrationsFolder: old });
      await t.pool.query(`
        WITH u AS (INSERT INTO users DEFAULT VALUES RETURNING id), k AS (INSERT INTO tasks (user_id, title) SELECT id, 't' FROM u RETURNING id, user_id)
        INSERT INTO permission_requests (user_id, task_id, call_id, emoji, title, rows, options, hold_until) SELECT user_id, id, 'c', 'e', 't', '[]', '[]', now() FROM k`);
      await runMigrations(t.db);
      const { rows } = await t.pool.query(`SELECT kind, takeover FROM permission_requests`);
      expect(rows).toEqual([{ kind: 'permission', takeover: null }]);
    } finally {
      await rm(old, { recursive: true, force: true });
      await t.drop();
    }
  });
});

describe('0010 상태에서 올리기', () => {
  it('카드의 주인을 작업에서 채운다', async () => {
    const t = await createTestDb({ migrate: false });
    const old = await mkdtemp(join(tmpdir(), 'drizzle-0010-'));
    try {
      await cp(migrationsFolder, old, { recursive: true });
      const journal = join(old, 'meta', '_journal.json');
      const j = JSON.parse(await readFile(journal, 'utf8')) as { entries: Array<{ idx: number }> };
      await writeFile(journal, JSON.stringify({ ...j, entries: j.entries.filter((e) => e.idx <= 10) }));
      await migrate(t.db, { migrationsFolder: old });
      await t.pool.query(`
        WITH u AS (INSERT INTO users DEFAULT VALUES RETURNING id), k AS (INSERT INTO tasks (user_id, title) SELECT id, 't' FROM u RETURNING id)
        INSERT INTO cards (task_id, bundle_ref, state) SELECT id, 'task-card@4', '{}' FROM k`);
      await runMigrations(t.db);
      const { rows } = await t.pool.query(`SELECT c.user_id = k.user_id AS same FROM cards c JOIN tasks k ON k.id = c.task_id`);
      expect(rows).toEqual([{ same: true }]);
    } finally {
      await rm(old, { recursive: true, force: true });
      await t.drop();
    }
  });
});

describe('0041 상태에서 올리기', () => {
  it('걸어 온 전화에서 다시 걸지 말라고 한 번호는 차단 목록으로 간다', async () => {
    const t = await createTestDb({ migrate: false });
    const old = await mkdtemp(join(tmpdir(), 'drizzle-0041-'));
    try {
      await cp(migrationsFolder, old, { recursive: true });
      const journal = join(old, 'meta', '_journal.json');
      const j = JSON.parse(await readFile(journal, 'utf8')) as { entries: Array<{ idx: number }> };
      await writeFile(journal, JSON.stringify({ ...j, entries: j.entries.filter((e) => e.idx <= 41) }));
      await migrate(t.db, { migrationsFolder: old });
      await t.pool.query(`
        WITH i AS (INSERT INTO phone_inbound (sip_call_id, started_at, refused) VALUES ('a', now(), true), ('b', now(), false), ('c', now(), true) RETURNING id, sip_call_id)
        INSERT INTO phone_usage (call_id, number_hash, direction, period_start, reserved_minutes)
        SELECT id, CASE sip_call_id WHEN 'b' THEN 'ok' ELSE 'refused' END, 'inbound', now(), 1 FROM i`);
      await runMigrations(t.db);
      const { rows } = await t.pool.query(`SELECT number_hash, evidence FROM phone_blocks`);
      expect(rows).toEqual([{ number_hash: 'refused', evidence: null }]);
    } finally {
      await rm(old, { recursive: true, force: true });
      await t.drop();
    }
  });
});
