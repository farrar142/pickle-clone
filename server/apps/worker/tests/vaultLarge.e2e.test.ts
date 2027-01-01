// 큰 첨부: worker → vault-gate → 진짜 vault-node → 가짜 메일·드라이브 서버. `VAULT_LARGE=1 deploy/vault-node/test.sh` 가 띄운 때만 돈다.
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { driveClient } from '@pickle/core/connect/drive.js';
import { nodeNaverMail } from '@pickle/core/connect/imapNode.js';
import { GOOGLE_PROVIDER, MICROSOFT_PROVIDER, nodeFetch, nodeGoogle, nodeMicrosoft, type NodeGoogle } from '@pickle/core/connect/node.js';
import { EnclaveNodeVault, type SecretVault, type VaultRecord } from '@pickle/vault';
import { b64u, commandEnvelope, deviceKeys, openSigned, unb64u, type NodeIdentity } from '@pickle/vault/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCallerServer } from '../../vault-gate/src/gate.js';
import { gmailSink } from '../src/connect/gmail.js';
import { MailNotSent, type OutgoingMail } from '../src/connect/mail.js';
import { naverSink, nodeSubmit } from '../src/connect/naver.js';
import { outlookSink } from '../src/connect/outlook.js';

const env = process.env;
const MiB = 1024 * 1024;
const BASE = 'https://providers.test';
const userId = 'user-fake-large';
const client = { clientId: 'fake-client', clientSecret: 'fake-client-secret', redirectUri: 'https://app.example.com/callback' };
const context = '큰 첨부 시험';

describe.runIf(env.VAULT_PROVIDERS_URL)('큰 첨부가 vault-gate 와 노드를 지난다', { timeout: 120_000 }, () => {
  const gate = createCallerServer({ apiToken: 'fake-api-token', workerToken: 'fake-worker-token', nodeUrl: new URL(env.VAULT_NODE_URL ?? 'http://unused'), logStoreUrl: new URL('http://unused'), port: 0, logPort: 0 });
  const keys = deviceKeys(randomBytes(32));
  let url: string;
  let vault: Record<'api' | 'worker', EnclaveNodeVault>;

  const received = async () => (await (await fetch(`${env.VAULT_PROVIDERS_URL}/received`)).json()) as Array<{ path: string; bytes: number }>;
  /** 가짜 서버가 새로 받은 가장 큰 본문. */
  const arrived = async (send: () => Promise<unknown>): Promise<number> => {
    const before = (await received()).length;
    await send();
    return Math.max(0, ...(await received()).slice(before).map((r) => r.bytes));
  };

  /** 연결해 얻은 토큰 기록으로 노드를 거치는 fetch. */
  const connect = async (node: NodeGoogle, provider: string) => {
    const begun = await vault.api.connected.oauthBegin({ userId, keyId: keys.keyId, definitions: node.definitions, provider, client: node.client, params: { scope: 'openid email' }, operatorState: b64u(randomBytes(16)) });
    const { record } = await vault.worker.connected.oauthComplete({ userId, state: begun.state, code: 'fake-code', client: node.client, context, definitions: node.definitions });
    return nodeFetch({} as never, node, { userId, connectionId: 'fake', context, record });
  };

  const mail = (bytes: number): OutgoingMail => ({ from: 'a@example.com', to: ['b@example.com'], cc: [], bcc: [], subject: 's', body: 'b', attachments: [{ name: 'a.bin', mime: 'application/octet-stream', data: randomBytes(bytes) }] });

  let gmail: (bytes: number) => Promise<unknown>;
  let drive: (bytes: number) => Promise<unknown>;
  let outlook: (bytes: number) => Promise<unknown>;
  let naver: (bytes: number) => Promise<unknown>;

  beforeAll(async () => {
    await new Promise<void>((resolve) => gate.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(gate.address() as AddressInfo).port}`;
    vault = { api: new EnclaveNodeVault({ url, token: 'fake-api-token' }), worker: new EnclaveNodeVault({ url, token: 'fake-worker-token' }) };

    let node: NodeIdentity | undefined;
    // 노드에는 떴다는 사건이 없다. 뜰 때까지 물어본다.
    while (!node) {
      const [found] = await vault.api.nodes().catch(() => []);
      if (!found) {
        await pause(100);
        continue;
      }
      const document = JSON.parse(unb64u(found.document).toString()) as { binding: string };
      const binding = JSON.parse(unb64u(document.binding).toString()) as { sign: string; seal: string };
      node = { node: binding.sign, sealPk: unb64u(binding.seal) };
    }
    const { challenge } = await vault.api.challenge(node.node);
    const set = { v: 4, user_id: userId, node: node.node, challenge, nonce: b64u(randomBytes(16)), sign_pk: b64u(keys.signPk), type: 'set', log_pk: b64u(keys.logPk), user_key: b64u(keys.userKey), seen: null, days: 1, first_gen: 1 };
    const { reply } = await vault.api.command(node.node, { userId, envelope: commandEnvelope(keys, node, set) as never });
    expect(openSigned<{ ok: boolean }>(unb64u(node.node), 'pickle.secure.v4.reply\n', reply).ok).toBe(true);

    const urls = { authUrl: `${BASE}/auth`, tokenUrl: `${BASE}/token` };
    const secrets = (role: 'api' | 'worker') => vault[role] as SecretVault;
    const google = nodeGoogle({ ...client, ...urls, revokeUrl: `${BASE}/revoke`, gmailUrl: BASE, calendarUrl: `${BASE}/calendar/v3`, driveUrl: BASE } as never, secrets('worker'))!;
    const microsoft = nodeMicrosoft({ ...client, ...urls, graphUrl: `${BASE}/v1.0` } as never, secrets('worker'))!;
    const googleFetch = await connect(google, GOOGLE_PROVIDER);
    const microsoftFetch = await connect(microsoft, MICROSOFT_PROVIDER);
    gmail = (bytes) => gmailSink(BASE, googleFetch).send(mail(bytes));
    drive = (bytes) => driveClient(BASE, googleFetch).create('a.bin', 'application/octet-stream', randomBytes(bytes), b64u(randomBytes(16)));
    outlook = (bytes) => outlookSink(`${BASE}/v1.0`, microsoftFetch).send(mail(bytes));

    const stored = await fetch(`${url}/v4/store`, {
      method: 'POST',
      headers: { authorization: 'Bearer fake-worker-token', 'content-type': 'application/json' },
      body: JSON.stringify({ user_id: userId, key_id: keys.keyId, kind: 'app_password', username: 'a@naver.com', password: 'fake-app-password', context }),
    });
    const { record } = (await stored.json()) as { record: VaultRecord };
    const box = nodeNaverMail({ vault: secrets('worker'), userId, record, context, parse: async () => null as never, filesOf: async () => [], reconnect: async () => {} });
    naver = (bytes) => naverSink({ email: 'a@naver.com', submit: nodeSubmit(box) }).send(mail(bytes));
  }, 60_000);
  afterAll(() => new Promise((resolve) => gate.close(resolve)));

  const SIZES = [0.5, 2, 15];

  it.each(SIZES)('%s MiB: Gmail·드라이브·네이버', async (size) => {
    const bytes = size * MiB;
    for (const send of [gmail, drive, naver]) expect(await arrived(() => send(bytes))).toBeGreaterThanOrEqual(bytes);
  });

  // 이보다 큰 Outlook 첨부는 노드가 아니라 제공사의 올리기 주소로 간다.
  it.each([500_000, 1_500_000])('%s 바이트: Outlook', async (bytes) => {
    expect(await arrived(() => outlook(bytes))).toBeGreaterThanOrEqual(bytes);
  });

  it('상한을 넘으면 아무것도 나가지 않고, 메일은 보내지 못했다고 한다', async () => {
    const before = (await received()).length;
    await expect(gmail(25 * MiB)).rejects.toBeInstanceOf(MailNotSent);
    await expect(naver(25 * MiB)).rejects.toBeInstanceOf(MailNotSent);
    await expect(drive(33 * MiB)).rejects.toThrow();
    expect((await received()).length).toBe(before);
  });
});
