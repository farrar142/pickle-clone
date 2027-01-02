import { createHmac, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cards, permissionRequests, tasks, users } from '@pickle/db';
import { createTakeoverTx, createTaskCard, permissionChannel, readTakeover } from '@pickle/events';
import { FAKE_LIVE_CONNECTION, fakeTakeoverWorker } from '@pickle/events/testing';
import { LIVE_ACTIVITY_PATH, LIVE_ASK_FULL, LIVE_KILL_CHANNEL, LIVE_SESSIONS_PATH, liveConnKey, liveLeaseKey, takeoverChannel, TAKEOVER_PREPARE, TAKEOVER_VIEWING, liveAskKey, type LiveConnValue, type LiveSessionResponse, type LiveViewResponse } from '@pickle/protocol';
import { FakeMediaRelay } from '@pickle/protocol/testing';
import { loadConfig, type LiveConfig } from '../src/config.js';
import { CoturnRelay } from '../src/liveRelay.js';
import { bearer, createHarness, newSession, TEST_ENV, type Harness, type Session } from './helpers.js';

const LIVE: LiveConfig = { publicUrl: 'https://live.pickle.test', internalToken: 'fake-internal-token', turnUrls: ['turn:turn.example.test:3478'], turnSecret: 'fake-turn-secret', driveSeconds: 900 };

let h: Harness;
const relay = new FakeMediaRelay();

beforeAll(async () => {
  h = await createHarness({ live: LIVE }, { relay });
});
afterAll(async () => {
  await h.close();
});

const call = (s: Session, method: 'GET' | 'POST', url: string) => h.app.inject({ method, url, headers: bearer(s) });
const view = async (s: Session, id: string) => (await call(s, 'GET', `/v1/requests/${id}/live-view`)).json() as LiveViewResponse;
const prepare = (s: Session, id: string) => call(s, 'POST', `/v1/requests/${id}/live-view/prepare`);
const answer = (s: Session, id: string, kind: 'done' | 'dismiss') => call(s, 'POST', `/v1/requests/${id}/takeover/${kind}`);
const internal = (path: string, payload: object, headers: Record<string, string> = {}) =>
  h.app.inject({ method: 'POST', url: path, headers: { authorization: `Bearer ${LIVE.internalToken}`, ...headers }, payload });
const exchange = (token: string) => internal(LIVE_SESSIONS_PATH, { token });
const activity = (requestId: string, session: number, idleMs: number) => internal(LIVE_ACTIVITY_PATH, { requestId, session, idleMs });
const tokenOf = (v: LiveViewResponse) => v.url!.split('#')[1]!;

/** 넘기기를 기다리는 작업 하나와 그 주인. */
async function takeover(o: { capSeconds?: number; conn?: LiveConnValue | null } = {}) {
  const s = await newSession(h);
  const userId = s.user.id;
  await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  const [task] = await h.t.db.insert(tasks).values({ userId, title: '예약', status: 'awaiting_permission' }).returning({ id: tasks.id });
  await createTaskCard(h.t.db, h.redis, { userId, taskId: task!.id, state: { title: '예약', status: 'awaiting_permission', currentLabel: null, startedAt: null, finishedAt: null, steps: [] } });
  const made = await h.t.db.transaction((tx) =>
    createTakeoverTx(tx, { userId, taskId: task!.id, callId: 'call-1', host: 'shop.example', reason: '캡차가 나왔어요', capAt: new Date(Date.now() + (o.capSeconds ?? 3600) * 1000), holdSeconds: 600, driveSeconds: 900 }),
  );
  if (o.conn !== null) await h.redis.set(liveConnKey(made.requestId), JSON.stringify(o.conn ?? FAKE_LIVE_CONNECTION), 'EX', 60);
  return { s, taskId: task!.id, requestId: made.requestId, cardId: made.card.cardId };
}

async function open(t: { s: Session; requestId: string }): Promise<LiveSessionResponse> {
  const res = await exchange(tokenOf(await view(t.s, t.requestId)));
  expect(res.statusCode).toBe(200);
  return res.json() as LiveSessionResponse;
}

/** 마감을 DB 시계로 당긴다(기다리지 않는다). */
const holdIn = (requestId: string, ms: number) =>
  h.t.db.update(permissionRequests).set({ holdUntil: sql`now() + make_interval(secs => ${ms / 1000}::double precision)` }).where(eq(permissionRequests.id, requestId));
const rowOf = async (id: string) => (await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, id)))[0]!;
const cardState = async (id: string) => (await h.t.db.select({ state: cards.state }).from(cards).where(eq(cards.id, id)))[0]!.state as Record<string, unknown>;

/** 채널에 온 메시지를 모은다. `next()` 는 다음 것을 사건으로 기다린다. */
async function listen(channel: string) {
  const sub = h.redis.duplicate();
  const got: string[] = [];
  let wake = () => {};
  sub.on('message', (_c, m) => {
    got.push(m);
    wake();
  });
  await sub.subscribe(channel);
  return {
    got,
    async has(message: string) {
      while (!got.includes(message)) await new Promise<void>((r) => (wake = r));
      sub.disconnect();
    },
  };
}

describe('live-view', () => {
  it('일하는 동안 보기는 내 작업의 컴퓨터가 열려 있을 때만 되고, 조작을 버리는 세션을 준다', async () => {
    const s = await newSession(h);
    const [task] = await h.t.db.insert(tasks).values({ userId: s.user.id, title: '예약', status: 'running' }).returning({ id: tasks.id });
    const id = task!.id;
    const url = `/v1/tasks/${id}/live-view`;
    const taskView = async () => (await call(s, 'GET', url)).json() as LiveViewResponse;
    expect((await taskView()).status).toBe('not_pending');

    const detail = async () => (await call(s, 'GET', `/v1/tasks/${id}`)).json() as { browserView: boolean };
    expect(await detail()).toMatchObject({ browserView: false });
    await h.redis.set(liveLeaseKey(id), '1', 'EX', 60);
    expect(await detail()).toMatchObject({ browserView: true });
    const woken = await listen(takeoverChannel(id));
    expect((await call(s, 'POST', `${url}/prepare`)).statusCode).toBe(202);
    await woken.has(TAKEOVER_PREPARE);
    expect((await taskView()).status).toBe('preparing');
    await h.redis.set(liveConnKey(id), JSON.stringify(FAKE_LIVE_CONNECTION), 'EX', 60);
    const first = (await exchange(tokenOf(await taskView()))).json() as LiveSessionResponse;
    const second = (await exchange(tokenOf(await taskView()))).json() as LiveSessionResponse;
    expect(first).toMatchObject({ requestId: id, viewOnly: true, capped: true });
    expect(second.session).toBeGreaterThan(first.session);

    const other = await newSession(h);
    for (const target of [id, randomUUID(), 'nope']) {
      expect((await call(other, 'GET', `/v1/tasks/${target}/live-view`)).statusCode).toBe(404);
      expect((await call(other, 'POST', `/v1/tasks/${target}/live-view/prepare`)).statusCode).toBe(404);
    }
  });

  it('일하는 동안 직접 조작은 내 작업의 컴퓨터가 열려 있을 때 뜻을 남기고, 열린 요청을 알려 준다', async () => {
    const s = await newSession(h);
    const [task] = await h.t.db.insert(tasks).values({ userId: s.user.id, title: '예약', status: 'running' }).returning({ id: tasks.id });
    const id = task!.id;
    const url = `/v1/tasks/${id}/takeover`;
    expect((await call(s, 'POST', url)).json()).toEqual({ asked: false, requestId: null });
    await h.redis.set(liveLeaseKey(id), '1', 'EX', 60);
    expect((await call(s, 'POST', url)).json()).toEqual({ asked: true, requestId: null });
    expect(await h.redis.exists(liveAskKey(id))).toBe(1);
    await h.redis.set(liveAskKey(id), LIVE_ASK_FULL, 'KEEPTTL');
    expect((await call(s, 'GET', url)).json()).toEqual({ asked: true, requestId: null, full: true });
    await h.t.db.update(tasks).set({ status: 'succeeded' }).where(eq(tasks.id, id));
    expect((await call(s, 'GET', url)).json()).toEqual({ asked: false, requestId: null });

    const t = await takeover();
    const [row] = await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, t.requestId));
    await h.t.db.update(tasks).set({ status: 'awaiting_permission' }).where(eq(tasks.id, row!.taskId!));
    expect((await call(t.s, 'GET', `/v1/tasks/${row!.taskId}/takeover`)).json()).toMatchObject({ requestId: t.requestId });

    const other = await newSession(h);
    expect((await call(other, 'GET', url)).statusCode).toBe(404);
    expect((await call(other, 'POST', url)).statusCode).toBe(404);
  });

  it('MCP 연결 작업은 컴퓨터가 열려 있어도 보기만 되고 직접 조작은 뜻을 남기지 않는다', async () => {
    const s = await newSession(h);
    const [task] = await h.t.db.insert(tasks).values({ userId: s.user.id, title: '연결', status: 'running', mcpServerId: 'u-1' }).returning({ id: tasks.id });
    const id = task!.id;
    await h.redis.set(liveLeaseKey(id), '1', 'EX', 60);
    expect((await call(s, 'POST', `/v1/tasks/${id}/takeover`)).json()).toEqual({ asked: false, requestId: null });
    expect(await h.redis.exists(liveAskKey(id))).toBe(0);
    await h.redis.set(liveConnKey(id), JSON.stringify(FAKE_LIVE_CONNECTION), 'EX', 60);
    expect((await call(s, 'GET', `/v1/tasks/${id}/live-view`)).json()).toMatchObject({ status: 'ready', takeover: false });
  });

  it('보기 세션이 열리면 worker 에게 알린다', async () => {
    const s = await newSession(h);
    const [task] = await h.t.db.insert(tasks).values({ userId: s.user.id, title: '예약', status: 'running' }).returning({ id: tasks.id });
    const id = task!.id;
    await h.redis.set(liveLeaseKey(id), '1', 'EX', 60);
    await h.redis.set(liveConnKey(id), JSON.stringify(FAKE_LIVE_CONNECTION), 'EX', 60);
    const woken = await listen(takeoverChannel(id));
    await exchange(tokenOf((await call(s, 'GET', `/v1/tasks/${id}/live-view`)).json() as LiveViewResponse));
    await woken.has(TAKEOVER_VIEWING);
  });

  it('prepare 가 worker 를 깨우고, 연결이 준비되면 일회용 url 을 준다', async () => {
    const t = await takeover({ conn: null });
    expect((await view(t.s, t.requestId)).status).toBe('preparing');
    const worker = await fakeTakeoverWorker(h.redis, t.requestId);
    expect((await prepare(t.s, t.requestId)).statusCode).toBe(202);
    while (worker.prepared() === 0 || !(await h.redis.exists(liveConnKey(t.requestId)))) await new Promise((r) => setImmediate(r));
    worker.close();
    const v = await view(t.s, t.requestId);
    expect(v).toMatchObject({ status: 'ready', error: null });
    expect(v.url).toMatch(/^https:\/\/live\.pickle\.test\/s\/#[A-Za-z0-9_-]{43}$/);
  });

  it('영상 켜기 실패는 error 이고, 다시 prepare 하면 옛 오류를 지운다', async () => {
    const t = await takeover({ conn: { state: 'error', error: 'start_failed' } });
    expect(await view(t.s, t.requestId)).toEqual({ status: 'error', error: 'start_failed', url: null });
    await prepare(t.s, t.requestId);
    expect((await view(t.s, t.requestId)).status).toBe('preparing');
  });

  it('남의 요청·없는 요청은 404 이고 로그인이 필요하다', async () => {
    const t = await takeover();
    const other = await newSession(h);
    for (const id of [t.requestId, randomUUID(), 'nope']) {
      expect((await call(other, 'GET', `/v1/requests/${id}/live-view`)).statusCode).toBe(404);
      expect((await prepare(other, id)).statusCode).toBe(404);
      expect((await answer(other, id, 'done')).statusCode).toBe(404);
      expect((await answer(other, id, 'dismiss')).statusCode).toBe(404);
    }
    expect((await rowOf(t.requestId)).status).toBe('open');
    expect((await h.app.inject({ method: 'GET', url: `/v1/requests/${t.requestId}/live-view` })).statusCode).toBe(401);
  });

  it('토큰은 한 번·60초이고, 닫히거나 만료된 뒤에는 거절한다', async () => {
    const t = await takeover();
    const token = tokenOf(await view(t.s, t.requestId));
    const keys = await h.redis.keys('live:token:*');
    expect(keys.join()).not.toContain(token);
    expect(Math.max(...(await Promise.all(keys.map((k) => h.redis.ttl(k)))))).toBeLessThanOrEqual(60);
    expect((await exchange(token)).statusCode).toBe(200);
    expect((await exchange(token)).statusCode).toBe(410);
    expect((await exchange('no-such-token')).statusCode).toBe(410);

    const later = tokenOf(await view(t.s, t.requestId));
    await answer(t.s, t.requestId, 'done');
    expect((await exchange(later)).statusCode).toBe(410);
    expect(await view(t.s, t.requestId)).toEqual({ status: 'not_pending', error: null, url: null });

    const expired = await takeover();
    const stale = tokenOf(await view(expired.s, expired.requestId));
    await holdIn(expired.requestId, -1);
    expect((await exchange(stale)).statusCode).toBe(410);
    expect((await view(expired.s, expired.requestId)).status).toBe('not_pending');
  });

  it('worker 가 잃은 요청은 browser_gone', async () => {
    const t = await takeover();
    await h.t.db.update(permissionRequests).set({ status: 'answered', takeover: sql`${permissionRequests.takeover} || '{"result":"lost"}'::jsonb` }).where(eq(permissionRequests.id, t.requestId));
    expect((await view(t.s, t.requestId)).status).toBe('browser_gone');
  });

  it('분당 제한: live-view 30, prepare 10', async () => {
    const t = await takeover({ conn: null });
    const codes = async (n: number, run: () => Promise<{ statusCode: number }>) => {
      const out: number[] = [];
      for (let i = 0; i < n; i++) out.push((await run()).statusCode);
      return out;
    };
    expect((await codes(11, () => prepare(t.s, t.requestId))).slice(-2)).toEqual([202, 429]);
    expect((await codes(31, () => call(t.s, 'GET', `/v1/requests/${t.requestId}/live-view`))).slice(-2)).toEqual([200, 429]);
  });
});

describe('내부 API', () => {
  it('넘겨받기를 확정해 접속 정보·중계 자격·마감을 주고, 다시 붙으면 session 만 올린다', async () => {
    const t = await takeover();
    const woken = await listen(permissionChannel(t.taskId));
    const first = await open(t);
    await woken.has(t.requestId);
    expect(first).toMatchObject({ requestId: t.requestId, session: 1, capped: false, reportEveryMs: 30_000, connection: (FAKE_LIVE_CONNECTION as { connection: unknown }).connection });
    expect(first.remainingMs).toBeGreaterThan(890_000);
    expect(first.ice).toHaveLength(1);
    expect(first.extension!.driveMs).toBe(900_000);
    expect(first.extension!.capInMs).toBeGreaterThan(first.remainingMs - 1000);
    expect(relay.issued.at(-1)).toMatchObject({ userId: t.s.user.id, requestId: t.requestId, expiresAt: new Date((await rowOf(t.requestId)).takeover!.capAt) });
    expect(await cardState(t.cardId)).toMatchObject({ status: 'open', holdUntil: null });
    const second = await open(t);
    expect(second.session).toBe(2);
    expect(second.remainingMs).toBeLessThanOrEqual(first.remainingMs);
  });

  it('조작 시간은 요청에 적힌 값을 쓴다(설정이 바뀌어도)', async () => {
    const t = await takeover();
    await h.t.db.update(permissionRequests).set({ takeoverDriveSeconds: 100 }).where(eq(permissionRequests.id, t.requestId));
    const first = await open(t);
    expect(first).toMatchObject({ reportEveryMs: 10_000 });
    expect(first.extension!.driveMs).toBe(100_000);
  });

  it('LIVE_INTERNAL_TOKEN 이 없으면, 공개 도메인·프록시로 오면 거절하고 토큰을 태우지 않는다', async () => {
    const t = await takeover();
    const token = tokenOf(await view(t.s, t.requestId));
    for (const path of [LIVE_SESSIONS_PATH, LIVE_ACTIVITY_PATH]) {
      expect((await h.app.inject({ method: 'POST', url: path, payload: { token } })).statusCode).toBe(401);
      expect((await internal(path, { token }, { authorization: 'Bearer wrong' })).statusCode).toBe(401);
      expect((await internal(path, { token }, { 'x-forwarded-for': '198.51.100.1' })).statusCode).toBe(404);
      expect((await internal(path, { token }, { host: 'pickle.test' })).statusCode).toBe(404);
      expect((await internal(path, {})).statusCode).toBe(400);
    }
    expect((await exchange(token)).statusCode).toBe(200);
  });

  it('넘겨받기와 만료의 경쟁: 지난 마감은 넘겨받지 못한다', async () => {
    const t = await takeover();
    const token = tokenOf(await view(t.s, t.requestId));
    await holdIn(t.requestId, 0);
    expect((await exchange(token)).statusCode).toBe(410);
    expect((await rowOf(t.requestId)).takeover!.openedAt).toBeNull();
  });

  it('늘리기는 마지막 조작 기준이고 capAt 을 넘지 않으며, 만료 뒤·옛 세션·닫힌 뒤에는 410', async () => {
    const t = await takeover();
    await open(t);
    await holdIn(t.requestId, 100_000);
    const res = await activity(t.requestId, 1, 300_000);
    expect(res.statusCode).toBe(200);
    // 마지막 조작(300초 전) + 900초
    expect((res.json() as { remainingMs: number }).remainingMs).toBeGreaterThan(590_000);
    expect((res.json() as { remainingMs: number }).remainingMs).toBeLessThanOrEqual(600_000);

    await open(t);
    expect((await activity(t.requestId, 1, 0)).statusCode).toBe(410);
    expect((await activity(t.requestId, 2, 0)).statusCode).toBe(200);
    await holdIn(t.requestId, -1);
    expect((await activity(t.requestId, 2, 0)).statusCode).toBe(410);

    const capped = await takeover({ capSeconds: 120 });
    expect(await open(capped)).toMatchObject({ capped: true });
    const c = (await activity(capped.requestId, 1, 0)).json() as { remainingMs: number; capped: boolean };
    expect(c.capped).toBe(true);
    expect(c.remainingMs).toBeLessThanOrEqual(120_000);
    await answer(capped.s, capped.requestId, 'dismiss');
    expect((await activity(capped.requestId, 1, 0)).statusCode).toBe(410);
  });
});

describe('done·dismiss', () => {
  it('두 번·두 기기: 한 번만 answered 이고 live 를 끊는다', async () => {
    const t = await takeover();
    const killed = await listen(LIVE_KILL_CHANNEL);
    const got = await Promise.all([answer(t.s, t.requestId, 'done'), answer(t.s, t.requestId, 'done')]);
    expect(got.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(got.map((r) => (r.json() as { request: string }).request).sort()).toEqual(['answered', 'closed']);
    expect((await answer(t.s, t.requestId, 'dismiss')).json()).toEqual({ request: 'closed' });
    await killed.has(t.requestId);
    expect(await rowOf(t.requestId)).toMatchObject({ status: 'answered', answeredBy: 'app', takeover: { result: 'done' } });
    expect(await readTakeover(h.t.db, t.requestId)).toMatchObject({ result: 'done' });
    expect(await cardState(t.cardId)).toMatchObject({ status: 'done' });
    expect(h.resumes.filter((r) => r.requestId === t.requestId)).toHaveLength(0);
  });

  it('dismiss 는 dismissed 로 닫는다', async () => {
    const t = await takeover();
    expect((await answer(t.s, t.requestId, 'dismiss')).json()).toEqual({ request: 'answered' });
    expect(await rowOf(t.requestId)).toMatchObject({ takeover: { result: 'dismissed' } });
  });
});

describe('로그인이 끊길 때', () => {
  it('정지된 계정은 먼저 받은 토큰을 바꾸지 못한다', async () => {
    const t = await takeover();
    const token = tokenOf(await view(t.s, t.requestId));
    await h.t.db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, t.s.user.id));
    expect((await exchange(token)).statusCode).toBe(410);
  });

  it('로그아웃하면 live 를 끊고, 먼저 받은 토큰은 거절한다', async () => {
    const t = await takeover();
    const token = tokenOf(await view(t.s, t.requestId));
    const killed = await listen(LIVE_KILL_CHANNEL);
    expect((await call(t.s, 'POST', '/v1/auth/logout')).statusCode).toBe(204);
    await killed.has(t.requestId);
    expect((await exchange(token)).statusCode).toBe(410);
    expect((await rowOf(t.requestId)).status).toBe('open');
  });

  it('같은 기기에 다시 로그인하면(세션 교체) 앞 세션의 live 를 끊는다', async () => {
    const t = await takeover();
    const device = (t.s as Session & { deviceId: string }).deviceId;
    const killed = await listen(LIVE_KILL_CHANNEL);
    await newSession(h, device);
    await killed.has(t.requestId);
  });
});

it('토큰·neko 비밀번호·내부 비밀이 로그에 남지 않는다', async () => {
  const lines: string[] = [];
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a) => void lines.push(JSON.stringify(a))));
  const out = vi.spyOn(process.stdout, 'write');
  const t = await takeover();
  const token = tokenOf(await view(t.s, t.requestId));
  await exchange(token);
  await exchange(token);
  await answer(t.s, t.requestId, 'done');
  const all = lines.join() + out.mock.calls.map((c) => String(c[0])).join();
  for (const s of spies) s.mockRestore();
  out.mockRestore();
  for (const secret of [token, 'fake-admin', 'fake-user', LIVE.internalToken]) expect(all).not.toContain(secret);
});

describe('설정·중계', () => {
  it('LIVE_PUBLIC_URL 이 없거나 값이 빠지면 꺼지고, 꺼진 api 는 404', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(loadConfig(TEST_ENV).live).toBeNull();
    expect(loadConfig({ ...TEST_ENV, LIVE_PUBLIC_URL: LIVE.publicUrl }).live).toBeNull();
    expect(loadConfig({ ...TEST_ENV, LIVE_PUBLIC_URL: `${LIVE.publicUrl}/`, LIVE_INTERNAL_TOKEN: 't', LIVE_TURN_URLS: 'turn:a, turn:b', LIVE_TURN_SECRET: 's' }).live).toEqual({ publicUrl: LIVE.publicUrl, internalToken: 't', turnUrls: ['turn:a', 'turn:b'], turnSecret: 's', driveSeconds: 86_400 });
    warn.mockRestore();

    const off = await createHarness();
    const s = await newSession(off);
    expect((await off.app.inject({ method: 'GET', url: `/v1/requests/${randomUUID()}/live-view`, headers: bearer(s) })).statusCode).toBe(404);
    expect((await off.app.inject({ method: 'POST', url: LIVE_SESSIONS_PATH, payload: { token: 'x' } })).statusCode).toBe(404);
    await off.close();
  });

  it('coturn 자격은 만료:userId.requestId 의 HMAC-SHA1', async () => {
    const [ice] = await new CoturnRelay(['turn:a'], 'fake-secret').issue({ userId: 'u', requestId: 'r', expiresAt: new Date(2_000_000_500) });
    expect(ice).toEqual({ urls: ['turn:a'], username: '2000000:u.r', credential: createHmac('sha1', 'fake-secret').update('2000000:u.r').digest('base64') });
  });
});
