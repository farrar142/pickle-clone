import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { users, vaultKeys } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import type { SecretVault } from '@pickle/vault';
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
