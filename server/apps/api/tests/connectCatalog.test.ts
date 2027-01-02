// 명세 25 §2·§3: 서비스 목록 파일의 검사, 틀린 파일·그림에도 뜨는 것, 연결과의 짝짓기, connectable.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { connections, mcpConnections, mcpUserServers, partnerApplications, vaultItems } from '@pickle/db';
import { CONNECT_CATALOG_CATEGORIES, loadConnectSettings, type ConnectCatalogResponse, type ConnectCatalogService } from '@pickle/protocol';
import { SAME_SERVICE_GROUPS } from '@pickle/vault';
import { FakeLoginStateStore, FakeSecretVault, FakeUseLogReader } from '@pickle/vault/testing';
import { buildApp, type AppDeps } from '../src/app.js';
import { loadConnectCatalog } from '../src/connectCatalog.js';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'connect-catalog-'));
const EXAMPLE_FILE = fileURLToPath(new URL('../dev-catalog/services.json', import.meta.url));
const EXAMPLE_ICONS = fileURLToPath(new URL('../dev-catalog/icons', import.meta.url));
// 크기(1×1)를 읽을 수 있는 가장 짧은 머리.
const PNG = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(10), Buffer.from([1, 0, 1, 0])]);

const errors: string[] = [];
const captureErrors = () => {
  errors.length = 0;
  vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(args.join(' ')));
};
afterEach(() => vi.restoreAllMocks());
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const example = { user: '해 줘', doing: '하는 중', answer: '했어요.' };
const ability = { title: '할 일', say: '해 줘' };
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  category: 'travel',
  name: `이름 ${id}`,
  tagline: '한 줄',
  intro: '소개',
  examples: [example, example, example],
  abilities: [ability, ability, ability],
  ...over,
});

let files = 0;
const write = (text: string | Buffer) => {
  const path = join(dir, `${++files}.json`);
  writeFileSync(path, text);
  return path;
};
const catalogFile = (services: unknown[]) => write(JSON.stringify({ version: 1, services }));

describe('줄 검사', () => {
  const x = (n: number) => 'x'.repeat(n);
  /** [틀린 칸(null 이면 통과), 바꿀 값] */
  const cases: [string | null, Record<string, unknown>][] = [
    [null, { id: x(40) }],
    ['id', { id: x(41) }],
    ['id', { id: '' }],
    ['id', { id: 'Upper' }],
    ['id', { id: 'under_score' }],
    ...CONNECT_CATALOG_CATEGORIES.map((category): [null, Record<string, unknown>] => [null, { category }]),
    ['category', { category: 'etc' }],
    [null, { name: x(40) }],
    ['name', { name: x(41) }],
    ['name', { name: '  ' }],
    ['name', { name: '두\n줄' }],
    [null, { tagline: x(40) }],
    ['tagline', { tagline: x(41) }],
    ['tagline', { tagline: undefined }],
    ['tagline', { tagline: '두\n줄' }],
    ['icon', { icon: `${x(41)}.png` }],
    ['icon', { icon: '../a.png' }],
    ['icon', { icon: '/a.png' }],
    ['icon', { icon: 'sub/a.png' }],
    ['icon', { icon: 'a.svg' }],
    ['icon', { icon: 'a.jpg' }],
    ['icon', { icon: '' }],
    [null, { icon: null }],
    [null, { provider: x(40) }],
    [null, { provider: null }],
    ['provider', { provider: x(41) }],
    ['provider', { provider: '' }],
    [null, { domain: null }],
    [null, { domain: 'sub.example.com' }],
    ...['www.example.com', 'Example.com', 'example.com/a', 'example.com:8', 'https://example.com', '192.0.2.1', 'co.kr', ''].map((domain): [string, Record<string, unknown>] => ['domain', { domain }]),
    [null, { hosts: [] }],
    [null, { hosts: ['a.example.com', 'b.example.com', 'c.example.com', 'd.example.com', 'e.example.com'] }],
    ['hosts', { hosts: ['a.example.com', 'b.example.com', 'c.example.com', 'd.example.com', 'e.example.com', 'f.example.com'] }],
    ['hosts', { hosts: ['www.example.com'] }],
    ['hosts', { hosts: 'example.com' }],
    [null, { builtin: 'google' }],
    [null, { builtin: null }],
    ['builtin', { builtin: 'other' }],
    [null, { intro: x(200) }],
    ['intro', { intro: x(201) }],
    ['intro', { intro: '' }],
    [null, { examples: Array(3).fill({ user: x(100), doing: x(60), answer: x(300) }) }],
    ['examples', { examples: [example, example] }],
    ['examples', { examples: Array(4).fill(example) }],
    ['examples', { examples: [example, example, { ...example, user: x(101) }] }],
    ['examples', { examples: [example, example, { ...example, doing: x(61) }] }],
    ['examples', { examples: [example, example, { ...example, answer: x(301) }] }],
    [null, { abilities: Array(4).fill({ title: x(40), say: x(80) }) }],
    ['abilities', { abilities: [ability, ability] }],
    ['abilities', { abilities: Array(5).fill(ability) }],
    ['abilities', { abilities: [ability, ability, { ...ability, title: x(41) }] }],
    ['abilities', { abilities: [ability, ability, { ...ability, say: x(81) }] }],
    [null, { unknownField: 1 }],
  ];

  it('한도 안은 통과하고, 넘으면 그 줄만 빠지며 몇째 줄과 틀린 칸만 적는다', () => {
    captureErrors();
    const rows = cases.map(([, over], i) => row(`r${i}`, over));
    const catalog = loadConnectCatalog({ CONNECT_CATALOG_FILE: catalogFile([...rows, '줄이 아님']) });

    const passed = cases.flatMap(([wrong], i) => (wrong ? [] : [(rows[i] as { id: string }).id]));
    expect([...catalog.keys()]).toEqual(passed);
    expect(errors).toEqual([
      ...cases.flatMap(([wrong], i) => (wrong ? [`[api] 서비스 목록의 ${i + 1}번째 줄을 뺐다. 틀린 칸: ${wrong}`] : [])),
      `[api] 서비스 목록의 ${cases.length + 1}번째 줄을 뺐다. 틀린 칸: 줄`,
    ]);
    expect(JSON.stringify([...catalog.values()])).not.toContain('unknownField');
  });

  it('겹치는 id 는 뒤의 것을 뺀다', () => {
    captureErrors();
    const catalog = loadConnectCatalog({ CONNECT_CATALOG_FILE: catalogFile([row('a', { name: '앞' }), row('a', { name: '뒤' })]) });
    expect([...catalog.values()].map((e) => e.card.name)).toEqual(['앞']);
    expect(errors).toEqual(['[api] 서비스 목록의 2번째 줄을 뺐다. 틀린 칸: id']);
  });

  it('300줄까지 읽는다', () => {
    const catalog = loadConnectCatalog({ CONNECT_CATALOG_FILE: catalogFile(Array.from({ length: 300 }, (_, i) => row(`r${i}`))) });
    expect(catalog.size).toBe(300);
  });

  it('값이 비었거나 빈 파일이면 로그 없이 목록이 없다', () => {
    captureErrors();
    for (const env of [{}, { CONNECT_CATALOG_FILE: '' }, { CONNECT_CATALOG_FILE: '/dev/null' }, { CONNECT_CATALOG_FILE: write(' \n') }]) {
      expect(loadConnectCatalog(env).size).toBe(0);
    }
    expect(errors).toEqual([]);
  });

  it('예시 목록은 한 줄도 빠지지 않는다', () => {
    captureErrors();
    const catalog = loadConnectCatalog({ CONNECT_CATALOG_FILE: EXAMPLE_FILE, CONNECT_CATALOG_ICONS_DIR: EXAMPLE_ICONS });
    expect(errors).toEqual([]);
    const entries = [...catalog.values()];
    expect(new Set(entries.map((e) => e.card.category))).toEqual(new Set(CONNECT_CATALOG_CATEGORIES));
    expect(entries.filter((e) => e.card.category === 'travel').length).toBeGreaterThanOrEqual(4);
    expect(entries.some((e) => e.card.builtin)).toBe(true);
    expect(entries.some((e) => !e.card.builtin && !e.card.provider && !e.card.domain)).toBe(true);
    expect(entries.some((e) => e.hosts.length > 1)).toBe(true);
    expect(entries.filter((e) => e.icon)).toHaveLength(1);
    for (const host of entries.flatMap((e) => [...e.hosts, ...(e.card.domain ? [e.card.domain] : [])])) expect(host).toMatch(/(^|\.)example\.com$/);
  });
});

describe('그림 읽기', () => {
  it('64KB 까지의 PNG·WebP 만 싣고, 아니면 그림만 뺀다', () => {
    const icons = join(dir, 'icons');
    mkdirSync(join(icons, 'folder.png'), { recursive: true });
    writeFileSync(join(icons, 'ok.png'), PNG);
    writeFileSync(join(icons, 'ok.webp'), WEBP);
    writeFileSync(join(icons, 'max.png'), Buffer.concat([PNG, Buffer.alloc(64 * 1024 - PNG.length)]));
    writeFileSync(join(icons, 'big.png'), Buffer.concat([PNG, Buffer.alloc(64 * 1024 - PNG.length + 1)]));
    writeFileSync(join(icons, 'text.png'), '<svg/>'.repeat(10));
    writeFileSync(join(icons, 'swapped.webp'), PNG);
    const names = ['ok.png', 'ok.webp', 'max.png', 'big.png', 'text.png', 'swapped.webp', 'gone.png', 'folder.png'];
    const file = catalogFile(names.map((icon, i) => row(`r${i}`, { icon })));
    const load = (iconsDir: string | undefined) => [...loadConnectCatalog({ CONNECT_CATALOG_FILE: file, CONNECT_CATALOG_ICONS_DIR: iconsDir }).values()];

    captureErrors();
    const entries = load(icons);
    expect(entries.map((e) => e.icon?.mime ?? null)).toEqual(['image/png', 'image/webp', 'image/png', null, null, null, null, null]);
    for (const e of entries) {
      if (e.icon) expect(e.card.icon).toMatch(/^[0-9a-f]{16}$/);
      else expect(e.card.icon).toBeNull();
    }
    expect(errors).toEqual([4, 5, 6, 7, 8].map((n) => `[api] 서비스 목록의 ${n}번째 줄은 그림 없이 보인다. 틀린 칸: icon`));

    for (const missing of ['/dev/null', join(dir, 'no-such-dir'), '', undefined]) {
      expect(load(missing).map((e) => e.card.icon)).toEqual(names.map(() => null));
    }
  });
});

describe('API', () => {
  // 사이트 이름은 새로 적지 않고 같은 서비스 표에서 읽는다.
  const [loginSite, groupSite, directSite] = SAME_SERVICE_GROUPS[1]!;
  const rows = [
    row('broad', { domain: 'example.net' }),
    row('narrow', { domain: 'rail.example.net' }),
    row('twin-a', { domain: 'twin.example.org' }),
    row('twin-b', { domain: 'twin.example.org' }),
    row('extra', { domain: 'air.example.com', hosts: ['air.example.org'], icon: 'ok.png' }),
    row('mail', { domain: 'mail.example.com', builtin: 'google' }),
    row('bare'),
    row('alpha', { domain: 'alpha.example' }),
    row('group', { domain: groupSite }),
    row('group-direct', { domain: directSite }),
  ];
  const operator = [
    { id: 'op-a', name: '서버 가', url: 'https://mcp.rail.example.net/mcp', auth: 'oauth' },
    { id: 'op-b', name: '서버 나', url: 'https://rail.example.net/mcp', auth: 'oauth' },
    // `alpha` 줄과 이름만 같고 호스트가 다르다.
    { id: 'op-name', name: '이름 alpha', url: 'https://elsewhere.example/mcp', auth: 'oauth' },
    { id: 'op-air', name: '서버 다', url: 'https://mcp.air.example.org/mcp', auth: 'token' },
  ];
  const saved = process.env.MCP_SERVERS_FILE;
  const vault = { secrets: new FakeSecretVault(), loginStates: new FakeLoginStateStore(), logs: new FakeUseLogReader() };
  const connect = loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c' });
  let h: Harness;
  let partner: string;

  beforeAll(async () => {
    process.env.MCP_SERVERS_FILE = write(JSON.stringify(operator));
    const icons = join(dir, 'api-icons');
    mkdirSync(icons);
    writeFileSync(join(icons, 'ok.png'), PNG);
    h = await createHarness({}, { vault, connect, connectCatalog: loadConnectCatalog({ CONNECT_CATALOG_FILE: catalogFile(rows), CONNECT_CATALOG_ICONS_DIR: icons }) });
    const [applied] = await h.t.db
      .insert(partnerApplications)
      .values({ name: '파트너', kind: 'shop', method: 'mcp', url: 'https://twin.example.org/mcp', description: '설명', contact: 'partner@example.com', status: 'approved' })
      .returning();
    partner = `p-${applied!.id.replaceAll('-', '').slice(-12)}`;
  });
  afterAll(async () => {
    if (saved === undefined) delete process.env.MCP_SERVERS_FILE;
    else process.env.MCP_SERVERS_FILE = saved;
    await h.close();
  });

  const get = (s: Session, url: string, app = h.app) => app.inject({ method: 'GET', url, headers: bearer(s) });
  const list = async (s: Session) => Object.fromEntries((await get(s, '/v1/connect-catalog')).json<ConnectCatalogResponse>().services.map((c) => [c.id, c])) as Record<string, ConnectCatalogService>;
  const linkedOf = async (s: Session) => Object.fromEntries(Object.values(await list(s)).filter((c) => c.linked.length).map((c) => [c.id, c.linked]));
  const features = async (s: Session, app = h.app) => (await get(s, '/v1/features', app)).json<{ connectCatalog: boolean }>().connectCatalog;

  const addMcp = (s: Session, serverId: string, status: 'connected' | 'reconnect' = 'connected') => h.t.db.insert(mcpConnections).values({ userId: s.user.id, serverId, status });
  const addLogin = async (s: Session, site: string) =>
    (await h.t.db.insert(vaultItems).values({ userId: s.user.id, keyId: 'k', kind: 'login', site, username: 'user', record: {} }).returning())[0]!.id;

  /** env 의 파일을 읽는 기본 길로 앱을 하나 더 띄운다. */
  async function booted(env: Record<string, string>, over: Partial<AppDeps> = { vault, connect }) {
    const keys = ['CONNECT_CATALOG_FILE', 'CONNECT_CATALOG_ICONS_DIR'] as const;
    const before = keys.map((k) => process.env[k]);
    for (const k of keys) delete process.env[k];
    Object.assign(process.env, env);
    try {
      const app = buildApp({ db: h.t.db, config: h.config, redis: h.redis, now: () => h.clock.now, ...over });
      await app.ready();
      return app;
    } finally {
      keys.forEach((k, i) => (before[i] === undefined ? delete process.env[k] : (process.env[k] = before[i])));
    }
  }

  it('연결이 없으면 파일의 차례로 나오고, connectable 은 호스트가 맞는 운영자 서버 가운데 앞의 것이다', async () => {
    const me = await newSession(h);
    expect(await features(me)).toBe(true);
    const cards = await list(me);
    expect(Object.keys(cards)).toEqual(rows.map((r) => r.id));
    expect(Object.fromEntries(Object.values(cards).map((c) => [c.id, c.connectable]))).toEqual({
      broad: null, narrow: 'op-a', 'twin-a': partner, 'twin-b': partner, extra: 'op-air', mail: null, bare: null, alpha: null, group: null, 'group-direct': null,
    });
    expect(Object.values(cards).flatMap((c) => c.linked)).toEqual([]);
    expect(cards.bare).toEqual({ id: 'bare', category: 'travel', name: '이름 bare', tagline: '한 줄', icon: null, provider: null, domain: null, builtin: null, linked: [], connectable: null });
  });

  it('연결한 서버는 다시 연결이 필요해도 linked 이고 connectable 이 아니다', async () => {
    const me = await newSession(h);
    await addMcp(me, 'op-air');
    for (const status of ['connected', 'reconnect'] as const) {
      await h.t.db.update(mcpConnections).set({ status }).where(and(eq(mcpConnections.userId, me.user.id), eq(mcpConnections.serverId, 'op-air')));
      expect((await list(me)).extra).toMatchObject({ linked: [{ kind: 'mcp', id: 'op-air' }], connectable: null });
    }
    await addMcp(me, partner);
    const cards = await list(me);
    for (const id of ['twin-a', 'twin-b']) expect(cards[id]).toMatchObject({ linked: [{ kind: 'mcp', id: partner }], connectable: null });
  });

  it('직접 추가한 서버는 연결한 뒤에만 짝이고 connectable 이 되지 않는다', async () => {
    const me = await newSession(h);
    const id = `u-${randomUUID().slice(0, 8)}`;
    await h.t.db.insert(mcpUserServers).values({ id, userId: me.user.id, name: '내 서버', url: 'https://own.alpha.example/mcp', auth: 'none' });
    expect((await list(me)).alpha).toMatchObject({ linked: [], connectable: null });
    await addMcp(me, id);
    expect((await list(me)).alpha).toMatchObject({ linked: [{ kind: 'mcp', id }], connectable: null });
  });

  it('기본 연결 id 와 호스트로 짝짓고 남의 연결은 보이지 않는다', async () => {
    const [me, other] = [await newSession(h), await newSession(h)];
    const [account] = await h.t.db.insert(connections).values({ userId: me.user.id, provider: 'google', accountEmail: 'me@example.com', accountKey: randomUUID() }).returning();
    const sub = await addLogin(me, 'login.alpha.example');
    const deep = await addLogin(me, 'app.rail.example.net');
    const hosts = await addLogin(me, 'air.example.org');
    const twins = await addLogin(me, 'twin.example.org');
    const wide = await addLogin(me, 'shop.example.net');
    // 공개 접미사 아래 이웃, 기본 연결 줄의 주소는 짝이 아니다.
    await addLogin(me, 'beta.example');
    await addLogin(me, 'mail.example.com');
    await addMcp(me, 'op-name');
    const login = (id: string) => [{ kind: 'login', id }];
    expect(await linkedOf(me)).toEqual({
      broad: login(wide),
      narrow: login(deep),
      'twin-a': login(twins),
      'twin-b': login(twins),
      extra: login(hosts),
      mail: [{ kind: 'account', id: account!.id }],
      alpha: login(sub),
    });
    expect(await linkedOf(other)).toEqual({});
    expect((await list(other)).narrow!.connectable).toBe('op-a');
  });

  it('저장한 로그인은 같은 서비스의 다른 사이트 줄과 짝이고, 바로 드는 줄이 있으면 그 줄뿐이다', async () => {
    const me = await newSession(h);
    const own = await addLogin(me, directSite!);
    expect(await linkedOf(me)).toEqual({ 'group-direct': [{ kind: 'login', id: own }] });
    const peerUser = await newSession(h);
    const peer = await addLogin(peerUser, loginSite!);
    expect(await linkedOf(peerUser)).toEqual({ group: [{ kind: 'login', id: peer }], 'group-direct': [{ kind: 'login', id: peer }] });
  });

  it('linked 는 계정, MCP, 로그인 순서다', async () => {
    const me = await newSession(h);
    const login = await addLogin(me, 'air.example.com');
    await addMcp(me, 'op-air');
    expect((await list(me)).extra!.linked).toEqual([{ kind: 'mcp', id: 'op-air' }, { kind: 'login', id: login }]);
  });

  it('소개를 주고, 어느 응답에도 hosts 와 그림 파일 이름이 없다', async () => {
    const me = await newSession(h);
    const detail = await get(me, '/v1/connect-catalog/extra');
    expect(detail.json()).toEqual({ intro: '소개', examples: [example, example, example], abilities: [ability, ability, ability] });
    for (const body of [detail.body, (await get(me, '/v1/connect-catalog')).body]) expect(body).not.toMatch(/hosts|air\.example\.org|ok\.png/);
    expect((await get(me, '/v1/connect-catalog/none')).statusCode).toBe(404);
  });

  it('로그인한 사용자에게 예시 그림을 준다', async () => {
    const me = await newSession(h);
    const app = await booted({ CONNECT_CATALOG_FILE: EXAMPLE_FILE, CONNECT_CATALOG_ICONS_DIR: EXAMPLE_ICONS });
    const card = (await get(me, '/v1/connect-catalog', app)).json<ConnectCatalogResponse>().services.find((c) => c.icon)!;
    const res = await get(me, `/v1/connect-catalog/${card.id}/icon`, app);
    expect(res.statusCode).toBe(200);
    expect(res.headers).toMatchObject({ 'content-type': 'image/png', etag: `"${card.icon}"`, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
    expect(res.rawPayload.subarray(1, 4).toString()).toBe('PNG');
    for (const url of ['/v1/connect-catalog', `/v1/connect-catalog/${card.id}`, `/v1/connect-catalog/${card.id}/icon`]) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    }
    await app.close();
  });

  it('그림 폴더가 /dev/null 이어도 뜨고 줄은 남는다', async () => {
    captureErrors();
    const me = await newSession(h);
    const app = await booted({ CONNECT_CATALOG_FILE: EXAMPLE_FILE, CONNECT_CATALOG_ICONS_DIR: '/dev/null' });
    const { services } = (await get(me, '/v1/connect-catalog', app)).json<ConnectCatalogResponse>();
    expect(services.find((c) => c.id === 'sample-rail')).toMatchObject({ icon: null });
    expect((await get(me, '/v1/connect-catalog/sample-rail/icon', app)).statusCode).toBe(404);
    expect(await features(me, app)).toBe(true);
    await app.close();
  });

  it.each([
    ['없는 파일', () => join(dir, 'no-such.json')],
    ['JSON 이 아닌 파일', () => write('{')],
    ['version 2', () => write(JSON.stringify({ version: 2, services: [row('a')] }))],
    ['services 가 배열이 아닌 파일', () => write(JSON.stringify({ version: 1, services: {} }))],
    ['301줄', () => catalogFile(Array.from({ length: 301 }, (_, i) => row(`r${i}`)))],
    ['1MB 를 넘는 파일', () => write(JSON.stringify({ version: 1, services: [row('a')] }).padEnd(1024 * 1024 + 1))],
  ])('%s 이어도 뜨고, connectCatalog 가 거짓이며 로그가 한 줄이다', async (_, file) => {
    const me = await newSession(h);
    const path = file();
    captureErrors();
    const app = await booted({ CONNECT_CATALOG_FILE: path });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^\[api\] 서비스 목록 파일을 쓰지 않는다: /);
    expect(await features(me, app)).toBe(false);
    expect((await get(me, '/v1/connect-catalog', app)).json()).toEqual({ services: [] });
    await app.close();
  });

  it('연결 기능이나 금고가 꺼져 있으면 connectCatalog 가 거짓이고 목록이 비며 나머지는 404 다', async () => {
    const me = await newSession(h);
    const env = { CONNECT_CATALOG_FILE: EXAMPLE_FILE, CONNECT_CATALOG_ICONS_DIR: EXAMPLE_ICONS };
    for (const over of [{ vault }, { connect }]) {
      const app = await booted(env, over);
      expect(await features(me, app)).toBe(false);
      expect((await get(me, '/v1/connect-catalog', app)).json()).toEqual({ services: [] });
      for (const url of ['/v1/connect-catalog/sample-rail', '/v1/connect-catalog/sample-rail/icon']) expect((await get(me, url, app)).statusCode).toBe(404);
      await app.close();
    }
  });
});
