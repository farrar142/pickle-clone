// 진짜 vault-node ↔ MinIO 한 바퀴. deploy/vault-node/test.sh 가 띄운 때만 돈다.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { Client } from 'minio';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  b64u,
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
const nodeUrl = env.VAULT_NODE_URL;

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
    // node 와 host 가 뜰 때까지: health 가 booted 를 말하면 바로 넘어간다.
    for (;;) {
      const health = await call<{ booted: boolean }>('health').catch(() => null);
      if (health?.body.booted) break;
      await pause(100);
    }
    const attestation = await ok<{ platform: string; node: string; document: string }>('attestation');
    const document = JSON.parse(unb64u(attestation.document).toString()) as { binding: string };
    const binding = JSON.parse(unb64u(document.binding).toString()) as { sign: string; seal: string; env: string };
    expect([attestation.platform, binding.env, binding.sign]).toEqual(['local', 'local', attestation.node]);
    node = { node: binding.sign, sealPk: unb64u(binding.seal) };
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

  it('MinIO 를 내리면 release 가 값을 내주지 않는다', async () => {
    const [command, ...args] = env.VAULT_STOP_MINIO!.split(' ');
    execFileSync(command!, args, { stdio: 'ignore' });
    const res = await release();
    expect([res.status, res.body.code, res.body.used, res.body.sealed]).toEqual([503, 'log_store_unavailable', false, undefined]);
  });
});
