// 금고 노드를 거치는 구글 연결(명세 03 §11): worker 는 토큰을 보지 않고, 교환·요청·갱신·회수를 노드에 맡긴다.
import { desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectFlows, connections, events, vaultKeys } from '@pickle/db';
import { GOOGLE_CALENDAR_SCOPE, GOOGLE_MAIL_SCOPE, loadConnectSettings } from '@pickle/protocol';
import { FakeConnectedVault } from '@pickle/vault/testing';
import { linkFeature } from '@pickle/core/automation/link.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { openGoogle } from '@pickle/core/connect/google.js';
import { NODE_FLOW } from '@pickle/core/connect/node.js';
import { get } from '../../src/connect/gmail.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let deps: FeatureDeps;
const vault = new FakeConnectedVault();
const api = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';

beforeAll(async () => {
  e = await createEnv();
  const connect = loadConnectSettings({
    PERSONAL_DATA_PROVIDERS: 'anthropic',
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
  });
  deps = { db: e.t.db, redis: e.redis, now: () => new Date(), router: {} as never, connect, queues: e.queues, vault, push: { sendNotice: async () => {} } as never };
});
afterAll(() => e.close());

async function consented(account: string, scope = `openid ${GOOGLE_MAIL_SCOPE} ${GOOGLE_CALENDAR_SCOPE}`) {
  const userId = await newSettingUser(e);
  const keyId = `fake-${userId}`;
  await e.t.db.insert(vaultKeys).values({ userId, keyId, signPk: 'x', logPk: 'x' });
  const begun = await vault.connected.oauthBegin({ userId, keyId, definitions: { bytes: Buffer.from('{}'), sha256: 'x' }, provider: 'google_workspace', client: { clientId: 'c', redirectUri: 'r' }, params: {}, operatorState: crypto.randomUUID() });
  vault.grants.set(account, { sub: account, email: account, scope });
  await e.t.db.insert(connectFlows).values({ state: begun.state, userId, sessionId: crypto.randomUUID(), codeVerifier: NODE_FLOW, appChallenge: 'a', code: account, expiresAt: new Date(Date.now() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: begun.state });
  return userId;
}
const rows = (userId: string) => e.t.db.select().from(connections).where(eq(connections.userId, userId));
async function connected(account: string) {
  const userId = await consented(account);
  const row = (await rows(userId))[0]!;
  return { userId, id: row.id, o: { userId, connectionId: row.id, context: '시험' } };
}

describe('노드를 거치는 구글 연결', () => {
  it('노드가 교환한 기록만 두고, 요청은 토큰 없이 노드로 보낸다', async () => {
    const { userId, o } = await connected('a@example.com');
    expect((await rows(userId))[0]).toMatchObject({ accountEmail: 'a@example.com', status: 'connected', keyRecord: { kind: 'oauth' } });
    expect(vault.calls.filter((c) => c.method === 'store')).toEqual([]);
    const authed = await openGoogle(deps, o);
    vault.serve = () => ({ status: 200, body: '{"ok":true}' });
    expect(await (await authed(api, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' })).json()).toEqual({ ok: true });
    expect(vault.forwarded.at(-1)).toMatchObject({ method: 'POST', url: api, body: '{"a":1}', headers: [['content-type', 'application/json']], context: '시험' });
  });

  it('401 이면 노드가 갱신하고, 새 기록을 남긴 뒤 한 번 더 보낸다', async () => {
    const { userId, o } = await connected('b@example.com');
    const before = (await rows(userId))[0]!.keyRecord as { id: string };
    const authed = await openGoogle(deps, o);
    vault.serve = (r) => ({ status: r.recordId === before.id ? 401 : 200 });
    expect((await authed(api)).status).toBe(200);
    expect(((await rows(userId))[0]!.keyRecord as { id: string }).id).not.toBe(before.id);
  });

  it('갱신이 invalid_grant 면 다시 연결로 바꾼다', async () => {
    const { userId, o } = await connected('c@example.com');
    const authed = await openGoogle(deps, o);
    vault.serve = () => ({ status: 401 });
    vault.refuseRefresh = 'invalid_grant';
    await expect(authed(api)).rejects.toMatchObject({ reason: 'reconnect' });
    expect((await rows(userId))[0]).toMatchObject({ status: 'reconnect', keyRecord: null });
  });

  it('접근이 꺼지면 보내지 않고 상태를 두며, 읽는 쪽에도 locked 로 온다', async () => {
    const { userId, o } = await connected('d@example.com');
    const authed = await openGoogle(deps, o);
    vault.off.add(userId);
    const sent = vault.forwarded.length;
    await expect(get(new URL(api), authed)).rejects.toMatchObject({ reason: 'locked' });
    await expect(openGoogle(deps, o)).rejects.toMatchObject({ reason: 'locked' });
    expect(vault.forwarded).toHaveLength(sent);
    expect((await rows(userId))[0]!.status).toBe('connected');
  });

  it('전에 저장한 refresh token 은 옮기지 않고 다시 연결하게 한다', async () => {
    const { userId, id, o } = await connected('e@example.com');
    const record = (await rows(userId))[0]!.keyRecord as object;
    await e.t.db.update(connections).set({ keyRecord: { ...record, kind: 'vault_secret' } }).where(eq(connections.id, id));
    await expect(openGoogle(deps, o)).rejects.toMatchObject({ reason: 'reconnect' });
    expect((await rows(userId))[0]!.status).toBe('reconnect');
  });

  it('허용한 것이 없으면 노드가 회수하고, 끊을 때도 노드가 회수한다', async () => {
    const none = await consented('f@example.com', 'openid');
    expect(await rows(none)).toEqual([]);
    expect(vault.revoked).toHaveLength(1);
    const reason = (await e.t.db.select().from(events).where(eq(events.userId, none)).orderBy(desc(events.seq))).find((v) => v.type === 'connection.failed')?.payload;
    expect(reason).toEqual({ provider: 'google', reason: 'no_scope' });

    const { userId, id } = await connected('g@example.com');
    const record = (await rows(userId))[0]!.keyRecord as { id: string };
    await e.t.db.update(connections).set({ status: 'disconnecting' }).where(eq(connections.id, id));
    await linkFeature.connectJobs!.disconnect!(deps, { kind: 'disconnect', userId, connectionId: id, deleteMemories: false });
    expect(vault.revoked.at(-1)).toBe(record.id);
    expect(await rows(userId)).toEqual([]);
  });
});
