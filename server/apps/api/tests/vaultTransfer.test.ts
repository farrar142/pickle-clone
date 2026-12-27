import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { authIdentities, sessions, vaultKeys } from '@pickle/db';
import { keyProofBytes } from '@pickle/vault';
import { deviceKeys, FakeLoginStateStore, FakeSecretVault, FakeUseLogReader, signed } from '@pickle/vault/testing';
import { loadConfig } from '../src/config.js';
import type { NoticeMailJob } from '@pickle/queues';
import { MailError, MemoryMailSender } from '../src/mail/sender.js';
import { announceSignInCut, cutSignIns } from '../src/password/cut.js';
import { appPair, bearer, createHarness, login, newInvite, TEST_ENV, type Harness, type Session } from './helpers.js';
import { TestWs } from './wsClient.js';

const config = loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,password', MAIL_PRESET: 'custom', MAIL_HOST: 'mail.test', MAIL_PORT: '25', MAIL_TLS: 'none', MAIL_FROM: 'pickle@pickle.test', MAIL_DAILY_CAP: '100000' });
const mail = new MemoryMailSender();
/** 큐에 맡긴 알림. `mailDown` 이면 메일 큐에 넣기가 실패한다. */
const notices: Array<{ name: string; data: Record<string, unknown>; jobId: string | undefined }> = [];
const queued = async (name: string, data: object, opts?: { jobId?: string }) => (notices.push({ name, data: { ...data }, jobId: opts?.jobId }), undefined as never);
let mailQueueDown = false;
let runMail: (job: NoticeMailJob) => Promise<void>;
let h: Harness;
let base: string;

beforeAll(async () => {
  h = await createHarness(
    { loginMethods: config.loginMethods, password: config.password },
    {
      mailSender: mail,
      vault: { secrets: new FakeSecretVault(), loginStates: new FakeLoginStateStore(), logs: new FakeUseLogReader() },
      noticeQueue: { add: queued },
      noticeMailQueue: { add: async (name, data, opts) => (mailQueueDown ? Promise.reject(new Error('redis')) : queued(name, data, opts)) },
      noticeMails: (run) => ((runMail = run), { close: async () => {} }),
    },
  );
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = h.app.server.address();
  base = `ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterAll(async () => {
  await h.close();
});

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const call = (s: Session, method: Method, url: string, payload?: object, ip?: string) =>
  h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}), ...(ip ? { remoteAddress: ip } : {}) });
const sessionIdOf = (s: Session) => (JSON.parse(Buffer.from(s.accessToken.split('.')[1]!, 'base64url').toString()) as { sid: string }).sid;

/** 같은 계정의 새 기기 로그인. */
async function signIn(sub: string, o: { invite?: boolean; deviceId?: string } = {}): Promise<Session> {
  const { verifier, challenge } = appPair();
  const r = await login(h, { challenge, sub, ...(o.invite ? { inviteToken: (await newInvite(h)).token } : {}) });
  const res = await h.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: { ticket: r.ticket, appVerifier: verifier, device: { id: o.deviceId ?? randomUUID(), model: 'Pixel', appVersion: '1.0' } } });
  expect(res.statusCode).toBe(200);
  return res.json() as Session;
}

async function putKey(s: Session): Promise<string> {
  const d = deviceKeys(randomBytes(32));
  const { challenge } = (await call(s, 'POST', '/v1/vault/key/challenge', {})).json() as { challenge: string };
  const keys = { signPk: d.signPk.toString('base64url'), logPk: d.logPk.toString('base64url') };
  const res = await call(s, 'POST', '/v1/vault/key', { ...keys, challenge, proof: signed(d, '', keyProofBytes({ userId: s.user.id, challenge, ...keys })).sig });
  expect(res.statusCode).toBe(200);
  return d.keyId;
}

/** 키를 올린 계정의 두 기기: `n` 은 새 기기, `k` 는 키를 가진 기기. */
async function pair() {
  const sub = `transfer-${randomUUID()}`;
  const k = await signIn(sub, { invite: true });
  const keyId = await putKey(k);
  return { sub, k, n: await signIn(sub), keyId };
}

const sealedFor = (keyId: string) => ({ keyId, enc: randomBytes(32).toString('base64url'), ct: randomBytes(48).toString('base64url') });
const create = (s: Session, ip?: string) => call(s, 'POST', '/v1/vault/transfers', { model: 'iPhone 15' }, ip);
async function created(s: Session): Promise<string> {
  const res = await create(s);
  expect(res.statusCode).toBe(200);
  return (res.json() as { requestId: string }).requestId;
}
const claim = (s: Session, id: string, ip?: string) => call(s, 'POST', `/v1/vault/transfers/${id}/claim`, undefined, ip);
const upload = (s: Session, id: string, body: object) => call(s, 'PUT', `/v1/vault/transfers/${id}/sealed`, body);
const download = (s: Session, id: string) => call(s, 'GET', `/v1/vault/transfers/${id}/sealed`);
const cancel = (s: Session, id: string) => call(s, 'DELETE', `/v1/vault/transfers/${id}`);
const codes = (...res: Array<{ statusCode: number }>) => res.map((r) => r.statusCode);

const signalsOf = async (s: Session) => {
  const ws = await TestWs.connect(`${base}/v1/ws`, s.accessToken);
  await ws.waitForFrame('hello');
  const next = (n: number) => ws.until(() => {
    const got = ws.frames.filter((f) => f.type === 'transfer.changed');
    return got.length >= n ? got.map((f) => ({ ...f.payload, numbered: f.id !== undefined })) : undefined;
  });
  return { ws, next };
};

it('만들고 선점하고 올리면 만든 세션이 한 번만 내려받고, 계정에 알린다', async () => {
  const { k, n, keyId } = await pair();
  const email = `owner-${randomUUID()}@example.com`;
  await h.t.db.insert(authIdentities).values({ userId: k.user.id, provider: 'password', subject: email, email });
  const signals = await signalsOf(n);
  const logged: unknown[] = [];
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a)));
  try {
    const made = await create(n, '198.51.100.1');
    expect(made.json()).toEqual({ requestId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), expiresAt: new Date(h.clock.now + 40_000).toISOString() });
    const id = (made.json() as { requestId: string }).requestId;
    const early = await download(n, id);
    expect([early.statusCode, early.json()]).toEqual([202, { state: 'waiting' }]);

    const claimed = await claim(k, id, '203.0.113.9');
    expect(claimed.json()).toEqual({ model: 'iPhone 15', signedInAt: new Date(h.clock.now).toISOString(), differentNetwork: true });
    expect((await download(n, id)).json()).toEqual({ state: 'claimed' });

    const sealed = sealedFor(keyId);
    expect((await upload(k, id, sealed)).statusCode).toBe(204);
    expect(await h.redis.pttl(`pickle:vault:transfer:${k.user.id}`)).toBeLessThanOrEqual(120_000);
    const got = await download(n, id);
    expect([got.statusCode, got.json(), got.headers['cache-control']]).toEqual([200, sealed, 'no-store']);
    expect((await download(n, id)).statusCode).toBe(404);
    expect(await h.redis.exists(`pickle:vault:transfer:${k.user.id}`)).toBe(0);

    expect(await signals.next(2)).toEqual([
      { requestId: id, state: 'claimed', numbered: false },
      { requestId: id, state: 'sealed', numbered: false },
    ]);
    const userId = k.user.id;
    expect(notices.filter((job) => job.data.userId === userId)).toEqual([
      { name: 'record', data: { kind: 'record', userId, requestId: id, keyId, model: 'iPhone 15' }, jobId: `record-${id}` },
      { name: 'push', data: { kind: 'push', userId, requestId: id }, jobId: `push-${id}` },
      { name: 'mail', data: { userId, requestId: id }, jobId: `mail-${id}` },
    ]);
    await runMail({ userId, requestId: id });
    const sentMail = mail.sent.filter((m) => m.to === email);
    expect(sentMail.map((m) => m.subject)).toEqual(['새 기기가 보관함 키를 가져갔어요']);
    expect(sentMail[0]!.text).toContain('새 키를 만들고, 저장했던 비밀번호를 사이트에서 바꿔 주세요');
    // 금고 줄은 worker 가 적는다.
    await h.t.db.update(vaultKeys).set({ takenByModel: 'iPhone 15', takenAt: new Date(h.clock.now) }).where(eq(vaultKeys.userId, userId));
    expect((await call(k, 'GET', '/v1/vault')).json()).toMatchObject({ key: { takenBy: { model: 'iPhone 15', at: new Date(h.clock.now).toISOString() } } });

    const text = JSON.stringify(logged);
    for (const secret of [sealed.enc, sealed.ct, id, email]) expect(text).not.toContain(secret);
  } finally {
    for (const spy of spies) spy.mockRestore();
    await signals.ws.close();
  }
  // 새 키를 만들면 그 줄은 없어진다.
  await putKey(k);
  expect((await h.t.db.select().from(vaultKeys).where(eq(vaultKeys.userId, k.user.id)))[0]).toMatchObject({ takenAt: null, takenByModel: null });
});

it('로그인한 지 오래된 세션은 다시 로그인해야 만든다', async () => {
  const { sub, n } = await pair();
  await h.redis.del(`pickle:fresh-login:${sessionIdOf(n)}`);
  const stale = await create(n);
  expect([stale.statusCode, stale.json()]).toMatchObject([403, { error: { code: 'reauth_required' } }]);
  expect((await create(await signIn(sub))).statusCode).toBe(200);
});

it('선점하지 않으면 40초, 선점하면 2분 뒤에 끝난다', async () => {
  const { k, n, keyId } = await pair();
  const waiting = await created(n);
  h.clock.now += 40_000;
  expect(codes(await claim(k, waiting), await download(n, waiting), await cancel(n, waiting))).toEqual([404, 404, 404]);

  const claimed = await created(n);
  h.clock.now += 39_999;
  expect((await claim(k, claimed)).statusCode).toBe(200);
  h.clock.now += 119_999;
  expect((await download(n, claimed)).statusCode).toBe(202);
  h.clock.now += 1;
  expect(codes(await upload(k, claimed, sealedFor(keyId)), await download(n, claimed))).toEqual([404, 404]);
});

it('새 요청은 앞의 것을 취소하고, 선점된 요청을 만든 세션은 다시 만들지 못한다', async () => {
  const { sub, k, n, keyId } = await pair();
  const signals = await signalsOf(k);
  const first = await created(n);
  const second = await created(n);
  expect(codes(await claim(k, first), await claim(k, second))).toEqual([404, 200]);
  const busy = await create(n);
  expect([busy.statusCode, busy.json()]).toMatchObject([409, { error: { code: 'transfer_busy' } }]);
  expect((await download(n, second)).statusCode).toBe(202);

  // 다른 기기의 새 요청은 선점된 것도 취소한다.
  const other = await signIn(sub);
  await created(other);
  expect(codes(await upload(k, second, sealedFor(keyId)), await download(n, second))).toEqual([404, 404]);
  expect(await signals.next(2)).toMatchObject([
    { requestId: second, state: 'claimed' },
    { requestId: second, state: 'cancelled' },
  ]);
  await signals.ws.close();
});

it('선점·올리기·내려받기는 동시에 와도 한 번만 된다', async () => {
  const { sub, k, n, keyId } = await pair();
  const k2 = await signIn(sub);
  const id = await created(n);
  expect((await claim(n, id)).statusCode).toBe(403);
  const [a, b] = await Promise.all([claim(k, id), claim(k2, id)]);
  expect(codes(a!, b!).sort()).toEqual([200, 409]);
  const winner = a!.statusCode === 200 ? k : k2;
  const loser = winner === k ? k2 : k;
  expect((await claim(loser, id)).statusCode).toBe(409);
  expect(codes(await upload(loser, id, sealedFor(keyId)), await download(loser, id), await cancel(loser, id))).toEqual([404, 404, 404]);

  const uploads = await Promise.all([upload(winner, id, sealedFor(keyId)), upload(winner, id, sealedFor(keyId))]);
  expect(codes(...uploads).sort()).toEqual([204, 409]);
  // 만든 세션만 꺼낸다.
  expect((await download(winner, id)).statusCode).toBe(404);
  const downloads = await Promise.all([download(n, id), download(n, id)]);
  expect(codes(...downloads).sort()).toEqual([200, 404]);
});

it('다른 계정의 요청은 없는 것이다', async () => {
  const { k, n } = await pair();
  const { k: stranger, keyId: strangerKey } = await pair();
  const id = await created(n);
  expect(codes(await claim(stranger, id), await download(stranger, id), await cancel(stranger, id))).toEqual([404, 404, 404]);
  expect((await claim(k, id)).statusCode).toBe(200);
  expect((await upload(stranger, id, sealedFor(strangerKey))).statusCode).toBe(404);
  expect((await download(n, id)).statusCode).toBe(202);
});

it('만든 세션과 선점한 세션이 취소한다', async () => {
  const { k, n } = await pair();
  const mine = await created(n);
  expect(codes(await cancel(n, mine), await claim(k, mine))).toEqual([204, 404]);
  const taken = await created(n);
  expect(codes(await claim(k, taken), await cancel(k, taken), await download(n, taken))).toEqual([200, 204, 404]);
});

it('응답을 못 받은 선점자의 선점과 같은 값의 올리기는 다시 성공한다', async () => {
  const { k, n, keyId } = await pair();
  const id = await created(n);
  const first = await claim(k, id);
  h.clock.now += 1_000;
  const again = await claim(k, id);
  expect([again.statusCode, again.json()]).toEqual([200, first.json()]);
  const sealed = sealedFor(keyId);
  expect(codes(await upload(k, id, sealed), await upload(k, id, sealed), await upload(k, id, sealedFor(keyId)))).toEqual([204, 204, 409]);
  expect((await claim(k, id)).statusCode).toBe(200);
  expect((await download(n, id)).json()).toEqual(sealed);
});

it('모델 이름의 제어 문자·방향 제어 문자·짝 없는 surrogate 는 400', async () => {
  const { n } = await pair();
  for (const model of ['x\u0000', 'a\ud800', 'a\nb', 'a\u202eb', 'a\u2028b']) {
    const res = await call(n, 'POST', '/v1/vault/transfers', { model });
    expect([model, res.statusCode]).toEqual([model, 400]);
  }
  expect((await call(n, 'POST', '/v1/vault/transfers', { model: '지은의 📱' })).statusCode).toBe(200);
});

it('로그인 시각이 아닌 표시는 지금을 로그인 시각으로 본다', async () => {
  const { k, n } = await pair();
  await h.redis.set(`pickle:fresh-login:${sessionIdOf(n)}`, '1', 'EX', 300);
  const id = await created(n);
  expect((await claim(k, id)).json()).toMatchObject({ signedInAt: new Date(h.clock.now).toISOString() });
});

it('알림을 맡기지 못하면 값을 두고, 메일은 보낼 때까지 다시 하며 꺼내지 않은 요청은 보내지 않는다', async () => {
  const { k, n, keyId } = await pair();
  const userId = k.user.id;
  const email = `owner-${randomUUID()}@example.com`;
  await h.t.db.insert(authIdentities).values({ userId, provider: 'password', subject: email, email });
  const id = await created(n);
  await claim(k, id);
  const sealed = sealedFor(keyId);
  await upload(k, id, sealed);
  await expect(runMail({ userId, requestId: id })).rejects.toThrow('transfer_pending');
  mailQueueDown = true;
  try {
    expect((await download(n, id)).statusCode).toBe(500);
  } finally {
    mailQueueDown = false;
  }
  expect((await download(n, id)).json()).toEqual(sealed);

  mail.failure = new MailError('connect');
  try {
    await expect(runMail({ userId, requestId: id })).rejects.toThrow('mail_not_sent');
  } finally {
    mail.failure = null;
  }
  await runMail({ userId, requestId: id });
  await runMail({ userId, requestId: randomUUID() });
  expect(mail.sent.filter((m) => m.to === email)).toHaveLength(1);
});

describe('요청을 지우는 일', () => {
  const sealedRequest = async () => {
    const p = await pair();
    const id = await created(p.n);
    await claim(p.k, id);
    expect((await upload(p.k, id, sealedFor(p.keyId))).statusCode).toBe(204);
    return { ...p, id };
  };
  const left = (userId: string) => h.redis.exists(`pickle:vault:transfer:${userId}`);

  it('로그아웃', async () => {
    const { k, n, id } = await sealedRequest();
    expect((await call(k, 'POST', '/v1/auth/logout')).statusCode).toBe(204);
    expect([await left(n.user.id), (await download(n, id)).statusCode]).toEqual([0, 404]);
  });

  it('세션 끊기(재설정·account logout 이 지나는 길)', async () => {
    const { k } = await sealedRequest();
    const ids = await h.t.db.transaction((tx) => cutSignIns(tx, k.user.id, new Date(h.clock.now)));
    await announceSignInCut(h.t.db, h.redis, k.user.id, ids);
    expect(await left(k.user.id)).toBe(0);
    expect(await h.t.db.select().from(sessions).where(and(eq(sessions.userId, k.user.id), eq(sessions.id, sessionIdOf(k))))).toMatchObject([{ revokedAt: expect.any(Date) }]);
  });

  it('갱신 토큰 재사용', async () => {
    const { k, n, keyId } = await pair();
    const refresh = () => h.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: k.refreshToken } });
    expect((await refresh()).statusCode).toBe(200);
    h.clock.now += (h.config.refreshGraceSeconds + 1) * 1000;
    const id = await created(n);
    await claim(k, id);
    await upload(k, id, sealedFor(keyId));
    expect((await refresh()).statusCode).toBe(401);
    expect(await left(k.user.id)).toBe(0);
  });

  it.each([
    ['같은 사용자', true],
    ['다른 사용자', false],
  ])('같은 기기의 로그인(%s)', async (_who, same) => {
    const deviceId = randomUUID();
    const sub = `device-${randomUUID()}`;
    const owner = await signIn(sub, { invite: true, deviceId });
    await putKey(owner);
    await created(await signIn(sub));
    expect(await left(owner.user.id)).toBe(1);
    await signIn(same ? sub : `device-${randomUUID()}`, { invite: !same, deviceId });
    expect(await left(owner.user.id)).toBe(0);
  });

  it('새 키', async () => {
    const { k, n, id } = await sealedRequest();
    await putKey(k);
    expect([await left(k.user.id), (await download(n, id)).statusCode]).toEqual([0, 404]);
  });
});

it('정해 둔 필드만 작은 본문으로 받고, 키가 다른 봉인은 거절한다', async () => {
  const { k, n, keyId } = await pair();
  const publicKey = randomBytes(32).toString('base64url');
  expect((await call(n, 'POST', '/v1/vault/transfers', { model: 'iPhone', publicKey })).statusCode).toBe(400);
  expect((await call(n, 'POST', '/v1/vault/transfers', { model: 'x'.repeat(101) })).statusCode).toBe(400);
  expect((await call(n, 'POST', '/v1/vault/transfers', { model: 'x'.repeat(2000) })).statusCode).toBe(413);
  const id = await created(n);
  await claim(k, id);
  expect((await upload(k, id, { ...sealedFor(keyId), ct: randomBytes(47).toString('base64url') })).statusCode).toBe(400);
  const wrong = await upload(k, id, sealedFor('0000000000000000'));
  expect([wrong.statusCode, wrong.json()]).toMatchObject([409, { error: { code: 'key_mismatch' } }]);
  expect((await upload(k, id, sealedFor(keyId))).statusCode).toBe(204);
});

it('만들기·선점·올리기는 분당 횟수를 넘기면 429', async () => {
  const { k, n, keyId } = await pair();
  h.clock.now += 60_000;
  for (const attempt of [() => create(n), () => claim(k, 'A'.repeat(22)), () => upload(k, 'A'.repeat(22), sealedFor(keyId))]) {
    for (let i = 0; i < 10; i += 1) expect((await attempt()).statusCode).not.toBe(429);
    const limited = await attempt();
    expect([limited.statusCode, limited.headers['retry-after']]).toEqual([429, '60']);
  }
});
