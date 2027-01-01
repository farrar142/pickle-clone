// 금융 계좌 연결의 api(명세 21 §16.36). 업체는 스텁이고 코드 교환·해제는 worker 가 한다.
import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { financeConnections, users, vaultKeys } from '@pickle/db';
import { stubFinance } from '@pickle/core/connect/finance/providers/stub.js';
import type { ConnectJob } from '@pickle/queues';
import { FakeLoginStateStore, FakeSecretVault, FakeUseLogReader } from '@pickle/vault/testing';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
let off: Harness;
const jobs: ConnectJob[] = [];
const vault = { secrets: new FakeSecretVault(), loginStates: new FakeLoginStateStore(), logs: new FakeUseLogReader() };

beforeAll(async () => {
  h = await createHarness({}, { vault, finance: stubFinance(), connectQueue: { add: (async (_n: string, data: ConnectJob) => void jobs.push(data)) as never } });
  off = await createHarness({}, { vault, finance: null });
});
afterAll(async () => {
  await h.close();
  await off.close();
});

const verifier = () => randomBytes(32).toString('base64url');
const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');

async function newUser(at = h) {
  const s = await newSession(at);
  await at.t.db.insert(vaultKeys).values({ userId: s.user.id, keyId: `fake-${s.user.id}`, signPk: 'x', logPk: 'x' });
  return s;
}
type Session = Awaited<ReturnType<typeof newUser>>;
const send = (s: Session, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object, at = h) => at.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });

describe('금융 계좌', () => {
  it('업체를 고르지 않은 서버에는 없다', async () => {
    const s = await newUser(off);
    expect((await send(s, 'GET', '/v1/finance', undefined, off)).json()).toEqual({ available: false, connections: [] });
    expect((await send(s, 'POST', '/v1/finance/start', { appChallenge: s256(verifier()) }, off)).statusCode).toBe(404);
    expect((await off.app.inject({ method: 'GET', url: '/finance/callback?state=a&code=b' })).statusCode).toBe(404);
  });

  it('시작한 세션만 표로 끝내고, 표와 state 는 한 번만 쓴다', async () => {
    const s = await newUser();
    const v = verifier();
    const started = await send(s, 'POST', '/v1/finance/start', { appChallenge: s256(v) });
    const provider = new URL(started.json<{ url: string }>().url);
    const back = await h.app.inject({ method: 'GET', url: `${provider.pathname}${provider.search}` });
    const ticket = new URL(back.headers.location as string).searchParams.get('t')!;
    expect(ticket).toMatch(/^fin\./);
    const again = await h.app.inject({ method: 'GET', url: `${provider.pathname}${provider.search}` });
    expect(new URL(again.headers.location as string).searchParams.get('error')).toBe('finance_failed');
    const other = await newUser();
    expect((await send(other, 'POST', '/v1/finance/complete', { ticket, appVerifier: v })).statusCode).toBe(404);
    jobs.length = 0;
    expect((await send(s, 'POST', '/v1/finance/complete', { ticket, appVerifier: v })).statusCode).toBe(202);
    expect((await send(s, 'POST', '/v1/finance/complete', { ticket, appVerifier: v })).statusCode).toBe(404);
    expect(jobs).toEqual([{ kind: 'finance_link', userId: s.user.id, state: provider.searchParams.get('state') }]);
  });

  it('공개 설정을 바꾸고, 끊으면 계좌 목록을 바로 지우고 해제를 맡긴다. 남의 것은 못 건드린다', async () => {
    const s = await newUser();
    const [row] = await h.t.db.insert(financeConnections).values({ userId: s.user.id, provider: 'stub', itemId: 'demo', institution: '데모 은행', keyRecord: {}, accounts: [{ id: 'a', name: '통장', kind: 'bank', last4: '4455' }] }).returning();
    const url = `/v1/finance/${row!.id}`;
    expect((await send(s, 'GET', '/v1/finance')).json()).toEqual({ available: true, connections: [{ id: row!.id, institution: '데모 은행', status: 'connected', accounts: [{ name: '통장', kind: 'bank', last4: '4455' }], peerShare: 'never' }] });
    const share = () => h.t.db.select({ v: users.shareVersion }).from(users).where(eq(users.id, s.user.id)).then((r) => r[0]!.v);
    expect((await send(s, 'PATCH', url, { peerShare: 'by_level' })).json()).toMatchObject({ peerShare: 'by_level' });
    const before = await share();
    await send(s, 'PATCH', url, { peerShare: 'never' });
    expect(await share()).toBeGreaterThan(before);
    const other = await newUser();
    expect((await send(other, 'PATCH', url, { peerShare: 'by_level' })).statusCode).toBe(404);
    jobs.length = 0;
    await send(other, 'DELETE', url);
    expect(jobs).toEqual([]);
    expect((await send(s, 'DELETE', url)).statusCode).toBe(202);
    expect(jobs).toEqual([{ kind: 'finance_unlink', userId: s.user.id, connectionId: row!.id }]);
    expect((await send(s, 'GET', '/v1/finance')).json()).toMatchObject({ connections: [{ status: 'disconnecting', accounts: [] }] });
  });
});
