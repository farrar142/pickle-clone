import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnclaveNodeVault, MinioUseLogReader, oauthDefinitions, secretVaultFromEnv, useLogReaderFromEnv, VaultError, vaultErrorOf } from '../src/index.js';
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
    [502, { code: 'provider_unreachable' }, 'provider_unreachable', false],
    [502, { code: 'code_of_a_later_release' }, 'internal', false],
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

describe('연결한 앱의 호출', () => {
  const definitions = { bytes: Buffer.from('{}'), sha256: 'fake-sha' };

  it('forward: 프레임으로 보내고 받는다. 노드가 정의를 모르면 주고 한 번 더 보낸다', async () => {
    const calls: Array<{ path: string; meta?: Record<string, unknown>; payload?: string }> = [];
    const frame = (meta: object, payload: string) => {
      const json = Buffer.from(JSON.stringify(meta));
      const length = Buffer.alloc(4);
      length.writeUInt32BE(json.length);
      return new Uint8Array(Buffer.concat([length, json, Buffer.from(payload)]));
    };
    let known = false;
    const fetch = (async (url: string, init: RequestInit) => {
      const path = url.slice(url.indexOf('/v4/') + 4);
      if (path === 'definitions') {
        calls.push({ path });
        known = true;
        return new Response('{}');
      }
      const raw = Buffer.from(init.body as Uint8Array);
      const end = 4 + raw.readUInt32BE(0);
      calls.push({ path, meta: JSON.parse(raw.subarray(4, end).toString()) as Record<string, unknown>, payload: raw.subarray(end).toString() });
      if (!known) return new Response(JSON.stringify({ code: 'definitions_unknown', used: false }), { status: 404 });
      return new Response(frame({ status: 201, headers: [['content-type', 'text/plain']], log_item: 'fake-item' }, '받은 본문'));
    }) as typeof globalThis.fetch;
    const vault = new EnclaveNodeVault({ url: 'http://gate.example', token, fetch });
    const sent = { userId: 'u1', definitions, record, method: 'POST', url: 'https://api.provider.example/v1/x', headers: [['content-type', 'text/plain']] as Array<[string, string]>, body: Buffer.from('보낸 본문'), timeoutMs: 5000, context: '일' };
    const answer = await vault.connected.forward(sent);
    expect([answer.status, answer.headers, answer.body.toString()]).toEqual([201, [['content-type', 'text/plain']], '받은 본문']);
    expect(calls.map((c) => c.path)).toEqual(['forward', 'definitions', 'forward']);
    expect(calls[2]).toMatchObject({ payload: '보낸 본문', meta: { user_id: 'u1', definitions_sha256: 'fake-sha', method: 'POST', url: sent.url, stream: false, context: '일' } });
  });
});

describe('연결한 앱의 정의', () => {
  it('폰이 여는 동의 주소는 정의에 https 출처로 적고, 동의 주소를 받으면 되돌린다', async () => {
    const vault = secretVaultFromEnv('api', { VAULT_GATE_URL: 'http://vault-gate:8090', VAULT_GATE_API_TOKEN: 'fake', DEV_AUTHORIZE_OPEN: 'https://fake.test=http://127.0.0.1:55404' })!;
    expect(vault.connected.definedAuthorizeUrl!('http://127.0.0.1:55404/auth')).toBe('https://fake.test/auth');
    expect(vault.connected.definedAuthorizeUrl!('http://127.0.0.1:554040/auth')).toBe('http://127.0.0.1:554040/auth');
    const fetch = (async () => new Response(JSON.stringify({ authorization_url: 'https://fake.test/auth?state=s', state: 's' }))) as typeof globalThis.fetch;
    const begun = await new EnclaveNodeVault({ url: 'http://gate.example', token, fetch, authorizeOpen: [['https://fake.test', 'http://127.0.0.1:55404']] }).connected.oauthBegin({
      userId: 'u1', keyId: 'k1', definitions: { bytes: Buffer.from('{}'), sha256: 'fake-sha' }, provider: 'p', client: { clientId: 'c', redirectUri: 'http://app.example/cb' }, params: {}, operatorState: '',
    });
    expect(begun.authorizationUrl).toBe('http://127.0.0.1:55404/auth?state=s');
  });

  it('경로까지 적은 짝은 그 경로의 동의 주소만 되돌린다', () => {
    const vault = secretVaultFromEnv('api', { VAULT_GATE_URL: 'http://vault-gate:8090', VAULT_GATE_API_TOKEN: 'fake', DEV_AUTHORIZE_OPEN: 'https://fake.test/authorize=http://127.0.0.1:55404/authorize' })!;
    expect(vault.connected.definedAuthorizeUrl!('http://127.0.0.1:55404/authorize?state=s')).toBe('https://fake.test/authorize?state=s');
    expect(vault.connected.definedAuthorizeUrl!('http://127.0.0.1:55404/authorizes')).toBe('http://127.0.0.1:55404/authorizes');
  });

  it('노드의 규칙: 고를 수 없는 scope 는 scope_param 을 비우고, 경로 하나만 쓰는 곳은 exact 다', () => {
    const url = 'https://app.example/mcp';
    const made = oauthDefinitions('mcp_app', { authUrl: `${url}/authorize`, tokenUrl: 'https://app.example/token', revokeUrl: null, api: [{ url }] }, { secretless: true })!;
    expect(JSON.parse(made.bytes.toString()).mcp_app).toMatchObject({ client: 'dynamic', scope_param: '', token: { client_auth: 'none' }, api: [{ host: 'app.example', prefixes: [], exact: ['/mcp'] }] });
  });
});

describe('노드 확인 자료', () => {
  const approval = { proof: { fake: 'proof' }, operator_signature: { v: 4, env: 'prod', key: 'fake', sig: 'fake' } };
  const node = (platform: string) => ({ v: 4, platform, node: 'fake-node', release: 'v0.0.0', document: 'ZmFrZQ' });
  const nodes = (platform: string, env: NodeJS.ProcessEnv = {}) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(node(platform))));
    return secretVaultFromEnv('api', { VAULT_GATE_URL: 'http://vault-gate:8090', VAULT_GATE_API_TOKEN: 'fake', ...env })!.nodes();
  };

  it('봉인 실행 환경 노드에만 붙이고, 넣지 않았으면 지금 그대로다', async () => {
    const env = { VAULT_NODE_APPROVAL: JSON.stringify(approval) };
    expect(await nodes('nitro', env)).toEqual([{ ...node('nitro'), ...approval }]);
    expect(await nodes('local', env)).toEqual([node('local')]);
    expect(await nodes('nitro')).toEqual([node('nitro')]);
  });

  it('꼴이 다르면 뜰 때 던진다', () => {
    for (const value of ['{', '{}', '{"proof":{}}']) {
      expect(() => secretVaultFromEnv('api', { VAULT_GATE_URL: 'http://vault-gate:8090', VAULT_GATE_API_TOKEN: 'fake', VAULT_NODE_APPROVAL: value })).toThrow('VAULT_NODE_APPROVAL');
    }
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
