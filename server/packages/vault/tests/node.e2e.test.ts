// 진짜 vault-node ↔ MinIO 한 바퀴. deploy/vault-node/test.sh 가 띄운 때만 돈다.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { Client } from 'minio';
import { MemoryStore } from '@pickle/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { oauthDefinitions } from '../src/connectedDefinitions.js';
import { EnclaveNodeVault } from '../src/enclave.js';
import { VaultError } from '../src/errors.js';
import { NodeLoginStateStore } from '../src/loginState.js';
import type { LoginStateRow } from '../src/loginStateRows.js';
import type { CommandEnvelope, VaultRecord } from '../src/record.js';
import { MinioUseLogReader } from '../src/useLog.js';
import {
  b64u,
  commandEnvelope,
  deviceKeys,
  listRequest,
  logBuckets,
  logPrefix,
  openLogBody,
  openReleased,
  openSigned,
  setCommand,
  unb64u,
  verifyLogName,
  x25519PublicOf,
  type NodeIdentity,
  type Signed,
} from '../src/testing/index.js';

const env = process.env;
let nodeUrl = env.VAULT_NODE_URL;

const userId = 'user-fake-1';
const secretValue = 'fake-api-key-value-not-real';
const origin = 'https://api.example.com';

// vault-gate 를 거칠 때는 경로를 쓸 수 있는 호출자의 토큰을 싣는다(노드에 직접 붙으면 토큰이 없다).
function authorization(path: string): Record<string, string> {
  const token = /^(vault\/|store$)/.test(path) ? env.VAULT_GATE_WORKER_TOKEN : env.VAULT_GATE_API_TOKEN;
  return token ? { authorization: `Bearer ${token}` } : {};
}

async function call<T>(path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${nodeUrl}/v4/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...authorization(path), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  return { status: res.status, body: (await res.json()) as T };
}

async function ok<T>(path: string, body?: unknown): Promise<T> {
  const res = await call<T>(path, body);
  if (res.status !== 200) throw new Error(`${path}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

function minio(accessKey: string, secretKey: string): Client {
  const url = new URL(env.VAULT_MINIO_URL!);
  return new Client({ endPoint: url.hostname, port: Number(url.port), useSSL: false, accessKey, secretKey });
}

async function read(client: Client, bucket: string, name: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of await client.getObject(bucket, name)) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function versions(client: Client, bucket: string): Promise<{ name: string; versionId: string }[]> {
  const found: { name: string; versionId: string }[] = [];
  for await (const item of client.listObjects(bucket, '', true, { IncludeVersion: true })) {
    const { name, versionId } = item as unknown as { name: string; versionId: string };
    found.push({ name, versionId });
  }
  return found;
}

// node 와 host 가 뜰 때까지: health 가 booted 를 말하면 바로 넘어간다.
async function booted(): Promise<NodeIdentity> {
  for (;;) {
    const health = await call<{ booted: boolean }>('health').catch(() => null);
    if (health?.body.booted) break;
    await pause(100);
  }
  const attestation = await ok<{ platform: string; node: string; document: string }>('attestation');
  const document = JSON.parse(unb64u(attestation.document).toString()) as { binding: string };
  const binding = JSON.parse(unb64u(document.binding).toString()) as { sign: string; seal: string; env: string };
  expect([attestation.platform, binding.env, binding.sign]).toEqual(['local', 'local', attestation.node]);
  return { node: binding.sign, sealPk: unb64u(binding.seal) };
}

// gate 없이 노드에 직접 붙을 때는 토큰이 쓰이지 않는다.
const adapter = (role: 'api' | 'worker') =>
  new EnclaveNodeVault({
    url: nodeUrl!,
    token: (role === 'api' ? env.VAULT_GATE_API_TOKEN : env.VAULT_GATE_WORKER_TOKEN) || 'unused',
  });

describe.runIf(nodeUrl)('vault-node 와 MinIO', { timeout: 30_000 }, () => {
  const keys = deviceKeys(randomBytes(32));
  const logName = env.VAULT_LOG_NAME!;
  const buckets = logBuckets(logName);
  let node: NodeIdentity;
  let record: { id: string };
  const logItems: string[] = [];
  const sealKey = randomBytes(32);

  const release = () =>
    call<{ sealed: { enc: string; ct: string }; log_item: string; code?: string; used?: boolean }>('vault/release', {
      user_id: userId,
      record,
      field: 'value',
      origin,
      seal_to: b64u(x25519PublicOf(sealKey)),
      context: '',
    });

  beforeAll(async () => {
    node = await booted();
  });

  it('set → store → release', async () => {
    const { challenge } = await ok<{ challenge: string }>('challenge', {});
    const { reply } = await ok<{ reply: Signed }>('commands', { user_id: userId, envelope: setCommand(keys, node, userId, challenge) });
    const said = openSigned<{ ok: boolean; code: string; setting: { state: string } }>(unb64u(node.node), 'pickle.secure.v4.reply\n', reply);
    expect([said.ok, said.code, said.setting?.state]).toEqual([true, '', 'on']);

    const stored = await ok<{ record: { id: string }; log_item: string }>('store', {
      user_id: userId,
      key_id: keys.keyId,
      kind: 'vault_secret',
      name: 'FAKE_API_KEY',
      sites: ['api.example.com'],
      value: secretValue,
      context: '',
    });
    record = stored.record;

    const released = await release();
    expect(released.status).toBe(200);
    expect(openReleased(sealKey, released.body.sealed, { userId, recordId: record.id, field: 'value', origin })).toBe(secretValue);
    logItems.push(stored.log_item, released.body.log_item);
  });

  it('log/list 의 이름에 해당하는 본문을 읽기 계정으로 읽어 로그 키로 푼다', async () => {
    const { request, nonce } = listRequest(keys, 'e');
    const { statement } = await ok<{ statement: Signed }>('log/list', { request });
    const list = openSigned<{ nonce: string; key_id: string; names: string[]; complete: boolean }>(
      unb64u(node.node),
      'pickle.secure.v4.statement\n',
      statement,
    );
    expect([list.nonce, list.key_id, list.complete, list.names.length]).toEqual([nonce, keys.keyId, true, 2]);

    const reader = minio(env.VAULT_READER_USER!, env.VAULT_READER_PASSWORD!);
    const kinds: string[] = [];
    for (const tail of list.names) {
      const name = `${logPrefix(keys.keyId)}/e/${tail}`;
      const content = await read(reader, buckets.hashed, name);
      verifyLogName(keys, name, content);
      kinds.push(...openLogBody<{ events: { t: string }[] }>(keys, content).events.map((e) => e.t));
      expect(content.includes(secretValue)).toBe(false);
    }
    expect(kinds.sort()).toEqual(['secret_release', 'secret_store']);
    for (const item of logItems) expect(list.names.some((tail) => item.endsWith(tail))).toBe(true);
    // 읽기 계정은 hashed 버킷 읽기만 한다.
    await expect(reader.removeObject(buckets.hashed, `${logPrefix(keys.keyId)}/e/${list.names[0]}`)).rejects.toMatchObject({ code: 'AccessDenied' });
  });

  it('root 계정으로도 기록 버전을 지우지 못한다', async () => {
    const root = minio(env.VAULT_ROOT_USER!, env.VAULT_ROOT_PASSWORD!);
    for (const bucket of [buckets.numbered, buckets.hashed]) {
      const [version] = await versions(root, bucket);
      expect(version?.versionId).toBeTruthy();
      for (const governanceBypass of [false, true]) {
        await expect(root.removeObject(bucket, version!.name, { versionId: version!.versionId, governanceBypass })).rejects.toThrow(/WORM|retention|locked/i);
      }
      expect(await versions(root, bucket)).toContainEqual(version);
    }
  });
});

describe.runIf(nodeUrl)('EnclaveNodeVault 와 진짜 노드', { timeout: 30_000 }, () => {
  const keys = deviceKeys(randomBytes(32));
  const userId = 'user-fake-2';
  const value = 'fake-adapter-value-not-real';
  const login = () => ({ userId, keyId: keys.keyId, name: 'SECRET_FAKE0001', sites: ['shop.example'], value, context: 'fake task' });
  const at = { userId, field: 'value' as const, origin: 'https://www.shop.example', context: 'fake task' };
  let node: NodeIdentity;
  let record: VaultRecord;

  const send = async (command: Record<string, unknown>) => {
    const api = adapter('api');
    const { challenge } = await api.challenge(node.node);
    const envelope = commandEnvelope(keys, node, { v: 4, user_id: userId, node: node.node, challenge, nonce: b64u(randomBytes(16)), sign_pk: b64u(keys.signPk), ...command });
    const { reply } = await api.command(node.node, { userId, envelope: envelope as CommandEnvelope });
    return openSigned<{ ok: boolean; code: string }>(unb64u(node.node), 'pickle.secure.v4.reply\n', reply);
  };

  beforeAll(async () => {
    node = await booted();
  });

  it('nodes → command(set) → query → store → release', async () => {
    const api = adapter('api');
    expect((await api.nodes()).map((n) => n.node)).toEqual([node.node]);
    const set = { type: 'set', log_pk: b64u(keys.logPk), user_key: b64u(keys.userKey), seen: null, days: 30, first_gen: 1 };
    expect(await send(set)).toMatchObject({ ok: true });
    expect((await api.query({ userId, keyIds: [keys.keyId] })).delegations).toMatchObject([{ keyId: keys.keyId, present: true }]);
    // worker 는 이 시각으로 접근이 켜져 있는지 본다(#286).
    expect((await api.query({ userId, keyIds: [keys.keyId] })).delegations[0]!.deadlineMs).toBeGreaterThan(Date.now());

    const worker = adapter('worker');
    record = (await worker.store(login())).record;
    expect((await worker.release({ ...at, source: { record } })).value).toBe(value);
    await expect(worker.release({ ...at, source: { record }, origin: 'https://evil.example' })).rejects.toMatchObject({ code: 'not_allowed' });
  });

  // 명세 23 §6: 연결 작업의 worker 가 로그인 주소를 만든다. PKCE verifier 는 노드 밖으로 나오지 않는다.
  it('worker 의 oauth/begin 은 주소와 state 만 주고, 응답과 노드 로그에 PKCE verifier 가 없다', async () => {
    const definitions = oauthDefinitions(
      'mcp_app',
      { authUrl: 'https://auth.example.com/authorize', tokenUrl: 'https://auth.example.com/token', revokeUrl: null, api: [{ url: 'https://mcp.example.com/mcp' }] },
      { secretless: true },
    )!;
    await ok('definitions', { definitions: definitions.bytes.toString('base64url') });
    const res = await fetch(`${nodeUrl}/v4/oauth/begin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(env.VAULT_GATE_WORKER_TOKEN ? { authorization: `Bearer ${env.VAULT_GATE_WORKER_TOKEN}` } : {}) },
      body: JSON.stringify({
        user_id: userId,
        key_id: keys.keyId,
        definitions_sha256: definitions.sha256,
        provider: 'mcp_app',
        client: { client_id: 'fake-client', redirect_uri: 'https://app.example.com/v1/mcp/callback', publishable_key: '' },
        params: {},
        operator_state: b64u(randomBytes(16)),
      }),
    });
    const answer = await res.text();
    expect(res.status).toBe(200);
    const body = JSON.parse(answer) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['authorization_url', 'expires_ms', 'state', 'statement']);
    const challenge = new URL(body.authorization_url as string).searchParams.get('code_challenge')!;
    expect(challenge).toBeTruthy();
    // 서명한 문장처럼 base64 안에 담긴 글도 펼쳐 본다.
    const opened = (value: unknown, depth = 0): string[] => {
      if (typeof value === 'object' && value !== null) return Object.values(value).flatMap((v) => opened(v, depth));
      const text = String(value);
      if (depth > 2 || !/^[A-Za-z0-9_+/=-]{16,}$/.test(text)) return [text];
      const inner = Buffer.from(text, 'base64url').toString();
      let parsed: unknown = inner;
      try {
        parsed = JSON.parse(inner);
      } catch {
        // JSON 이 아니면 글 그대로 본다.
      }
      return [text, inner, ...(typeof parsed === 'object' ? opened(parsed, depth + 1) : [])];
    };
    const [program, ...args] = env.VAULT_COMPOSE!.split(' ');
    const logs = execFileSync(program!, [...args, 'logs', '--no-color', 'vault-node']).toString();
    // verifier 는 43~128자이고 S256 이 challenge 다.
    const words = [...opened(body), answer, logs].join('\n').match(/[A-Za-z0-9._~-]{43,128}/g) ?? [];
    expect(words.length).toBeGreaterThan(0);
    expect(words.filter((w) => createHash('sha256').update(w).digest('base64url') === challenge)).toEqual([]);
  });

  it('다른 사용자의 기록은 거절한다', async () => {
    const worker = adapter('worker');
    const refused = await worker.release({ ...at, userId: 'user-fake-3', source: { record } }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(VaultError);
    expect((refused as VaultError).retryable).toBe(false);
  });

  it('맡긴 값: release 뒤 discard 하면 one_time_absent', async () => {
    const id = b64u(randomBytes(16));
    expect(await send({ type: 'deposit', one_time: { id, name: 'ONCE_FAKE0001', sites: ['shop.example'], value } })).toMatchObject({ ok: true });
    const worker = adapter('worker');
    const source = { oneTime: { keyId: keys.keyId, id } };
    expect((await worker.release({ ...at, source })).value).toBe(value);
    expect(await worker.discard({ userId, keyId: keys.keyId, ids: [id], context: '' })).toEqual({ discarded: 1 });
    await expect(worker.release({ ...at, source })).rejects.toMatchObject({ code: 'one_time_absent' });
  });

  it('사이트를 정하지 않은 값("any")은 store·deposit 뒤 어느 origin 에서나 나온다', async () => {
    const stored = await ok<{ record: VaultRecord }>('store', { user_id: userId, key_id: keys.keyId, kind: 'vault_secret', name: 'SECRET_FAKE0003', sites: 'any', value, context: '' });
    const id = b64u(randomBytes(16));
    expect(await send({ type: 'deposit', one_time: { id, name: 'ONCE_FAKE0002', sites: 'any', value } })).toMatchObject({ ok: true });
    for (const source of [{ record: stored.record }, { oneTime: { keyId: keys.keyId, id } }]) {
      expect((await adapter('worker').release({ ...at, source, origin: 'https://pay.other.example' })).value).toBe(value);
    }
  });

  it('로그인 비밀번호만 같은 서비스의 나라별 사이트에도 나온다(묶음 표는 노드 안에 있다)', async () => {
    const worker = adapter('worker');
    const saved = async (name: string) => (await worker.store({ ...login(), name, sites: ['amazon.com'] })).record;
    const release = async (record: VaultRecord, host: string) => worker.release({ ...at, source: { record }, origin: `https://${host}` });
    const password = await saved('LOGIN_FAKE0001');
    expect((await release(password, 'www.amazon.co.jp')).value).toBe(value);
    for (const host of ['amazon-login.com', 'amazon.de.evil.example', 'airbnb.com']) await expect(release(password, host)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(release(await saved('SECRET_FAKE0004'), 'www.amazon.co.jp')).rejects.toMatchObject({ code: 'not_allowed' });
  });

  it('listLog 의 이름을 읽기 계정의 UseLogReader 로 읽는다', async () => {
    const { request } = listRequest(keys, 'e');
    const { statement } = await adapter('api').listLog(request);
    const { names } = openSigned<{ names: string[] }>(unb64u(node.node), 'pickle.secure.v4.statement\n', statement);
    const reader = new MinioUseLogReader({
      endpoint: env.VAULT_MINIO_URL!,
      accessKey: env.VAULT_READER_USER!,
      secretKey: env.VAULT_READER_PASSWORD!,
      logName: env.VAULT_LOG_NAME!,
    });
    const missing = `${names[0]}x`;
    const found = await reader.read({ keyId: keys.keyId, family: 'e', names: [...names, missing] });
    expect(found.at(-1)).toEqual({ name: missing, body: null });
    expect(names.length).toBeGreaterThan(0);
    for (const { name, body } of found.slice(0, -1)) verifyLogName(keys, `${logPrefix(keys.keyId)}/e/${name}`, body!);
  });

  it('로그인 상태를 진짜 노드의 데이터 키로 저장하고 되살린다', async () => {
    const rows = new Map<string, LoginStateRow>();
    const store = new NodeLoginStateStore({
      vault: adapter('worker'),
      objects: new MemoryStore(),
      rows: {
        get: async (_, domain) => rows.get(domain) ?? null,
        put: async (row) => (rows.set(row.domain, row), null),
        domains: async () => [...rows.keys()],
        users: async () => [],
        remove: async () => [],
      },
    });
    const state = { cookies: [], origins: [{ origin: 'https://shop.example', localStorage: [{ name: 'k', value: 'fake-state-not-real' }] }] };
    await store.save({ userId, keyId: keys.keyId, domain: 'shop.example', state, context: '' });
    expect(await store.load({ userId, domain: 'shop.example', context: '' })).toEqual(state);
  });

  it('끄면 query 가 살아 있는 위임을 주지 않는다', async () => {
    expect(await send({ type: 'off', log_pk: b64u(keys.logPk), name_key: b64u(keys.nameKey), first_gen: 2 })).toMatchObject({ ok: true });
    const [after] = (await adapter('api').query({ userId, keyIds: [keys.keyId] })).delegations;
    expect(after!.present && after!.deadlineMs > Date.now()).toBe(false);
  });
});

describe.runIf(nodeUrl)('노드·저장소가 끊길 때', { timeout: 30_000 }, () => {
  const keys = deviceKeys(randomBytes(32));
  const userId = 'user-fake-4';
  const at = { userId, field: 'value' as const, origin: 'https://shop.example', context: '' };
  let record: VaultRecord;

  beforeAll(async () => {
    const node = await booted();
    const api = adapter('api');
    const { challenge } = await api.challenge(node.node);
    await api.command(node.node, { userId, envelope: setCommand(keys, node, userId, challenge) as CommandEnvelope });
    record = (await adapter('worker').store({ userId, keyId: keys.keyId, name: 'SECRET_FAKE0002', sites: ['shop.example'], value: 'fake-value-not-real', context: '' })).record;
  });

  it('MinIO 를 내리면 release 가 값을 내주지 않는다', async () => {
    const [command, ...args] = env.VAULT_STOP_MINIO!.split(' ');
    execFileSync(command!, args, { stdio: 'ignore' });
    await expect(adapter('worker').release({ ...at, source: { record } })).rejects.toMatchObject({ code: 'log_store_unavailable', used: false, retryable: true });
  });

  // compose 를 다룰 수 있게 받은 때만(test.sh).
  it.runIf(env.VAULT_COMPOSE)('노드가 다시 시작하면 delegation_absent', async () => {
    const [command, ...args] = env.VAULT_COMPOSE!.split(' ');
    const compose = (...more: string[]) => execFileSync(command!, [...args, ...more], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    compose('restart', 'vault-node');
    // 노드에 바로 붙을 때(test.sh)는 호스트 포트를 정해 두지 않아 다시 시작하면 바뀔 수 있다.
    // gate 를 거칠 때(gate_test.sh)는 노드 포트가 밖에 없고 gate 주소는 그대로다.
    if (!env.VAULT_GATE_API_TOKEN) nodeUrl = `http://${compose('port', 'vault-node', '8080')}`;
    await booted();
    await expect(adapter('worker').release({ ...at, source: { record } })).rejects.toMatchObject({ code: 'delegation_absent', retryable: false });
  });
});
