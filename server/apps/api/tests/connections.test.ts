// 구글 연결 API(명세 06 §4·§11): 시작한 세션만 끝낼 수 있다. 교환은 worker 몫이라 여기서는 작업이 들어가는 것까지.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { putSealedSetup } from '@pickle/core/connect/setupSealed.js';
import { connectFlows, connections, pendingActions, syncJobs, users, vaultKeys } from '@pickle/db';
import { loadConnectSettings } from '@pickle/protocol';
import { itemBindBytes } from '@pickle/vault';
import { fakeRecord, FakeConnectedVault, FakeLoginStateStore, FakeSecretVault, FakeUseLogReader } from '@pickle/vault/testing';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
const secrets = new FakeSecretVault();
const jobs: unknown[] = [];
const settings = loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_AUTH_URL: 'https://google.test/auth', MICROSOFT_CLIENT_ID: 'm', MICROSOFT_AUTH_URL: 'https://microsoft.test/authorize' });

beforeAll(async () => {
  h = await createHarness({ live: { publicUrl: 'https://live.pickle.test', internalToken: 'fake-internal-token', turnUrls: ['turn:turn.example.test:3478'], turnSecret: 'fake-turn-secret', driveSeconds: 900 } }, {
    vault: { secrets, loginStates: new FakeLoginStateStore(), logs: new FakeUseLogReader() },
    connect: settings,
    connectQueue: { add: (async (_n: string, data: unknown) => void jobs.push(data)) as never },
  });
});
afterAll(() => h.close());

const verifier = () => randomBytes(32).toString('base64url');
const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');

async function newUser() {
  const s = await newSession(h);
  await h.t.db.insert(vaultKeys).values({ userId: s.user.id, keyId: `fake-${s.user.id}`, signPk: 'x', logPk: 'x' });
  return s;
}
type Session = Awaited<ReturnType<typeof newUser>>;
const post = (s: Session, url: string, payload: object) => h.app.inject({ method: 'POST', url, headers: bearer(s), payload });
const callback = (q: Record<string, string>) => h.app.inject({ method: 'GET', url: `/connect/google/callback?${new URLSearchParams(q)}` });

async function started(s: Session) {
  const appVerifier = verifier();
  const res = await post(s, '/v1/connections/google/start', { appChallenge: s256(appVerifier) });
  return { appVerifier, state: new URL(res.json<{ url: string }>().url).searchParams.get('state')!, res };
}

describe('start·callback·complete', () => {
  it('start 는 §4 의 동의 주소를 준다', async () => {
    const { res } = await started(await newUser());
    const url = new URL(res.json<{ url: string }>().url);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ access_type: 'offline', prompt: 'consent', code_challenge_method: 'S256', redirect_uri: 'https://pickle.test/connect/google/callback' });
    expect(url.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.events.owned https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly');
  });

  it('Microsoft 는 제 scope 와 callback 으로 시작하고 흐름에 서비스를 적는다', async () => {
    const s = await newUser();
    const res = await post(s, '/v1/connections/microsoft/start', { appChallenge: s256(verifier()) });
    const url = new URL(res.json<{ url: string }>().url);
    expect(url.origin + url.pathname).toBe('https://microsoft.test/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ prompt: 'select_account', redirect_uri: 'https://pickle.test/connect/microsoft/callback' });
    expect(url.searchParams.get('scope')).toContain('offline_access');
    const [flow] = await h.t.db.select().from(connectFlows).where(eq(connectFlows.state, url.searchParams.get('state')!));
    expect(flow).toMatchObject({ provider: 'microsoft' });
  });

  it('노드를 거치는 배포는 노드가 준 동의 주소와 state 로 시작하고, verifier 를 두지 않는다', async () => {
    Object.assign(secrets, { connected: new FakeConnectedVault().connected });
    try {
      const s = await newUser();
      const { res, state } = await started(s);
      const url = new URL(res.json<{ url: string }>().url);
      expect([url.host, url.searchParams.get('access_type'), url.searchParams.get('code_challenge')]).toEqual(['provider.example', 'offline', null]);
      expect(await h.t.db.select().from(connectFlows).where(eq(connectFlows.state, state))).toMatchObject([{ userId: s.user.id, codeVerifier: 'vault-node' }]);
      expect((await callback({ state, code: 'code-1' })).headers.location).toContain('t=');
    } finally {
      Reflect.deleteProperty(secrets, 'connected');
    }
  });

  it('callback 은 연결을 만들지 않고 표만 내며, 시작한 세션만 한 번 끝낸다', async () => {
    const s = await newUser();
    const { appVerifier, state } = await started(s);
    const back = await callback({ state, code: 'code-1' });
    const ticket = new URL(back.headers.location as string).searchParams.get('t')!;
    expect(back.headers['cache-control']).toBe('no-store');
    expect(await h.t.db.select().from(connections)).toEqual([]);
    expect((await callback({ state, code: 'code-2' })).headers.location).toContain('error=state_expired');

    const other = await newUser();
    expect((await post(other, '/v1/connections/google/complete', { ticket, appVerifier })).statusCode).toBe(404);
    expect((await post(s, '/v1/connections/google/complete', { ticket, appVerifier: verifier() })).statusCode).toBe(404);
    expect(jobs).toEqual([]);
    expect((await post(s, '/v1/connections/google/complete', { ticket, appVerifier })).statusCode).toBe(202);
    expect(jobs).toEqual([{ kind: 'complete', userId: s.user.id, flowState: state }]);
    expect((await post(s, '/v1/connections/google/complete', { ticket, appVerifier })).statusCode).toBe(404);
  });

  it('Android 브라우저는 intent 로 바로 앱에 보내고, 열지 못하면 「앱에서 열기」 페이지로 남는다', async () => {
    const { state } = await started(await newUser());
    const res = await h.app.inject({ method: 'GET', url: `/connect/google/callback?${new URLSearchParams({ state, code: 'c' })}`, headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14)' } });
    const [, ticket, fallback] = /^intent:\/\/pickle\.test\/app\/connect\?t=([^#]+)#Intent;scheme=https;package=app\.pickleclone\.test;S\.browser_fallback_url=([^;]+);end$/.exec(res.headers.location as string)!;
    expect(res.statusCode).toBe(302);
    expect(decodeURIComponent(fallback!)).toBe(`https://pickle.test/app/connect?t=${ticket}`);
  });

  it('거절하면 흐름을 버리고, 시간이 지난 state 는 받지 않는다', async () => {
    const s = await newUser();
    const denied = await started(s);
    expect((await callback({ state: denied.state, error: 'access_denied' })).headers.location).toContain('error=access_denied');
    expect(await h.t.db.select().from(connectFlows).where(eq(connectFlows.state, denied.state))).toEqual([]);
    const late = await started(s);
    h.clock.now += 11 * 60_000;
    expect((await callback({ state: late.state, code: 'c' })).headers.location).toContain('error=state_expired');
    h.clock.now -= 11 * 60_000;
  });

  it('암호화 키와 접근이 있어야 시작한다', async () => {
    const bare = await newSession(h);
    expect((await post(bare, '/v1/connections/google/start', { appChallenge: s256('x') })).json()).toMatchObject({ error: { code: 'key_required' } });
    const s = await newUser();
    secrets.off.add(s.user.id);
    expect((await post(s, '/v1/connections/google/start', { appChallenge: s256('x') })).json()).toMatchObject({ error: { code: 'access_off' } });
  });
});

describe('네이버 카드', () => {
  it('구글 시작에 쓰지 못한다', async () => {
    const s = await newUser();
    const [action] = await h.t.db.insert(pendingActions).values({ userId: s.user.id, kind: 'connect', payload: { provider: 'naver' } }).returning({ id: pendingActions.id });
    expect((await post(s, '/v1/connections/google/start', { appChallenge: s256(verifier()), actionId: action!.id })).statusCode).toBe(400);
  });
});

describe('연결 바꾸기·끊기', () => {
  async function connectionOf(s: Session) {
    const [row] = await h.t.db.insert(connections).values({ userId: s.user.id, provider: 'google', accountEmail: 'me@example.com', accountKey: `google:${s.user.id}`, granted: { mail: true, calendar: false }, mailOn: true }).returning();
    await h.t.db.insert(syncJobs).values({ connectionId: row!.id, kind: 'first', status: 'reading' });
    return row!.id;
  }
  const sync = (id: string) => h.t.db.select({ status: syncJobs.status }).from(syncJobs).where(eq(syncJobs.connectionId, id));

  it('메일을 끄면 읽기를 취소하고, 허용하지 않은 것은 켜지 못한다. 남의 연결은 404', async () => {
    const s = await newUser();
    const id = await connectionOf(s);
    const patch = (who: Session, payload: object) => h.app.inject({ method: 'PATCH', url: `/v1/connections/${id}`, headers: bearer(who), payload });
    expect((await patch(await newUser(), { mailOn: false })).statusCode).toBe(404);
    expect((await patch(s, { calendarOn: true })).statusCode).toBe(409);
    await h.t.db.update(connections).set({ cursors: { keep: 1, watch: { mail: { position: { h: '1' } }, calendar: { t: 1 } } } }).where(eq(connections.id, id));
    expect((await patch(s, { mailOn: false })).json()).toMatchObject({ mailOn: false, granted: { mail: true, calendar: false }, sync: { status: 'cancelled' } });
    // 자동화의 메일 확인 위치만 버린다(명세 11 §7).
    const [after] = await h.t.db.select({ cursors: connections.cursors }).from(connections).where(eq(connections.id, id));
    expect(after!.cursors).toEqual({ keep: 1, watch: { calendar: { t: 1 } } });
    expect((await patch(s, { mailOn: true })).json()).toMatchObject({ sync: { status: 'queued' } });
  });

  it('뒤늦게 켠 몫의 첫 읽기가 없었으면 줄 세우고, 읽은 몫은 다시 읽지 않는다', async () => {
    const s = await newUser();
    const [row] = await h.t.db.insert(connections).values({ userId: s.user.id, provider: 'google', accountEmail: 'me@example.com', accountKey: `google:${s.user.id}`, granted: { mail: true, calendar: true }, mailOn: false, calendarOn: true, cursors: { mail: null, read: { mail: false, calendar: true } } }).returning();
    await h.t.db.insert(syncJobs).values({ connectionId: row!.id, kind: 'first', status: 'done' });
    const patch = (payload: object) => h.app.inject({ method: 'PATCH', url: `/v1/connections/${row!.id}`, headers: bearer(s), payload });
    await patch({ calendarOn: false });
    await patch({ calendarOn: true });
    expect(await sync(row!.id)).toHaveLength(1);
    expect((await patch({ mailOn: true })).json()).toMatchObject({ sync: { status: 'queued' } });
    expect(await sync(row!.id)).toHaveLength(2);
  });

  it('DELETE 는 「끊는중」으로 바꾸고 작업을 넣는다', async () => {
    const s = await newUser();
    const id = await connectionOf(s);
    jobs.length = 0;
    const res = await h.app.inject({ method: 'DELETE', url: `/v1/connections/${id}?memories=delete`, headers: bearer(s) });
    expect(res.statusCode).toBe(202);
    expect(jobs).toEqual([{ kind: 'disconnect', userId: s.user.id, connectionId: id, deleteMemories: true }]);
    expect(await sync(id)).toEqual([{ status: 'cancelled' }]);
    const list = await h.app.inject({ method: 'GET', url: '/v1/connections', headers: bearer(s) });
    expect(list.json()).toMatchObject({ available: ['google', 'microsoft', 'naver'], connections: [{ id, status: 'disconnecting' }] });
  });

  it('같은 서비스의 계정은 함께 끊고, 다른 서비스는 둔다', async () => {
    const s = await newUser();
    const first = await connectionOf(s);
    const add = async (provider: 'google' | 'naver') => (await h.t.db.insert(connections).values({ userId: s.user.id, provider, accountEmail: 'second@example.test', accountKey: `${provider}:${s.user.id}-2` }).returning({ id: connections.id }))[0]!.id;
    const second = await add('google');
    const other = await add('naver');
    jobs.length = 0;
    expect((await h.app.inject({ method: 'DELETE', url: `/v1/connections/${first}`, headers: bearer(s) })).statusCode).toBe(202);
    expect((jobs as Array<{ connectionId: string }>).map((j) => j.connectionId).sort()).toEqual([first, second].sort());
    const rows = await h.t.db.select({ id: connections.id, status: connections.status }).from(connections).where(eq(connections.userId, s.user.id));
    expect(rows.find((r) => r.id === other)!.status).toBe('connected');
  });
});

describe('네이버', () => {
  it('주소·기록·서명을 확인하고 흐름 행에 둔 채 작업에는 흐름 id 만 싣는다', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const s = await newSession(h);
    const keyId = `fake-${s.user.id}`;
    await h.t.db.insert(vaultKeys).values({ userId: s.user.id, keyId, signPk: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url'), logPk: 'x' });
    const record = fakeRecord({ id: `record-${keyId}`, userId: s.user.id, keyId });
    const bind = sign(null, itemBindBytes({ userId: s.user.id, recordIds: [record.id], sites: ['naver.com'], allowPlain: false }), privateKey).toString('base64url');
    const submit = (body: object) => post(s, '/v1/connections/naver', { email: 'Me', record, bind, ...body });

    expect((await submit({ email: 'me@example.com' })).json()).toMatchObject({ error: { code: 'invalid_email' } });
    expect((await submit({ bind: 'x' })).json()).toMatchObject({ error: { code: 'bad_bind' } });
    expect((await submit({ password: 'plain' })).statusCode).toBe(400);
    jobs.length = 0;
    expect((await submit({})).statusCode).toBe(202);
    const [flow] = await h.t.db.select().from(connectFlows).where(eq(connectFlows.userId, s.user.id));
    expect(JSON.parse(flow!.code!)).toEqual({ email: 'me@naver.com', record, bind });
    expect(jobs).toEqual([{ kind: 'complete', userId: s.user.id, flowState: flow!.state }]);

    // 노드만 여는 기록은 노드를 거치는 서버만 받는다.
    const held = fakeRecord({ id: `held-${keyId}`, userId: s.user.id, keyId, kind: 'app_password' });
    const heldBind = sign(null, itemBindBytes({ userId: s.user.id, recordIds: [held.id], sites: ['naver.com'], allowPlain: false }), privateKey).toString('base64url');
    const naverNode = async () => (await h.app.inject({ method: 'GET', url: '/v1/connections', headers: bearer(s) })).json<{ naverNode?: boolean }>().naverNode;
    expect([await naverNode(), (await submit({ record: held, bind: heldBind })).statusCode]).toEqual([undefined, 400]);
    Object.assign(secrets, { connected: new FakeConnectedVault().connected });
    try {
      expect([await naverNode(), (await submit({ record: held, bind: heldBind })).statusCode]).toEqual([true, 202]);
    } finally {
      Reflect.deleteProperty(secrets, 'connected');
    }
  });
});

describe('네이버 설정 맡기기', () => {
  it('켠 서버만 목록에 알리고 받는다. 키와 접근이 있어야 작업을 줄 세운다', async () => {
    const s = await newUser();
    const list = async () => (await h.app.inject({ method: 'GET', url: '/v1/connections', headers: bearer(s) })).json<{ naverSetup?: { taskId: string | null } }>().naverSetup;
    const publicKey = 'A'.repeat(43);
    const ask = () => post(s, '/v1/connections/naver/setup', { publicKey });
    expect([await list(), (await ask()).statusCode]).toEqual([undefined, 404]);

    settings.naverSetup = { mailSettingsUrl: 'https://mail.example/settings', securityUrl: 'https://id.example/security' };
    try {
      expect(await list()).toEqual({ taskId: null });
      jobs.length = 0;
      const first = await ask();
      expect(first.statusCode).toBe(202);
      const { taskId } = first.json<{ taskId: string }>();
      expect(first.json()).toEqual({ taskId, publicKey });
      expect((await post(s, '/v1/connections/naver/setup', {})).statusCode).toBe(400);
      // 다른 휴대폰이 다시 눌러도 처음 부탁한 키가 남는다.
      expect((await post(s, '/v1/connections/naver/setup', { publicKey: 'B'.repeat(43) })).json()).toEqual({ taskId, publicKey });

      const sealedUrl = { method: 'GET' as const, url: `/v1/connections/naver/setup/${taskId}`, headers: bearer(s) };
      expect((await h.app.inject(sealedUrl)).statusCode).toBe(404);
      const sealed = { email: null, enc: 'e', ct: 'c', connectionId: null };
      await putSealedSetup(h.redis, { userId: s.user.id, taskId, cardId: 'card', sealed });
      expect((await h.app.inject(sealedUrl)).json()).toEqual(sealed);
      expect((await h.app.inject({ ...sealedUrl, headers: bearer(await newSession(h)) })).statusCode).toBe(404);
      expect((await h.app.inject({ ...sealedUrl, method: 'DELETE' })).statusCode).toBe(204);
      expect((await h.app.inject(sealedUrl)).statusCode).toBe(404);
      expect(jobs).toEqual([{ kind: 'naver_setup', userId: s.user.id, taskId }]);
      // 진행 중인 설정 작업은 하나이고 목록에 싣는다(취소할 때 쓴다).
      expect([(await ask()).json(), jobs.length, await list()]).toEqual([{ taskId, publicKey }, 1, { taskId }]);
      secrets.off.add(s.user.id);
      expect((await ask()).json()).toMatchObject({ error: { code: 'access_off' } });
    } finally {
      delete settings.naverSetup;
    }
  });
});

describe('연결의 공개 범위', () => {
  it('기본은 「말하지 않음」이고, 좁히거나 끊으면 share_version 이 오른다', async () => {
    const s = await newUser();
    const [c] = await h.t.db.insert(connections).values({ userId: s.user.id, provider: 'google', accountEmail: 'a@example.test', accountKey: `share-${s.user.id}` }).returning({ id: connections.id });
    const patch = (payload: object) => h.app.inject({ method: 'PATCH', url: `/v1/connections/${c!.id}`, headers: bearer(s), payload });
    const version = async () => (await h.t.db.select({ v: users.shareVersion }).from(users).where(eq(users.id, s.user.id)))[0]!.v;
    const listed = await h.app.inject({ method: 'GET', url: '/v1/connections', headers: bearer(s) });
    expect(listed.json<{ connections: Array<{ peerShare: string }> }>().connections[0]!.peerShare).toBe('never');
    const before = await version();

    for (const bad of [{ peerShare: 'all' }, { peerShare: true }, { mailOn: 'by_level' }]) expect((await patch(bad)).statusCode).toBe(400);

    // 동작별 설정(명세 21 §7): 처음 값은 초대 응답만 묻고, 보낸 칸만 바뀐다. 휴대폰 캘린더는 따로 둔다.
    const defaults = { eventAdd: 'allow', eventChange: 'allow', eventDelete: 'allow', inviteReply: 'ask', mailOrganize: 'allow', mailTrash: 'ask', driveUpload: 'ask', driveEdit: 'ask' };
    for (const bad of [{ actions: {} }, { actions: { eventAdd: 'never' } }, { actions: { mailSend: 'allow' } }]) expect((await patch(bad)).statusCode).toBe(400);
    await patch({ actions: { eventAdd: 'ask' } });
    expect((await patch({ actions: { inviteReply: 'allow' } })).json()).toMatchObject({ actions: { ...defaults, eventAdd: 'ask', inviteReply: 'allow' } });
    const phone = await h.app.inject({ method: 'PATCH', url: '/v1/connections/phone', headers: bearer(s), payload: { actions: { eventDelete: 'ask' } } });
    expect(phone.json()).toEqual({ phoneActions: { ...defaults, eventDelete: 'ask' } });
    expect((await h.app.inject({ method: 'GET', url: '/v1/connections', headers: bearer(s) })).json()).toMatchObject({ phoneActions: { eventDelete: 'ask' } });
    expect((await patch({ peerShare: 'by_level' })).json()).toMatchObject({ peerShare: 'by_level' });
    expect(await version()).toBe(before);
    expect((await patch({ peerShare: 'never' })).json()).toMatchObject({ peerShare: 'never' });
    expect(await version()).toBe(before + 1);

    expect((await h.app.inject({ method: 'DELETE', url: `/v1/connections/${c!.id}`, headers: bearer(s) })).statusCode).toBe(202);
    expect(await version()).toBe(before + 2);
  });
});
