/** 계정 삭제 job(명세 16 §7). 시각은 `now` 로 당기고, 철회·launcher·저장소는 가짜다. */
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { accountDeletions, connections, contacts, invites, messages, peerErrands, peerProposals, tasks, users, vaultKeys } from '@pickle/db';
import { NO_PEER_TASKS, openErrand, peerNameOf } from '@pickle/events';
import { MemoryStore } from '@pickle/storage';
import { DRAIN_MS, PEER_GONE_TEXT, redelete, runDeletion, sweepDeletions, type DeletionDeps } from '../../src/account/deletion.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
beforeAll(async () => {
  for (const level of ['warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
  vi.restoreAllMocks();
});

const q = async <T>(text: ReturnType<typeof sql>) => (await e.t.db.execute(text)).rows as T[];

interface Column { table: string; name: string; type: string; required: boolean; ref: string | null }

/**
 * `users` 를 가리키는 표마다 `userId` 의 행을 하나씩 만든다. 표는 스키마에서 읽으므로 새 표도 저절로 들어온다.
 * 검사 제약이 있는 칸만 `FIXED` 에 적는다.
 */
const FIXED: Record<string, Record<string, unknown>> = {
  automation_usage: { kind: 'mail' },
  automations: { action: 'task', trigger: {}, options: {} },
  calls: { kind: 'user', status: 'ended' },
  cards: { bundle_ref: 'screen-card@1' },
  connections: { provider: 'google', key_record: {} },
  events: { seq: 1_000_000 },
  facts: { category: 'general', min_level: 'all' },
  held_notices: { kind: 'event' },
  messages: { role: 'user', kind: 'text' },
  pc_commands: { outcome: 'ran' },
  peer_errands: { state: 'active' },
  peer_messages: { kind: 'model' },
  peer_proposals: { kind: 'action', rows: [], status: 'open' },
  pending_actions: { kind: 'connect' },
  permission_requests: { kind: 'permission' },
  phone_calls: { status: 'completed', number_source: 'user', kind: 'book' },
  reports: { kind: 'chat' },
  schedules: { kind: 'task', made_by: 'user' },
  vault_items: { kind: 'login' },
};

async function columns(): Promise<Column[]> {
  return q<Column>(sql`
    SELECT c.relname AS "table", a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, (a.attnotnull AND NOT a.atthasdef) AS required,
      (SELECT k.confrelid::regclass::text FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'f' AND k.conkey = ARRAY[a.attnum] LIMIT 1) AS ref
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace`);
}

async function seedEveryTable(userId: string, otherId: string): Promise<void> {
  const all = await columns();
  const tables = new Map<string, Column[]>();
  for (const c of all) tables.set(c.table, [...(tables.get(c.table) ?? []), c]);
  const userColumns = all.filter((c) => c.ref === 'users');
  const made = new Map<string, string>();
  let serial = 0;

  const value = (c: Column): unknown => {
    if (c.type === 'uuid') return randomUUID();
    if (c.type === 'text') return `seed-${randomUUID()}`;
    if (c.type === 'jsonb') return JSON.stringify({});
    if (c.type === 'boolean') return false;
    if (c.type === 'date' || c.type.startsWith('timestamp')) return '2026-12-21';
    return (serial += 1);
  };

  /** `owner` 열은 `userId`, 다른 사용자 열은 상대로 채운다. */
  async function insert(table: string, owner: string | null): Promise<string> {
    const values = new Map<string, unknown>();
    for (const c of tables.get(table)!) {
      const fixed = FIXED[table]?.[c.name];
      if (c.ref === 'users') values.set(c.name, c.name === owner ? userId : otherId);
      else if (fixed !== undefined) values.set(c.name, typeof fixed === 'object' ? JSON.stringify(fixed) : fixed);
      else if (c.required && c.ref) values.set(c.name, made.get(c.ref) ?? (await parent(c.ref)));
      else if (c.required) values.set(c.name, value(c));
    }
    // object_key 는 그 사용자의 접두사 아래다.
    if (values.has('object_key')) values.set('object_key', `users/${userId}/seed/${randomUUID()}`);
    const names = [...values.keys()];
    const rows = await q<{ id?: string }>(sql`INSERT INTO ${sql.identifier(table)} (${sql.join(names.map((n) => sql.identifier(n)), sql`, `)}) VALUES (${sql.join(names.map((n) => sql`${values.get(n)}`), sql`, `)}) ON CONFLICT DO NOTHING RETURNING *`);
    const id = rows[0]?.id;
    if (id) made.set(table, id);
    return id!;
  }
  async function parent(table: string): Promise<string> {
    return insert(table, userColumns.find((c) => c.table === table)?.name ?? null);
  }

  for (const c of userColumns) if (c.table !== 'users') await insert(c.table, c.name);

  for (const c of userColumns) {
    const [hit] = await q<{ n: string }>(sql`SELECT count(*) AS n FROM ${sql.identifier(c.table)} WHERE ${sql.identifier(c.name)} = ${userId}`);
    expect(Number(hit!.n), `${c.table}.${c.name} 에 시험 행이 없다`).toBeGreaterThan(0);
  }
}

/** id 가 남은 곳(`표` 이름). 삭제 장부만 빼고 모든 표의 모든 칸을 글로 본다. */
async function tracesOf(userId: string): Promise<string[]> {
  const names = await q<{ relname: string }>(sql`SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname <> 'account_deletions'`);
  const found: string[] = [];
  for (const { relname } of names) {
    const rows = await q(sql`SELECT 1 FROM ${sql.identifier(relname)} t WHERE to_jsonb(t)::text LIKE ${`%${userId}%`} LIMIT 1`);
    if (rows.length > 0) found.push(relname);
  }
  return found;
}

function setup(over: Partial<DeletionDeps> = {}) {
  const clock = { now: Date.parse('2026-12-21T00:00:00Z') };
  const store = new MemoryStore();
  const removed: string[] = [];
  const launcher = { create: async () => undefined as never, delete: async (id: string) => void removed.push(`task:${id}`), list: async () => ({ containers: [], networks: [] }), ensureVolume: async () => {}, removeVolume: async (id: string) => void removed.push(`volume:${id}`) };
  const deps: DeletionDeps = {
    db: e.t.db,
    redis: e.redis,
    now: () => new Date(clock.now),
    prefix: e.prefix,
    store,
    launcher,
    peer: { db: e.t.db, redis: e.redis, now: () => new Date(clock.now), tasks: NO_PEER_TASKS, transport: { deliver: async () => {} }, changed: async () => {} },
    ...over,
  };
  return { deps, clock, store, removed };
}

async function request(deps: DeletionDeps, userId: string): Promise<void> {
  await e.t.db.update(users).set({ deletingAt: deps.now() }).where(eq(users.id, userId));
  await e.t.db.insert(accountDeletions).values({ userId, sessionIds: [], requestedAt: deps.now() });
}
const exists = async (userId: string) => (await e.t.db.select().from(users).where(eq(users.id, userId))).length > 0;
const ledgerRow = async (userId: string) => (await e.t.db.select().from(accountDeletions).where(eq(accountDeletions.userId, userId)))[0];

describe('계정 삭제 job', () => {
  it('어느 표와 객체에도 id 가 남지 않는다', async () => {
    const { deps, store, removed, clock } = setup();
    const userId = await newSettingUser(e);
    const otherId = await newSettingUser(e, '민수');
    await seedEveryTable(userId, otherId);
    await store.put(`users/${userId}/uploads/a`, new Uint8Array(1), 'image/png');
    await store.put(`users/${otherId}/uploads/b`, new Uint8Array(1), 'image/png');
    await request(deps, userId);
    clock.now += DRAIN_MS;

    expect(await runDeletion(deps, userId)).toBe('done');
    expect(await tracesOf(userId)).toEqual([]);
    expect([...store.objects.keys()]).toEqual([`users/${otherId}/uploads/b`]);
    expect(removed).toContain(`volume:${userId}`);
    expect((await ledgerRow(userId))!.doneAt).not.toBeNull();
    expect(await runDeletion(deps, userId)).toBe('done');
  });

  it('상대의 대화·약속·연락처는 남고 이름 자리는 묘비다', async () => {
    const { deps, clock } = setup();
    const userId = await newSettingUser(e);
    const friend = await newSettingUser(e, '민수');
    await e.t.db.insert(contacts).values([{ userId, peerUserId: friend, alias: '민수' }, { userId: friend, peerUserId: userId, alias: '지은이' }]);
    const open = await openErrand(deps.peer, { requesterId: userId, responderId: friend, quote: '토요일 점심' });
    if (!open.ok) throw new Error(open.reason);
    const [agreed] = await e.t.db.insert(peerProposals).values({ errandId: open.errandId, version: 1, kind: 'appointment', startsAt: new Date(clock.now), status: 'agreed', expiresAt: new Date(clock.now) }).returning();
    await request(deps, userId);
    expect(await openErrand(deps.peer, { requesterId: friend, responderId: userId, quote: '또' })).toEqual({ ok: false, reason: 'not_contact' });

    expect(await runDeletion(deps, userId)).toBe('done');
    const [errand] = await e.t.db.select().from(peerErrands).where(eq(peerErrands.id, open.errandId));
    expect(errand).toMatchObject({ state: 'closed', quote: '', responderId: friend });
    const [tomb] = await e.t.db.select().from(users).where(eq(users.id, errand!.requesterId));
    expect(tomb).toMatchObject({ name: null, birthDate: null });
    expect(tomb!.deletedAt).not.toBeNull();
    await e.t.db.delete(contacts).where(eq(contacts.userId, friend));
    expect(await peerNameOf(e.t.db, friend, tomb!.id)).toBe('탈퇴한 사용자');
    await e.t.db.insert(contacts).values({ userId: friend, peerUserId: tomb!.id, alias: '지은이' });
    expect((await e.t.db.select().from(peerProposals).where(eq(peerProposals.id, agreed!.id)))[0]!.status).toBe('agreed');
    expect((await e.t.db.select().from(contacts).where(eq(contacts.userId, friend)))[0]).toMatchObject({ alias: '지은이', peerUserId: tomb!.id });
    expect((await e.t.db.select().from(messages).where(eq(messages.userId, friend))).map((m) => (m.body as { text?: string }).text)).toContain(PEER_GONE_TEXT);

    // 남은 상대도 지우면 양쪽이 묘비인 용건과 묘비가 사라진다.
    await request(deps, friend);
    expect(await runDeletion(deps, friend)).toBe('done');
    expect(await e.t.db.select().from(peerErrands).where(eq(peerErrands.id, open.errandId))).toEqual([]);
    expect(await exists(tomb!.id)).toBe(false);
  });

  it('도는 작업을 10분 기다린 뒤 컴퓨터를 지우고 닫는다', async () => {
    const { deps, clock, removed } = setup();
    const userId = await newSettingUser(e);
    const [task] = await e.t.db.insert(tasks).values({ userId, title: 't', status: 'running' }).returning();
    await request(deps, userId);
    expect(await runDeletion(deps, userId)).toBe('waiting');
    clock.now += DRAIN_MS - 1;
    expect(await runDeletion(deps, userId)).toBe('waiting');
    clock.now += 1;
    expect(await runDeletion(deps, userId)).toBe('done');
    expect(removed).toContain(`task:${task!.id}`);
    expect(await exists(userId)).toBe(false);
  });

  it('권한은 접근을 끊기 전에 철회하고 끝내 실패해도 토큰을 지운다', async () => {
    const connected = async () => {
      const userId = await newSettingUser(e);
      await e.t.db.insert(vaultKeys).values({ userId, keyId: 'k', signPk: 's', logPk: 'l' });
      await e.t.db.insert(connections).values({ userId, provider: 'google', accountEmail: 'a@example.com', accountKey: 'a', keyRecord: {} });
      return userId;
    };
    const tokens = (userId: string) => e.t.db.select().from(connections).where(eq(connections.userId, userId));
    // 금고를 읽는 가짜에는 짧은 시간 한도를 주지 않는다. 한도가 먼저 끝나면 접근을 끊은 뒤에 읽는다.
    const failed = await connected();
    const seen: Array<Date | null> = [];
    const { deps } = setup({
      revoke: async () => {
        seen.push((await e.t.db.select().from(vaultKeys).where(eq(vaultKeys.userId, failed)))[0]!.accessUntil);
        throw new Error('down');
      },
    });
    await request(deps, failed);
    expect(await runDeletion(deps, failed)).toBe('done');
    expect(seen).toEqual([null, null, null]);
    expect(await tokens(failed)).toEqual([]);

    const silent = await connected();
    const revoke = vi.fn(() => new Promise<void>(() => {}));
    const late = setup({ revokeTimeoutMs: 5, revoke }).deps;
    await request(late, silent);
    expect(await runDeletion(late, silent)).toBe('done');
    expect(revoke).toHaveBeenCalledTimes(3);
    expect(await tokens(silent)).toEqual([]);
  });

  it('객체를 못 지우면 행을 남기고 간격을 늘려 다시 하고, 하루가 지나면 알린다', async () => {
    const { deps, clock, store } = setup();
    const userId = await newSettingUser(e);
    await request(deps, userId);
    const fail = vi.spyOn(store, 'deletePrefix').mockRejectedValue(new Error('down'));
    await sweepDeletions(deps);
    expect(await exists(userId)).toBe(true);
    await sweepDeletions(deps);
    expect(fail).toHaveBeenCalledTimes(1);
    clock.now += 60_000;
    await sweepDeletions(deps);
    expect(fail).toHaveBeenCalledTimes(2);
    clock.now += 24 * 60 * 60_000;
    await sweepDeletions(deps);
    expect(vi.mocked(console.error).mock.calls.at(-1)![0]).toContain('account_delete_stuck');
    fail.mockRestore();
    clock.now += 60 * 60_000;
    await sweepDeletions(deps);
    expect(await exists(userId)).toBe(false);
    clock.now += 91 * 24 * 60 * 60_000;
    await sweepDeletions(deps);
    expect(await ledgerRow(userId)).toBeUndefined();
  });

  it('백업에서 되살린 계정은 바깥 장부를 읽어 다시 지운다', async () => {
    const { deps } = setup();
    const userId = await newSettingUser(e);
    const ledger = new MemoryStore();
    await ledger.put(`deletions/${userId}.json`, new TextEncoder().encode(JSON.stringify({ userId, sessionIds: ['s1'], requestedAt: deps.now().toISOString() })), 'application/json');
    expect(await redelete(deps, ledger)).toEqual({ done: 1, left: [] });
    expect(await exists(userId)).toBe(false);
    expect((await ledgerRow(userId))!.sessionIds).toEqual(['s1']);
  });

  it('가입 중에 지우면 초대가 되돌아온다', async () => {
    const { deps } = setup();
    const userId = await newSettingUser(e);
    const [inv] = await e.t.db.insert(invites).values({ codeHash: randomUUID(), usedBy: userId, usedAt: deps.now() }).returning();
    await request(deps, userId);
    expect(await runDeletion(deps, userId)).toBe('done');
    expect((await e.t.db.select().from(invites).where(eq(invites.id, inv!.id)))[0]).toMatchObject({ usedBy: null, usedAt: null });
  });
});
