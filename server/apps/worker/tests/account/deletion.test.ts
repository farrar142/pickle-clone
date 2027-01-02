/** 계정 삭제 job(명세 16 §7). 시각은 `now` 로 당기고, 철회·launcher·저장소는 가짜다. */
import { randomUUID } from 'node:crypto';
import { eq, sql, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { accountDeletions, adminActions, partnerApplications, staffAccessLogs, calls, connections, contacts, financeConnections, friendRequests, invites, mcpConnections, messages, pcs, peerErrands, peerProposals, permissionRequests, tasks, ticketPurchases, users, vaultKeys } from '@pickle/db';
import { NO_PEER_TASKS, openErrand, contactNames, PC_REQUEST_CHANNEL, peerNameOf, sessionCutChannel, settlePurchase, transferKey } from '@pickle/events';
import { DELETED_USER_NAME, LIVE_KILL_CHANNEL } from '@pickle/protocol';
import { QUEUE_COMPUTER } from '@pickle/queues';
import { MemoryStore } from '@pickle/storage';
import { checkDeletion } from '../../src/account/checkDeletion.js';
import { DRAIN_MS, PEER_GONE_TEXT, redelete, redeleteExitCode, runDeletion, sweepDeletions, type DeletionDeps } from '../../src/account/deletion.js';
import { deletionSettings } from '../../src/account/settings.js';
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
  finance_connections: { accounts: [], key_record: {} },
  held_notices: { kind: 'event' },
  messages: { role: 'user', kind: 'text' },
  pc_commands: { outcome: 'ran' },
  peer_errands: { state: 'active' },
  peer_messages: { kind: 'model' },
  peer_proposals: { kind: 'action', rows: [], status: 'open' },
  pending_actions: { kind: 'connect' },
  phonebook_links: { state: 'linked' },
  phone_data_devices: { kind: 'location' },
  user_locations: { lat: 37.5, lng: 127 },
  phone_shares: { kind: 'calendar' },
  sms_sends: { outcome: 'sent' },
  ticket_purchases: { kind: 'full' },
  permission_requests: { kind: 'permission' },
  phone_calls: { status: 'completed', number_source: 'user', kind: 'book' },
  reports: { kind: 'chat' },
  schedules: { kind: 'task', made_by: 'user' },
  usage_periods: { period: 'week' },
  usage_tickets: { reason: 'onboarding' },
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
      // 두 칸을 함께 가리키는 키는 `ref` 로 읽히지 않는다. 위치를 켠 기기의 행을 따른다.
      else if (table === 'user_locations' && c.name === 'device_id') {
        await parent('phone_data_devices');
        values.set(c.name, made.get('devices'));
      }
      // 흐름은 앱 세션이나 작업 가운데 하나에 묶여야 한다(검사 제약). 작업에 묶는다.
      else if (table === 'mcp_flows' && c.name === 'task_id') values.set(c.name, made.get('tasks') ?? (await parent('tasks')));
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
  // 친구 요청은 두 사람에 한 줄이라, 받은 쪽 행은 다른 사람과 만든다.
  await e.t.db.insert(friendRequests).values({ fromUserId: await newSettingUser(e, '지은'), toUserId: userId });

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
  const ledger = new MemoryStore();
  const removed: string[] = [];
  const launcher = { create: async () => undefined as never, delete: async (id: string) => void removed.push(`task:${id}`), list: async () => ({ containers: [], networks: [] }), ensureVolume: async () => {}, removeVolume: async (id: string) => void removed.push(`volume:${id}`) };
  const deps: DeletionDeps = {
    db: e.t.db,
    redis: e.redis,
    now: () => new Date(clock.now),
    prefix: e.prefix,
    store,
    ledger,
    launcher,
    peer: { db: e.t.db, redis: e.redis, now: () => new Date(clock.now), tasks: NO_PEER_TASKS, transport: { deliver: async () => {} }, changed: async () => {} },
    ...over,
  };
  return { deps, clock, store, ledger, removed };
}

async function request(deps: DeletionDeps, userId: string): Promise<void> {
  await e.t.db.update(users).set({ deletingAt: deps.now() }).where(eq(users.id, userId));
  await e.t.db.insert(accountDeletions).values({ userId, sessionIds: [], requestedAt: deps.now() });
}
const exists = async (userId: string) => (await e.t.db.select().from(users).where(eq(users.id, userId))).length > 0;
const ledgerRow = async (userId: string) => (await e.t.db.select().from(accountDeletions).where(eq(accountDeletions.userId, userId)))[0];

/** 사용자를 지우면 같이 지워지지 않아도 되는 것. 새로 넣으려면 그 데이터가 어떻게 지워지는지(또는 왜 남는지) 적는다. */
const ALLOWED = {
  // 비워지고 행은 남는다: 「쓰인 초대」, 묘비로 옮긴 뒤의 취소한 사람.
  // 발송 기록은 30일 상한을 세려고 계정만 비우고 남긴다.
  // 결제한 구매 기록은 회계·법적 의무로 계정만 비우고 남긴다.
  fk: ['invites.inviter_user_id', 'invites.used_by', 'peer_proposals.cancelled_by', 'sms_sends.user_id', 'ticket_purchases.user_id'],
  // FK 가 없는 사용자 열: 삭제 장부. `username` 은 저장한 로그인의 아이디다(행이 cascade).
  // `user_code` 는 기기 로그인 흐름의 확인 글자다(행이 cascade).
  column: ['account_deletions.user_id', 'mcp_device_flows.user_code', 'staff_access_logs.target_user_id', 'vault_items.username'],
  table: [
    'account_deletions', // 장부
    'admin_actions', // 한 사람·대상의 id 는 삭제 job 이 비운다. 1년 뒤 worker 가 지운다
    'auth_flows', // 짧게 산다
    'checkpoint_blobs', 'checkpoint_migrations', 'checkpoint_writes', 'checkpoints', // tasks 트리거와 삭제 job
    'invites',
    'mcp_clients', // 서버별 동적 등록 값. 사용자의 것이 아니다
    'pc_pairings', // approval->>'userId' 로 지운다
    'phone_blocks', 'phone_usage', // 명세상 남긴다
    'partner_applications', // 업체의 등록 신청. 사용자의 것이 아니다
    'server_limits', // 서버 전체의 한도. 사용자의 것이 아니다
    'sms_sends', // 30일 뒤 worker 가 지운다
    'ticket_purchases', // 결제 기록. 계정만 비우고 남긴다
    'ticket_refund_notices', // 계정을 알기 전에 온 환불의 결제 값. 사용자 열이 없다
    'signup_waitlist', // 가입 전 번호의 대기 신청. 계정이 생기거나 거두면 지운다
    'staff_access_logs', // 열람 책임 기록. 1년 뒤 worker 가 지운다
    'users',
  ],
};

/** `users` 에서 지워지지 않고 남을 수 있는 곳 가운데 허용 목록에 없는 것. */
async function schemaGaps(db: Pick<Env['t']['db'], 'execute'>): Promise<string[]> {
  const rows = async <T>(text: ReturnType<typeof sql>) => (await db.execute(text)).rows as T[];
  const fks = await rows<{ t: string; c: string; ref: string; del: string }>(sql`
    SELECT k.conrelid::regclass::text AS t, a.attname AS c, k.confrelid::regclass::text AS ref, k.confdeltype AS del
    FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
    WHERE k.contype = 'f' AND k.connamespace = 'public'::regnamespace`);
  const cols = await rows<{ t: string; c: string }>(sql`
    SELECT table_name AS t, column_name AS c FROM information_schema.columns
    WHERE table_schema = 'public' AND data_type IN ('uuid', 'text') AND column_name ~ 'user'`);
  const tables = await rows<{ t: string }>(sql`SELECT relname AS t FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace`);
  const reached = new Set(['users']);
  for (let size = 0; size !== reached.size; ) {
    size = reached.size;
    for (const f of fks) if (f.del === 'c' && reached.has(f.ref)) reached.add(f.t);
  }
  const gaps = (kind: keyof typeof ALLOWED, found: string[]) => found.filter((x) => !ALLOWED[kind].includes(x)).sort().map((x) => `${kind} ${x}`);
  return [
    ...gaps('fk', fks.filter((f) => f.ref === 'users' && f.del !== 'c').map((f) => `${f.t}.${f.c}`)),
    ...gaps('column', cols.filter((x) => !fks.some((f) => f.t === x.t && f.c === x.c)).map((x) => `${x.t}.${x.c}`)),
    ...gaps('table', tables.map((x) => x.t).filter((t) => !reached.has(t) || t === 'users')),
  ];
}

describe('계정 삭제 job', () => {
  it('어느 표와 객체에도 id 가 남지 않는다', async () => {
    const { deps, store, removed, clock } = setup();
    const userId = await newSettingUser(e);
    const otherId = await newSettingUser(e, '민수');
    await seedEveryTable(userId, otherId);
    await store.put(`users/${userId}/uploads/a`, new Uint8Array(1), 'image/png');
    await store.put(`users/${otherId}/uploads/b`, new Uint8Array(1), 'image/png');
    // 관리자 화면의 기록은 `users` 를 가리키지 않는 열에 id 를 담는다(명세 24).
    const at = deps.now();
    await e.t.db.insert(adminActions).values([
      { adminId: userId, action: 'user.suspend', target: otherId, createdAt: at },
      { adminId: otherId, action: 'user.suspend', target: userId, createdAt: at },
    ]);
    await e.t.db.insert(staffAccessLogs).values({ staff: userId, targetUserId: otherId, reason: '문의', createdAt: at });
    await e.t.db.insert(partnerApplications).values({ name: '가게', kind: 'gift', method: 'browser', url: 'https://shop.example.com', description: '소개', contact: '담당', status: 'approved', decidedBy: userId, decidedAt: at, createdAt: at });
    await request(deps, userId);
    clock.now += DRAIN_MS;

    expect(await runDeletion(deps, userId)).toBe('done');
    expect(await tracesOf(userId)).toEqual([]);
    expect([...store.objects.keys()]).toEqual([`users/${otherId}/uploads/b`]);
    expect(removed).toContain(`volume:${userId}`);
    expect((await ledgerRow(userId))!.doneAt).not.toBeNull();
    expect(await runDeletion(deps, userId)).toBe('done');
  });

  it('구매 기록은 계정 없이 남는다', async () => {
    const { deps } = setup();
    const userId = await newSettingUser(e);
    const ref = `ref-${userId}`;
    await e.t.db.insert(ticketPurchases).values([
      { userId, kind: 'full', price: 1000, status: 'paid', store: 'play', storeRef: ref },
      { userId, kind: 'half', price: 500 },
    ]);
    await request(deps, userId);
    await runDeletion(deps, userId);
    expect(await e.t.db.select({ status: ticketPurchases.status, userId: ticketPurchases.userId }).from(ticketPurchases).where(eq(ticketPurchases.storeRef, ref))).toEqual([{ status: 'paid', userId: null }]);
    // 결제 확인이 늦게 오는 주문도 남는다.
    expect(await e.t.db.select().from(ticketPurchases).where(isNull(ticketPurchases.userId))).toContainEqual(expect.objectContaining({ status: 'pending', kind: 'half' }));
    expect(await e.t.db.select().from(ticketPurchases).where(eq(ticketPurchases.userId, userId))).toEqual([]);
    // 환불 알림은 계정이 없어도 기록에 반영한다.
    const [row] = await e.t.db.select({ id: ticketPurchases.id }).from(ticketPurchases).where(eq(ticketPurchases.storeRef, ref));
    expect(await settlePurchase(e.t.db, e.redis, row!.id, 'refunded')).toBe('refunded');
  });

  it('상대의 대화·약속·연락처는 남고 이름 자리는 묘비다', async () => {
    const { deps, clock } = setup();
    const userId = await newSettingUser(e);
    const friend = await newSettingUser(e, '민수');
    await e.t.db.insert(contacts).values([{ userId, peerUserId: friend, alias: '민수' }, { userId: friend, peerUserId: userId, alias: '지은이' }]);
    const open = await openErrand(deps.peer, { requesterId: userId, responderId: friend, quote: '토요일 점심' });
    if (!open.ok) throw new Error(open.reason);
    const asked = await openErrand(deps.peer, { requesterId: friend, responderId: userId, quote: '영화' });
    if (!asked.ok) throw new Error(asked.reason);
    await e.t.db.update(peerErrands).set({ requesterTitle: '내가 붙인 제목', responderTitle: '상대가 붙인 제목' }).where(eq(peerErrands.id, open.errandId));
    await e.t.db.update(peerErrands).set({ requesterTitle: '상대가 붙인 제목', responderTitle: '내가 붙인 제목' }).where(eq(peerErrands.id, asked.errandId));
    const [agreed] = await e.t.db.insert(peerProposals).values({ errandId: open.errandId, version: 1, kind: 'appointment', startsAt: new Date(clock.now), status: 'agreed', expiresAt: new Date(clock.now) }).returning();
    await request(deps, userId);
    expect(await openErrand(deps.peer, { requesterId: friend, responderId: userId, quote: '또' })).toEqual({ ok: false, reason: 'unavailable' });

    expect(await runDeletion(deps, userId)).toBe('done');
    const [errand] = await e.t.db.select().from(peerErrands).where(eq(peerErrands.id, open.errandId));
    expect(errand).toMatchObject({ state: 'closed', quote: '', responderId: friend, requesterTitle: null, responderTitle: '상대가 붙인 제목' });
    expect((await e.t.db.select().from(peerErrands).where(eq(peerErrands.id, asked.errandId)))[0]).toMatchObject({ requesterTitle: '상대가 붙인 제목', responderTitle: null });
    const [tomb] = await e.t.db.select().from(users).where(eq(users.id, errand!.requesterId));
    expect(tomb).toMatchObject({ name: null, birthDate: null });
    expect(tomb!.deletedAt).not.toBeNull();
    await e.t.db.delete(contacts).where(eq(contacts.userId, friend));
    expect(await peerNameOf(e.t.db, friend, tomb!.id)).toBe('탈퇴한 사용자');
    await e.t.db.insert(contacts).values({ userId: friend, peerUserId: tomb!.id, alias: '지은이' });
    expect((await e.t.db.select().from(peerProposals).where(eq(peerProposals.id, agreed!.id)))[0]!.status).toBe('agreed');
    expect((await e.t.db.select().from(contacts).where(eq(contacts.userId, friend)))[0]).toMatchObject({ alias: '지은이', peerUserId: tomb!.id });
    // 내가 붙인 별명이 있어도 대화와 용건에서는 「탈퇴한 사용자」다.
    expect(await peerNameOf(e.t.db, friend, tomb!.id)).toBe(DELETED_USER_NAME);
    expect([...(await contactNames(e.t.db, friend)).values()].map((c) => c.label)).toEqual([DELETED_USER_NAME]);
    expect((await e.t.db.select().from(messages).where(eq(messages.userId, friend))).map((m) => (m.body as { text?: string }).text)).toContain(PEER_GONE_TEXT);

    // 남은 상대도 지우면 양쪽이 묘비인 용건과 묘비가 사라진다.
    await request(deps, friend);
    expect(await runDeletion(deps, friend)).toBe('done');
    expect(await e.t.db.select().from(peerErrands).where(eq(peerErrands.id, open.errandId))).toEqual([]);
    expect(await exists(tomb!.id)).toBe(false);
  });

  it('주소록에서 자동으로 추가한 연락처는 지운다(명세 17 §6)', async () => {
    const { deps } = setup();
    const userId = await newSettingUser(e);
    const friend = await newSettingUser(e, '민수');
    await e.t.db.insert(contacts).values({ userId: friend, peerUserId: userId, alias: '지은', fromPhonebook: true });
    await request(deps, userId);
    expect(await runDeletion(deps, userId)).toBe('done');
    expect(await e.t.db.select().from(contacts).where(eq(contacts.userId, friend))).toEqual([]);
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

  it('MCP 연결도 접근을 끊기 전에 철회하고 지운다(명세 18 §9)', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(vaultKeys).values({ userId, keyId: 'k', signPk: 's', logPk: 'l' });
    await e.t.db.insert(mcpConnections).values({ userId, serverId: 'notion', keyRecord: {} });
    const seen: Array<[string, Date | null]> = [];
    const { deps } = setup({
      revokeMcp: async (row) => void seen.push([row.serverId, (await e.t.db.select().from(vaultKeys).where(eq(vaultKeys.userId, userId)))[0]!.accessUntil]),
    });
    await request(deps, userId);
    expect(await runDeletion(deps, userId)).toBe('done');
    expect(seen).toEqual([['notion', null]]);
    expect(await e.t.db.select().from(mcpConnections).where(eq(mcpConnections.userId, userId))).toEqual([]);
  });

  it('금융 계좌도 접근을 끊기 전에 업체에서 해제하고 지운다(명세 21 §16.36)', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(vaultKeys).values({ userId, keyId: 'k', signPk: 's', logPk: 'l' });
    await e.t.db.insert(financeConnections).values({ userId, provider: 'stub', itemId: 'demo', institution: '데모 은행', keyRecord: {}, accounts: [] });
    const seen: Array<[string, Date | null]> = [];
    const { deps } = setup({
      revokeFinance: async (row) => void seen.push([row.itemId, (await e.t.db.select().from(vaultKeys).where(eq(vaultKeys.userId, userId)))[0]!.accessUntil]),
    });
    await request(deps, userId);
    expect(await runDeletion(deps, userId)).toBe('done');
    expect(seen).toEqual([['demo', null]]);
    expect(await e.t.db.select().from(financeConnections).where(eq(financeConnections.userId, userId))).toEqual([]);
  });

  it('객체를 못 지우면 행을 남기고 간격을 늘려 다시 하고, 하루가 지나면 알린다', async () => {
    const { deps, clock, store } = setup();
    const userId = await newSettingUser(e);
    await request(deps, userId);
    const fail = vi.spyOn(store, 'deletePrefix').mockRejectedValue(new Error('down'));
    await sweepDeletions(deps);
    expect(await exists(userId)).toBe(true);
    // 앞서 지운 계정을 다시 쓰는 호출은 빼고 센다.
    const tries = () => fail.mock.calls.filter(([prefix]) => prefix === `users/${userId}/`).length;
    await sweepDeletions(deps);
    expect(tries()).toBe(1);
    clock.now += 60_000;
    await sweepDeletions(deps);
    expect(tries()).toBe(2);
    clock.now += 24 * 60 * 60_000;
    vi.mocked(console.error).mockClear();
    await sweepDeletions(deps);
    // 다른 연결의 늦은 ioredis 오류가 뒤에 찍힐 수 있어 마지막 줄만 보지 않는다.
    expect(vi.mocked(console.error).mock.calls.map((c) => String(c[0])).join('\n')).toContain('account_delete_stuck');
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
    const out = await redelete(deps, ledger);
    expect(out).toEqual({ done: 1, left: [] });
    // 장부가 0건이면 버킷을 잘못 가리킨 것일 수 있어, 그렇다고 밝혀야 성공이다.
    const none = await redelete(deps, new MemoryStore());
    expect([redeleteExitCode(out, false), redeleteExitCode(none, false), redeleteExitCode(none, true), redeleteExitCode({ done: 0, left: ['x'] }, true)]).toEqual([0, 1, 0, 1]);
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

  it('바깥 장부를 쓰기 전에는 아무것도 지우지 않는다', async () => {
    const { deps, store, ledger } = setup();
    const userId = await newSettingUser(e);
    await e.t.db.insert(connections).values({ userId, provider: 'google', accountEmail: 'a@example.com', accountKey: 'a', keyRecord: {} });
    await request(deps, userId);
    const put = vi.spyOn(ledger, 'put').mockRejectedValueOnce(new Error('down'));
    expect(await runDeletion(deps, userId)).toBe('retry');
    expect(await e.t.db.select().from(connections).where(eq(connections.userId, userId))).toHaveLength(1);
    expect(await exists(userId)).toBe(true);

    const written: boolean[] = [];
    const real = store.deletePrefix.bind(store);
    vi.spyOn(store, 'deletePrefix').mockImplementation(async (prefix) => {
      written.push(ledger.objects.has(`deletions/${userId}.json`));
      await real(prefix);
    });
    expect(await runDeletion(deps, userId)).toBe('done');
    expect(written.every(Boolean)).toBe(true);
    expect(JSON.parse(new TextDecoder().decode((await ledger.get(`deletions/${userId}.json`))!))).toEqual({ userId, sessionIds: [], requestedAt: deps.now().toISOString() });
    expect(put).toHaveBeenCalledTimes(2);
  });

  it('객체 저장소나 launcher 가 없으면 지우지 않고, 켠 서버에서는 시작하지 못한다', async () => {
    const userId = await newSettingUser(e);
    for (const missing of [{ store: undefined }, { launcher: undefined }]) {
      const { deps, clock } = setup(missing);
      await request(deps, userId).catch(() => {});
      clock.now += 60 * 60_000;
      expect(await runDeletion(deps, userId)).toBe('retry');
      expect(await exists(userId)).toBe(true);
    }
    await runDeletion(setup().deps, userId);

    const env = { ACCOUNT_DELETION_ENABLED: '1', ACCOUNT_DELETION_BUCKET: 'l', MINIO_ENDPOINT: 'minio:9000', MINIO_ROOT_USER: 'u', MINIO_ROOT_PASSWORD: 'p' };
    expect(deletionSettings(env, 'http://launcher')).toMatchObject({ enabled: true, missing: [] });
    expect(deletionSettings({ ACCOUNT_DELETION_ENABLED: '1' }, null)).toMatchObject({ enabled: true, missing: ['MINIO_ENDPOINT', 'ACCOUNT_DELETION_BUCKET', 'LAUNCHER_URL'] });
    expect(deletionSettings({}, null)).toMatchObject({ enabled: false });
  });

  it('상대에게 알리지 못했으면 다시 할 때 알린다', async () => {
    const { deps, clock } = setup();
    const userId = await newSettingUser(e);
    const friend = await newSettingUser(e, '민수');
    await e.t.db.insert(contacts).values([{ userId, peerUserId: friend, alias: '민수' }, { userId: friend, peerUserId: userId, alias: '지은이' }]);
    const open = await openErrand(deps.peer, { requesterId: userId, responderId: friend, quote: '점심' });
    if (!open.ok) throw new Error(open.reason);
    await request(deps, userId);
    await e.t.db.execute(sql`CREATE FUNCTION fail_gone() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'down'; END $$`);
    await e.t.db.execute(sql`CREATE TRIGGER fail_gone BEFORE INSERT ON messages FOR EACH ROW WHEN (NEW.client_id LIKE 'account-gone:%') EXECUTE FUNCTION fail_gone()`);
    expect(await runDeletion(deps, userId)).toBe('retry');
    await e.t.db.execute(sql`DROP FUNCTION fail_gone() CASCADE`);
    clock.now += 60_000;
    expect(await runDeletion(deps, userId)).toBe('done');
    const got = (await e.t.db.select().from(messages).where(eq(messages.userId, friend))).filter((m) => (m.body as { text?: string }).text === PEER_GONE_TEXT);
    expect(got).toHaveLength(1);
  });

  it('지운 뒤 하루 동안 뒤늦게 남은 객체와 체크포인트를 다시 지운다', async () => {
    const { deps, store, clock } = setup();
    const userId = await newSettingUser(e);
    await request(deps, userId);
    expect(await runDeletion(deps, userId)).toBe('done');
    const late = async () => {
      await store.put(`users/${userId}/tasks/t/late.md`, new Uint8Array(1), 'text/markdown');
      await e.t.db.execute(sql`INSERT INTO checkpoints (thread_id, checkpoint_id, checkpoint) VALUES (${randomUUID()}, 'c', '{}')`);
    };
    const left = async () => [store.objects.size, (await q(sql`SELECT 1 FROM checkpoints`)).length];
    for (const wait of [0, 60 * 60_000]) {
      await late();
      clock.now += wait;
      await sweepDeletions(deps);
      expect(await left()).toEqual([0, 0]);
    }
    // DB 는 지운 사용자의 행을 받지 않는다.
    await expect(e.t.db.insert(messages).values({ userId, role: 'pickle', kind: 'text', body: {} })).rejects.toThrow();
    clock.now += 25 * 60 * 60_000;
    await late();
    await sweepDeletions(deps);
    expect(store.objects.size).toBe(1);
    await e.t.db.execute(sql`DELETE FROM checkpoints`);
  });

  it('job 은 로그인·통화·PC·직접 조작 끊기를 다시 알린다', async () => {
    const deleted: string[] = [];
    const { deps } = setup({ rooms: { deleteRoom: async (id: string) => void deleted.push(id) } });
    const userId = await newSettingUser(e);
    const [pc] = await e.t.db.insert(pcs).values({ userId, name: 'p', pcPublicKey: 'k', phonePublicKey: 'k', cap: {} as never, version: '1', revokedAt: deps.now() }).returning({ id: pcs.id });
    const [call] = await e.t.db.insert(calls).values({ userId, kind: 'user', status: 'active' }).returning({ id: calls.id });
    const [task] = await e.t.db.insert(tasks).values({ userId, title: 't', status: 'succeeded' }).returning({ id: tasks.id });
    const [req] = await e.t.db.insert(permissionRequests).values({ userId, taskId: task!.id, callId: 'c', kind: 'takeover', takeover: {} as never, emoji: 'x', title: 't', rows: [], options: [], holdUntil: deps.now() }).returning({ id: permissionRequests.id });
    await e.redis.set(transferKey(userId), '{}');
    await request(deps, userId);
    await e.t.db.update(accountDeletions).set({ sessionIds: ['s-1'] }).where(eq(accountDeletions.userId, userId));

    const heard: Array<[string, string]> = [];
    const sub = e.redis.duplicate();
    sub.on('message', (channel, message) => heard.push([channel, message]));
    await sub.subscribe(sessionCutChannel('s-1'), LIVE_KILL_CHANNEL, PC_REQUEST_CHANNEL);
    expect(await runDeletion(deps, userId)).toBe('done');
    await expect.poll(() => heard.map(([c]) => c)).toEqual(expect.arrayContaining([sessionCutChannel('s-1'), LIVE_KILL_CHANNEL, PC_REQUEST_CHANNEL]));
    sub.disconnect();
    expect(heard).toContainEqual([LIVE_KILL_CHANNEL, req!.id]);
    expect(heard).toContainEqual([PC_REQUEST_CHANNEL, JSON.stringify({ kind: 'revoke', userId, pcId: pc!.id })]);
    expect(deleted).toEqual([call!.id]);
    expect(await e.redis.exists(transferKey(userId))).toBe(0);
  });

  it('점검은 장부 버킷·잠금과 하루 넘게 남은 삭제를 본다', async () => {
    const { deps, clock } = setup();
    const userId = await newSettingUser(e);
    await request(deps, userId);
    const locked = { assertObjectLock: async () => {} };
    const check = async (ledger: typeof locked) => (await checkDeletion({ db: e.t.db, ledger, missing: [], now: deps.now() })).map((r) => r.ok);
    expect(await check(locked)).toEqual([true, true, true]);
    clock.now += 24 * 60 * 60_000 + 1;
    expect(await check({ assertObjectLock: async () => Promise.reject(new Error('no lock')) })).toEqual([true, false, false]);
    await runDeletion(deps, userId);
  });

  it('실패한 job 은 기한이 지나면 Redis 에서 지운다', async () => {
    const taskId = randomUUID();
    await e.queues.computerQueue.enqueue(taskId, randomUUID());
    const opts = JSON.parse((await e.redis.hget(`${e.prefix}:${QUEUE_COMPUTER}:task-${taskId}`, 'opts'))!) as { removeOnFail: unknown };
    expect(opts.removeOnFail).toEqual({ age: 7 * 24 * 60 * 60, count: 100 });
  });

  it('users 에 닿지 않는 새 표·열은 허용 목록에 있어야 한다', async () => {
    expect(await schemaGaps(e.t.db)).toEqual([]);
    // 새 표가 생기면 실제로 걸리는지.
    const found: string[] = [];
    await e.t.db
      .transaction(async (tx) => {
        await tx.execute(sql`CREATE TABLE bad_owner (owner_user uuid)`);
        await tx.execute(sql`CREATE TABLE bad_kept (user_id uuid REFERENCES users(id) ON DELETE SET NULL, body text)`);
        found.push(...(await schemaGaps(tx)));
        tx.rollback();
      })
      .catch(() => {});
    expect(found).toEqual(['fk bad_kept.user_id', 'column bad_owner.owner_user', 'table bad_kept', 'table bad_owner']);
  });
});
