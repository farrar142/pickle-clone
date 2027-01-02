import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/index.js';
import { migrationsFolder } from '../src/migrate.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const TABLES = [
  'users', 'auth_identities', 'invites', 'auth_flows', 'auth_tickets', 'devices', 'sessions',
  'pickles', 'messages', 'tasks', 'task_steps', 'cards', 'artifacts', 'events',
  'permission_rules', 'permission_requests',
  'vault_keys', 'vault_items', 'vault_card_sites', 'vault_one_time', 'vault_login_states',
  'contacts', 'friend_requests', 'dismissed_suggestions', 'usage_windows', 'usage_charges', 'usage_tickets', 'review_submissions', 'ticket_purchases', 'ticket_refund_notices', 'usage_periods', 'blocks', 'peer_errands', 'peer_messages', 'peer_questions', 'peer_proposals', 'peer_usage', 'facts', 'never_items', 'connect_flows', 'connections', 'finance_connections', 'finance_flows', 'sync_jobs', 'memories', 'pending_actions', 'schedules', 'schedule_runs', 'automations', 'automation_events', 'held_notices', 'automation_usage', 'login_blocks', 'explore_cards', 'calls', 'phone_calls', 'phone_lines', 'phone_questions', 'phone_usage', 'phone_blocks', 'phone_inbound', 'phone_inbound_lines', 'user_phone', 'pcs', 'pc_pairings', 'pc_commands', 'password_credentials', 'auth_codes', 'trusted_devices', 'recovery_codes', 'mfa_settings', 'mfa_backup_codes', 'mfa_challenges', 'passkeys', 'checkpoint_migrations', 'checkpoints', 'checkpoint_blobs', 'checkpoint_writes',
  'upload_reservations', 'phonebook_entries', 'phonebook_syncs', 'phonebook_deleted', 'calendar_devices', 'device_requests', 'connection_requests', 'phone_data_devices', 'phone_shares', 'live_activities', 'user_locations',
  'contact_groups', 'contact_group_members', 'reports', 'account_deletions', 'suggestion_seen', 'account_profiles', 'follows', 'improvement_samples', 'staff_access_logs', 'admin_sessions', 'admin_actions', 'server_limits',
  'verified_phones', 'phone_codes', 'sms_sends', 'phonebook_numbers', 'phonebook_links', 'phonebook_unlinked', 'phonebook_probes',
  'memory_sources', 'mcp_connections', 'mcp_flows', 'mcp_clients', 'mcp_user_servers', 'mcp_device_flows', 'seen_urls', 'diaries', 'partner_applications', 'partner_orders', 'signup_waitlist',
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
    const { rows } = await t.pool.query(`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'pc_read' ORDER BY 1`);
    expect(rows.map((r) => r.table_name)).toEqual(['artifacts', 'tasks']);
    await runMigrations(t.db);
    expect(await state()).toEqual(first);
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

describe('0052 상태에서 올리기', () => {
  it('옛 말·연결·기억이 있는 DB 에 0053 이 걸리고 연결은 말하지 않음이다', async () => {
    const t = await createTestDb({ migrate: false });
    const old = await mkdtemp(join(tmpdir(), 'drizzle-0052-'));
    try {
      await cp(migrationsFolder, old, { recursive: true });
      const journal = join(old, 'meta', '_journal.json');
      const j = JSON.parse(await readFile(journal, 'utf8')) as { entries: Array<{ idx: number }> };
      await writeFile(journal, JSON.stringify({ ...j, entries: j.entries.filter((e) => e.idx <= 52) }));
      await migrate(t.db, { migrationsFolder: old });
      await t.pool.query(`
        WITH u AS (INSERT INTO users DEFAULT VALUES RETURNING id),
          m AS (INSERT INTO messages (user_id, role, kind, body) SELECT id, 'user', 'text', '{"text":"옛 말"}' FROM u),
          c AS (INSERT INTO connections (user_id, provider, account_email, account_key) SELECT id, 'google', 'a@example.com', 'k' FROM u)
        INSERT INTO memories (user_id, kind, text, text_hash, source) SELECT id, 'fact', '옛 기억', 'h', 'mail' FROM u`);
      await runMigrations(t.db);
      const { rows } = await t.pool.query(`SELECT m.rewound_at, m.reply_to, c.peer_share, f.category FROM messages m, connections c, memories f`);
      expect(rows).toEqual([{ rewound_at: null, reply_to: null, peer_share: 'never', category: null }]);
    } finally {
      await rm(old, { recursive: true, force: true });
      await t.drop();
    }
  });
});

describe('0053 상태에서 올리기', () => {
  it('지운 문서는 내용을 비우고 지우지 않은 문서는 그대로다', async () => {
    const t = await createTestDb({ migrate: false });
    const old = await mkdtemp(join(tmpdir(), 'drizzle-0053-'));
    try {
      await cp(migrationsFolder, old, { recursive: true });
      const journal = join(old, 'meta', '_journal.json');
      const j = JSON.parse(await readFile(journal, 'utf8')) as { entries: Array<{ idx: number }> };
      await writeFile(journal, JSON.stringify({ ...j, entries: j.entries.filter((e) => e.idx <= 53) }));
      await migrate(t.db, { migrationsFolder: old });
      await t.pool.query(`
        WITH u AS (INSERT INTO users DEFAULT VALUES RETURNING id)
        INSERT INTO artifacts (user_id, name, mime, size, object_key, document, deleted_at)
        SELECT id, v.name, 'application/pdf', 1, '', '{"title":"t"}'::jsonb, v.deleted_at FROM u, (VALUES ('gone', now()), ('kept', NULL)) AS v(name, deleted_at)`);
      await runMigrations(t.db);
      const { rows } = await t.pool.query(`SELECT name, document FROM artifacts ORDER BY name`);
      expect(rows).toEqual([{ name: 'gone', document: null }, { name: 'kept', document: { title: 't' } }]);
    } finally {
      await rm(old, { recursive: true, force: true });
      await t.drop();
    }
  });
});

describe('0061 상태에서 올리기', () => {
  it('이미 쓰는 사용자에게 「말하지 않는 것」 기본 줄이 한 번만 들어간다', async () => {
    const t = await createTestDb({ migrate: false });
    const old = await mkdtemp(join(tmpdir(), 'drizzle-0061-'));
    try {
      await cp(migrationsFolder, old, { recursive: true });
      const journal = join(old, 'meta', '_journal.json');
      const j = JSON.parse(await readFile(journal, 'utf8')) as { entries: Array<{ idx: number }> };
      await writeFile(journal, JSON.stringify({ ...j, entries: j.entries.filter((e) => e.idx <= 61) }));
      await migrate(t.db, { migrationsFolder: old });
      await t.pool.query(`
        WITH u AS (INSERT INTO users (name, deleted_at) VALUES ('old', NULL), ('gone', now()) RETURNING id, name)
        INSERT INTO never_items (user_id, text) SELECT id, '병원' FROM u WHERE name = 'old'`);
      await runMigrations(t.db);
      const lines = async () => (await t.pool.query(`SELECT u.name, n.builtin FROM never_items n JOIN users u ON u.id = n.user_id ORDER BY n.builtin`)).rows;
      const once = [{ name: 'old', builtin: false }, { name: 'old', builtin: true }];
      expect(await lines()).toEqual(once);
      const sql = await readFile(join(migrationsFolder, '0062_never_builtin.sql'), 'utf8');
      await t.pool.query(sql.split('--> statement-breakpoint').find((s) => s.includes('INSERT INTO'))!);
      expect(await lines()).toEqual(once);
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

describe('0054 상태에서 올리기', () => {
  it('옛 피클·대기 카드가 있는 DB 에 0055 가 걸리고 모습은 비어 있다', async () => {
    const t = await createTestDb({ migrate: false });
    const old = await mkdtemp(join(tmpdir(), 'drizzle-0054-'));
    try {
      await cp(migrationsFolder, old, { recursive: true });
      const journal = join(old, 'meta', '_journal.json');
      const j = JSON.parse(await readFile(journal, 'utf8')) as { entries: Array<{ idx: number }> };
      await writeFile(journal, JSON.stringify({ ...j, entries: j.entries.filter((e) => e.idx <= 54) }));
      await migrate(t.db, { migrationsFolder: old });
      await t.pool.query(`
        WITH u AS (INSERT INTO users DEFAULT VALUES RETURNING id),
          p AS (INSERT INTO pickles (user_id, name) SELECT id, '옛 피클' FROM u)
        INSERT INTO pending_actions (user_id, kind, payload) SELECT id, 'connect', '{}' FROM u`);
      await runMigrations(t.db);
      expect((await t.pool.query(`SELECT name, look FROM pickles`)).rows).toEqual([{ name: '옛 피클', look: null }]);
      await t.pool.query(`INSERT INTO pending_actions (user_id, kind, payload) SELECT user_id, 'mcp_add', '{}' FROM pickles`);
    } finally {
      await rm(old, { recursive: true, force: true });
      await t.drop();
    }
  });
});

describe('0110 상태에서 올리기', () => {
  it('시각을 바꾼 적 없는 브리핑만 08:54 로 옮기고 다음 때를 같이 옮긴다', async () => {
    const t = await createTestDb({ migrate: false });
    const old = await mkdtemp(join(tmpdir(), 'drizzle-0110-'));
    try {
      await cp(migrationsFolder, old, { recursive: true });
      const journal = join(old, 'meta', '_journal.json');
      const j = JSON.parse(await readFile(journal, 'utf8')) as { entries: Array<{ idx: number }> };
      await writeFile(journal, JSON.stringify({ ...j, entries: j.entries.filter((e) => e.idx <= 110) }));
      await migrate(t.db, { migrationsFolder: old });
      const add = async (name: string, o: { time?: string; by?: 'user' | 'pickle'; version?: number; kind?: string; state?: 'on' | 'paused'; deleted?: boolean; saidAgo?: string; offered?: boolean } = {}) => {
        const { rows: [u] } = await t.pool.query(`INSERT INTO users (name) VALUES ($1) RETURNING id`, [name]);
        const on = (o.state ?? 'on') === 'on';
        const { rows: [s] } = await t.pool.query(
          `INSERT INTO schedules (user_id, kind, made_by, title, rule, next_at, state, version, deleted_at) VALUES ($1, $2, $3, 'b', $4, $5, $6, $7, $8) RETURNING id`,
          [u.id, o.kind ?? 'briefing', o.by ?? 'user', { every: 'daily', time: o.time ?? '07:30', include: { mail: false } }, on ? '2027-01-02T22:00:00Z' : null, o.state ?? 'on', o.version ?? 0, o.deleted ? '2027-01-01T00:00:00Z' : null],
        );
        if (o.saidAgo) {
          await t.pool.query(`INSERT INTO messages (user_id, role, kind, body, created_at) VALUES ($1, 'user', 'text', '{"text":"x"}', timestamptz '2027-01-01T00:00:00Z' - $2::interval)`, [u.id, o.saidAgo]);
          await t.pool.query(`INSERT INTO messages (user_id, client_id, role, kind, body, created_at) VALUES ($1, $2, 'pickle', 'text', '{"text":"y"}', '2027-01-01T00:00:00Z')`, [u.id, `schedule:${s.id}`]);
        }
        if (o.offered) await t.pool.query(`INSERT INTO pending_actions (user_id, kind, payload, state) VALUES ($1, 'automation_offer', '{}', 'done')`, [u.id]);
      };
      await add('기본 0730');
      await add('기본 0800', { time: '08:00' });
      await add('피클이 만든 것', { by: 'pickle', time: '08:00', saidAgo: '10 seconds' });
      await add('알림 한참 전의 말', { saidAgo: '1 hour' });
      await add('카드로 켠 0800', { time: '08:00', offered: true });
      await add('다른 시각', { time: '07:00' });
      await add('고친 적 있음', { version: 1 });
      await add('말하다 켠 것', { saidAgo: '10 seconds' });
      await add('카드에서 고른 0730', { offered: true });
      await add('지운 것', { deleted: true });
      await add('브리핑 아님', { kind: 'reminder', time: '08:00' });
      await runMigrations(t.db);
      const { rows } = await t.pool.query(`SELECT u.name, s.rule, s.next_at, s.version FROM schedules s JOIN users u ON u.id = s.user_id`);
      const by = new Map(rows.map((r) => [r.name as string, r]));
      // 07:30 → 08:54 는 84분, 08:00 → 08:54 는 54분 뒤다.
      for (const [name, at] of [['기본 0730', '23:24'], ['알림 한참 전의 말', '23:24'], ['기본 0800', '22:54'], ['피클이 만든 것', '22:54'], ['카드로 켠 0800', '22:54']] as const) {
        expect(by.get(name), name).toMatchObject({ rule: { every: 'daily', time: '08:54', include: { mail: false } }, next_at: new Date(`2027-01-02T${at}:00Z`), version: 0 });
      }
      for (const name of ['다른 시각', '고친 적 있음', '말하다 켠 것', '카드에서 고른 0730', '지운 것', '브리핑 아님']) {
        expect(by.get(name)!.rule.time, name).not.toBe('08:54');
        expect(by.get(name)!.next_at, name).toEqual(new Date('2027-01-02T22:00:00Z'));
      }
    } finally {
      await rm(old, { recursive: true, force: true });
      await t.drop();
    }
  });
});

describe('0112 상태에서 올리기', () => {
  it('허락해 둔 도구가 없는 MCP 서버는 읽기를 계속 묻고, 있는 서버는 묻지 않는다', async () => {
    const t = await createTestDb({ migrate: false });
    const old = await mkdtemp(join(tmpdir(), 'drizzle-0112-'));
    try {
      await cp(migrationsFolder, old, { recursive: true });
      const journal = join(old, 'meta', '_journal.json');
      const j = JSON.parse(await readFile(journal, 'utf8')) as { entries: Array<{ idx: number }> };
      await writeFile(journal, JSON.stringify({ ...j, entries: j.entries.filter((e) => e.idx <= 112) }));
      await migrate(t.db, { migrationsFolder: old });
      await t.pool.query(`INSERT INTO users (id) VALUES ('00000000-0000-0000-0000-000000000001')`);
      await t.pool.query(`INSERT INTO mcp_user_servers (id, user_id, name, url, allowed) VALUES
        ('u-empty', '00000000-0000-0000-0000-000000000001', 'a', 'https://a.example.com/mcp', '{}'),
        ('u-allow', '00000000-0000-0000-0000-000000000001', 'b', 'https://b.example.com/mcp', '{"search": "hash"}')`);
      await runMigrations(t.db);
      await t.pool.query(`INSERT INTO mcp_user_servers (id, user_id, name, url) VALUES ('u-new', '00000000-0000-0000-0000-000000000001', 'c', 'https://c.example.com/mcp')`);
      const { rows } = await t.pool.query(`SELECT id, ask_reads FROM mcp_user_servers ORDER BY id`);
      expect(rows.map((r) => [r.id, r.ask_reads])).toEqual([['u-allow', false], ['u-empty', true], ['u-new', false]]);
    } finally {
      await rm(old, { recursive: true, force: true });
      await t.drop();
    }
  });
});
