import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { users, vaultKeys } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { nodeGoogle } from '@pickle/core/connect/node.js';
import { EnclaveNodeVault, type ConnectedVault, type SecretVault } from '@pickle/vault';
import { withinAccess } from '../../src/purchase/vaultAccess.js';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.drop();
});

it('위임 기한이 지난 계정의 값은 노드에 묻지 않는다', async () => {
  const now = new Date('2026-12-21T00:00:00Z');
  const release = vi.fn(async () => ({ value: 'v', logItem: 'l' }));
  const vault = withinAccess({ release } as unknown as SecretVault, t.db, () => now);
  const ask = async (accessUntil: Date | null) => {
    const [u] = await t.db.insert(users).values({}).returning({ id: users.id });
    await t.db.insert(vaultKeys).values({ userId: u!.id, keyId: 'k', signPk: 's', logPk: 'l', accessUntil });
    return vault.release({ userId: u!.id } as Parameters<SecretVault['release']>[0]);
  };
  await expect(ask(now)).rejects.toMatchObject({ code: 'delegation_absent' });
  expect(release).not.toHaveBeenCalled();
  await expect(ask(new Date(now.getTime() + 1000))).resolves.toMatchObject({ value: 'v' });
  await expect(ask(null)).resolves.toMatchObject({ value: 'v' });
});

const GOOGLE = {
  clientId: 'c',
  clientSecret: 's',
  redirectUri: 'https://app.example.com/connect/google/callback',
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  revokeUrl: 'https://oauth2.googleapis.com/revoke',
  gmailUrl: 'https://gmail.googleapis.com',
  calendarUrl: 'https://www.googleapis.com/calendar/v3',
};

it('노드가 토큰을 들고 보내는 호출을 그대로 넘긴다: api 가 노드로 시작한 연결을 worker 가 마친다', () => {
  const raw = new EnclaveNodeVault({ url: 'http://unused', token: 't', authorizeOpen: [['https://dev-google.test', 'http://127.0.0.1:55404']] });
  const vault = withinAccess(raw, t.db);
  expect(nodeGoogle(GOOGLE, vault)?.definitions.sha256).toBe(nodeGoogle(GOOGLE, raw)!.definitions.sha256);
  // 폰이 http 로 여는 가짜 제공사(스테이징)도 api 와 같은 정의를 낸다.
  const staging = { ...GOOGLE, authUrl: 'http://127.0.0.1:55404/o/oauth2/v2/auth', tokenUrl: 'https://dev-google.test/token' };
  expect(nodeGoogle(staging, vault)?.definitions.sha256).toBe(nodeGoogle(staging, raw)!.definitions.sha256);
  expect(withinAccess({} as SecretVault, t.db).connected).toBeUndefined();
});

it('위임 기한이 지난 계정으로는 노드에 보내지 않고, 회수만 한다', async () => {
  const now = new Date('2026-12-21T00:00:00Z');
  const calls = ['oauthComplete', 'refresh', 'forward', 'mailVerify', 'mailRead', 'mailSubmit', 'revoke'] as const;
  const connected = Object.fromEntries(calls.map((name) => [name, vi.fn(async () => name)])) as unknown as ConnectedVault;
  const vault = withinAccess({ connected } as unknown as SecretVault, t.db, () => now).connected!;
  const user = async (accessUntil: Date | null) => {
    const [u] = await t.db.insert(users).values({}).returning({ id: users.id });
    await t.db.insert(vaultKeys).values({ userId: u!.id, keyId: 'k', signPk: 's', logPk: 'l', accessUntil });
    return { userId: u!.id } as never;
  };
  const expired = await user(now);
  const open = await user(new Date(now.getTime() + 1000));
  for (const name of calls) {
    if (name === 'revoke') await expect(vault.revoke(expired)).resolves.toBe('revoke');
    else await expect(vault[name](expired)).rejects.toMatchObject({ code: 'delegation_absent' });
    await expect(vault[name](open)).resolves.toBe(name);
    expect(connected[name]).toHaveBeenCalledTimes(name === 'revoke' ? 2 : 1);
  }
});
