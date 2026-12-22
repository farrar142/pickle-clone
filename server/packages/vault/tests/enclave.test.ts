import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnclaveNodeVault, MinioUseLogReader, secretVaultFromEnv, useLogReaderFromEnv, VaultError, vaultErrorOf } from '../src/index.js';
import { b64u, fakeRecord, hpkeSeal, unb64u } from '../src/testing/index.js';

const value = 'fake-password-not-real';
const token = 'fake-worker-token';
const record = fakeRecord({ id: 'r1', userId: 'u1', keyId: 'k1' });
const at = { userId: 'u1', source: { record }, field: 'value' as const, origin: 'https://shop.example', context: '' };

function stub(answer: (body: Record<string, string>) => { status?: number; body: unknown }) {
  const calls: Array<{ url: string; authorization: string; body: Record<string, string> }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const body = init.body ? (JSON.parse(init.body as string) as Record<string, string>) : {};
    calls.push({ url, authorization: (init.headers as Record<string, string>).authorization!, body });
    const said = answer(body);
    return new Response(JSON.stringify(said.body), { status: said.status ?? 200 });
  }) as typeof globalThis.fetch;
  return { calls, vault: new EnclaveNodeVault({ url: 'http://gate.example:8090/', token, fetch }) };
}

afterEach(() => vi.restoreAllMocks());

describe('EnclaveNodeVault', () => {
  it('release: 호출마다 새 키로 봉인받아 풀고, context 를 256자로 줄인다', async () => {
    const { calls, vault } = stub((body) => {
      const sealed = hpkeSeal(unb64u(body.seal_to!), 'pickle.secure.v4.vault-release', 'u1\nr1\nvalue\nhttps://shop.example', Buffer.from(value));
      return { body: { sealed: { enc: b64u(sealed.enc), ct: b64u(sealed.ct) }, log_item: 'fake-item' } };
    });
    expect(await vault.release({ ...at, context: `제목\n${'가'.repeat(300)}` })).toEqual({ value, logItem: 'fake-item' });
    await vault.release(at);
    expect(calls[0]).toMatchObject({ url: 'http://gate.example:8090/v4/vault/release', authorization: `Bearer ${token}` });
    expect([[...calls[0]!.body.context!].length, calls[0]!.body.context!.startsWith('제목 가')]).toEqual([256, true]);
    expect(calls[0]!.body.seal_to).not.toBe(calls[1]!.body.seal_to);
  });

  it.each([
    [503, { code: 'log_store_unavailable', used: false }, 'log_store_unavailable', true],
    [503, { code: 'not_booted' }, 'not_booted', true],
    [503, { code: 'closing' }, 'closing', true],
    [503, { code: 'capacity_unavailable' }, 'capacity_unavailable', true],
    [502, { code: 'node_unreachable' }, 'unreachable', true],
    [504, null, 'unreachable', true],
    [409, { code: 'delegation_absent' }, 'delegation_absent', false],
    [409, { code: 'one_time_absent' }, 'one_time_absent', false],
    [422, { code: 'record_invalid' }, 'record_invalid', false],
    [403, { code: 'not_allowed' }, 'not_allowed', false],
    [429, { code: 'account_limit' }, 'account_limit', false],
    [404, { code: 'not_found' }, 'internal', false],
    [502, { code: 'provider_unreachable' }, 'internal', false],
    [413, { code: 'body_too_large' }, 'too_large', false],
  ])('%i %o → %s(다시 해 볼 것: %s)', (status, body, code, retryable) => {
    expect(vaultErrorOf(status, body)).toMatchObject({ code, retryable });
  });

  it('실패해도 값·토큰·본문이 로그와 오류에 남지 않는다', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
    const refused = stub(() => ({ status: 422, body: { code: 'record_invalid', message: value, used: false } }));
    const store = { userId: 'u1', keyId: 'k1', name: 'STATE_FAKE', sites: ['shop.example'], value, context: '' };
    const down = new EnclaveNodeVault({ url: 'http://gate.example', token, fetch: () => Promise.reject(new Error(`${value} ${token}`)) });
    for (const [vault, code] of [[refused.vault, 'record_invalid'], [down, 'unreachable']] as const) {
      const error = (await vault.store(store).catch((e: unknown) => e)) as VaultError;
      expect(error.code).toBe(code);
      const shown = `${error.message} ${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`;
      expect(shown).not.toContain(value);
      expect(shown).not.toContain(token);
    }
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it('답의 꼴이 다르면 internal', async () => {
    await expect(stub(() => ({ body: {} })).vault.challenge('n')).rejects.toMatchObject({ code: 'internal' });
  });

  it('지울 것이 없으면 부르지 않는다', async () => {
    const { calls, vault } = stub(() => ({ body: {} }));
    expect(await vault.discard({ userId: 'u1', keyId: 'k1', ids: [], context: '' })).toEqual({ discarded: 0 });
    expect(calls).toEqual([]);
  });
});

describe('env 로 만들기', () => {
  it('VAULT_GATE_URL 이 없으면 꺼짐, 있는데 토큰이 없으면 던진다', () => {
    expect(secretVaultFromEnv('api', {})).toBeNull();
    expect(useLogReaderFromEnv({})).toBeNull();
    expect(() => secretVaultFromEnv('worker', { VAULT_GATE_URL: 'http://vault-gate:8090', VAULT_GATE_API_TOKEN: 'fake' })).toThrow('VAULT_GATE_WORKER_TOKEN');
    expect(secretVaultFromEnv('api', { VAULT_GATE_URL: 'http://vault-gate:8090', VAULT_GATE_API_TOKEN: 'fake' })).toBeInstanceOf(EnclaveNodeVault);
  });

  it('경로가 섞인 이름은 읽으러 가지 않는다', async () => {
    const reader = new MinioUseLogReader({ endpoint: '127.0.0.1:1', accessKey: 'fake', secretKey: 'fake', logName: 'pickle-log' });
    expect(await reader.read({ keyId: 'k1', family: 'e', names: ['../x', '..', 'a/b'] })).toEqual([
      { name: '../x', body: null },
      { name: '..', body: null },
      { name: 'a/b', body: null },
    ]);
  });
});
