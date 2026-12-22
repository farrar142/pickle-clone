import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cardSiteBindBytes, itemBindBytes, keyProofBytes, VaultError, verifyVaultSignature } from '../src/index.js';
import { fakeRecord, FakeLoginStateStore, FakeSecretVault, FakeUseLogReader } from '../src/testing/index.js';

const vectors = JSON.parse(readFileSync(new URL('../../../../schema/fixtures/vault/bind.json', import.meta.url), 'utf8')) as {
  signPk: string;
  cases: Array<{ name: string; type: 'item' | 'cardSite' | 'keyProof'; input: never; message: string; signature: string }>;
};
const BUILD = { item: itemBindBytes, cardSite: cardSiteBindBytes, keyProof: keyProofBytes };

describe('bind 서명', () => {
  it.each(vectors.cases)('벡터: $name', (c) => {
    const bytes = BUILD[c.type](c.input);
    expect(Buffer.from(bytes).toString('utf8')).toBe(c.message);
    expect(verifyVaultSignature(vectors.signPk, bytes, c.signature)).toBe(true);
    expect(verifyVaultSignature(vectors.signPk, Buffer.concat([bytes, Buffer.from(' ')]), c.signature)).toBe(false);
  });

  it('형식이 틀린 키는 거짓', () => {
    expect(verifyVaultSignature('AAAA', Buffer.from('x'), 'AAAA')).toBe(false);
  });
});

describe('가짜 어댑터', () => {
  const at = { userId: 'u1', field: 'value' as const, origin: 'https://shop.example', context: '' };

  it('넣은 값은 주인만 받고, 접근이 꺼지면 delegation_absent', async () => {
    const vault = new FakeSecretVault();
    const source = { record: fakeRecord({ id: 'r1', userId: 'u1', keyId: 'k1' }) };
    vault.put('u1', 'r1', 'value', 'fake-password-not-real');
    expect((await vault.release({ ...at, source })).value).toBe('fake-password-not-real');
    await expect(vault.release({ ...at, userId: 'u2', source })).rejects.toMatchObject({ code: 'record_invalid' });
    vault.off.add('u1');
    await expect(vault.release({ ...at, source })).rejects.toMatchObject({ code: 'delegation_absent', retryable: false });
  });

  it('실패를 한 번 끼우고, store 의 값은 calls 에 남지 않는다', async () => {
    const vault = new FakeSecretVault();
    vault.failNext('store', 'log_store_unavailable');
    const req = { userId: 'u1', keyId: 'k1', name: 'STATE_fake', sites: ['shop.example'], value: 'fake-state-key-not-real', context: '' };
    await expect(vault.store(req)).rejects.toEqual(new VaultError('log_store_unavailable'));
    await vault.store(req);
    expect(JSON.stringify(vault.calls)).not.toContain('fake-state-key-not-real');
  });

  it('로그인 상태와 기록 읽기', async () => {
    const store = new FakeLoginStateStore();
    await store.save({ userId: 'u1', keyId: 'k1', domain: 'shop.example', state: { cookies: [], origins: [] } });
    expect(await store.domains('u1')).toEqual(['shop.example']);
    await store.delete({ userId: 'u1' });
    expect(await store.load({ userId: 'u1', domain: 'shop.example' })).toBeNull();
    const reader = new FakeUseLogReader();
    reader.put('k1', 'e', 'n1', new Uint8Array([1]));
    expect(await reader.read({ keyId: 'k1', family: 'e', names: ['n1', 'n2'] })).toEqual([{ name: 'n1', body: new Uint8Array([1]) }, { name: 'n2', body: null }]);
  });
});
