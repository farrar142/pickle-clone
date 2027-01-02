import { once } from 'node:events';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadGateConfig, type GateConfig } from '../src/config.js';
import { ALLOWED, createCallerServer, createLogStoreRelay } from '../src/gate.js';

const API = 'fake-api-token';
const WORKER = 'fake-worker-token';

const seen: { method: string; url: string; headers: IncomingMessage['headers']; body: string }[] = [];
const servers: Server[] = [];
const held: ServerResponse[] = [];

async function listen(server: Server): Promise<string> {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// 노드와 저장소를 함께 흉내 낸다: 받은 것을 적고 그대로 답한다.
const upstream = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString() });
    if (chunks[0]?.subarray(0, 4).toString() === 'hold') return void (held.push(res), upstream.emit('held'));
    res.writeHead(201, { 'content-type': 'text/plain', 'x-store': 'yes' }).end('from-upstream');
  });
});

let config: GateConfig;
let gate: string;
let relay: string;

beforeAll(async () => {
  const url = await listen(upstream);
  config = loadGateConfig({ VAULT_GATE_API_TOKEN: API, VAULT_GATE_WORKER_TOKEN: WORKER, VAULT_NODE_URL: url, VAULT_LOG_STORE_URL: url });
  gate = await listen(createCallerServer(config));
  relay = await listen(createLogStoreRelay(config));
});

afterAll(() => {
  for (const server of servers) server.close();
});

/** 주소를 정규화하지 않고 글자 그대로 보낸다(fetch 는 `..` 를 접는다). */
function send(base: string, method: string, path: string, headers: Record<string, string> = {}, body = '') {
  const { hostname, port } = new URL(base);
  return new Promise<{ status: number; body: string; headers: IncomingMessage['headers'] }>((resolve, reject) => {
    const req = request({ host: hostname, port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString(), headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

const TABLE = {
  api: ['GET /v4/health', 'GET /v4/attestation', 'POST /v4/challenge', 'POST /v4/commands', 'POST /v4/delegations/query', 'POST /v4/log/list', 'POST /v4/store', 'POST /v4/definitions', 'POST /v4/oauth/begin', 'POST /v4/oauth/complete'],
  worker: ['GET /v4/attestation', 'POST /v4/delegations/query', 'POST /v4/vault/release', 'POST /v4/vault/discard', 'POST /v4/store', 'POST /v4/definitions', 'POST /v4/oauth/begin', 'POST /v4/oauth/complete', 'POST /v4/refresh', 'POST /v4/revoke', 'POST /v4/forward', 'POST /v4/mail/verify', 'POST /v4/mail/read', 'POST /v4/mail/submit'],
};
const NEVER = [
  'POST /v4/transfer/give',
  'POST /v4/transfer/take',
  'POST /v4/close',
  'POST /v4/boot',
  'POST /v4/fill/complete',
  'POST /v4/log-store/credentials',
];
const everything = [...new Set([...TABLE.api, ...TABLE.worker, ...NEVER])];

describe.each(['api', 'worker'] as const)('%s 토큰', (caller) => {
  const token = caller === 'api' ? API : WORKER;

  it('명세 표의 경로만 노드에 넘긴다', async () => {
    expect([...ALLOWED[caller]].sort()).toEqual([...TABLE[caller]].sort());
    for (const route of everything) {
      const [method, path] = route.split(' ') as [string, string];
      const before = seen.length;
      const res = await send(gate, method, path, bearer(token), method === 'POST' ? '{}' : '');
      const allowed = TABLE[caller].includes(route);
      expect([route, res.status, seen.length - before]).toEqual([route, allowed ? 201 : 404, allowed ? 1 : 0]);
    }
  });
});

// 명세 23 §6: 연결 작업의 worker 가 begin 을 부른다. 그 밖의 허용 목록은 위 표 그대로다.
it('worker 토큰은 로그인 주소 만들기를 노드에 넘긴다', async () => {
  const before = seen.length;
  expect((await send(gate, 'POST', '/v4/oauth/begin', bearer(WORKER), '{}')).status).toBe(201);
  expect([seen.length - before, seen.at(-1)!.url]).toEqual([1, '/v4/oauth/begin']);
});

it('본문은 넘기고 호출자 토큰은 노드에 넘기지 않는다', async () => {
  const res = await send(gate, 'POST', '/v4/store', { ...bearer(WORKER), 'content-type': 'application/json' }, '{"value":"fake"}');
  expect([res.status, res.body, res.headers['content-type']]).toEqual([201, 'from-upstream', 'text/plain']);
  const got = seen.at(-1)!;
  expect([got.body, got.headers['content-type'], got.headers.authorization]).toEqual(['{"value":"fake"}', 'application/json', undefined]);
});

it.each([
  ['GET', '/v4/health?x=1'],
  ['GET', '/v4/health/'],
  ['GET', '/v4//health'],
  ['POST', '/v4/log/list/../../transfer/give'],
  ['POST', '/v4/%74ransfer/give'],
  ['DELETE', '/v4/health'],
])('%s %s 처럼 글자가 다르면 404', async (method, path) => {
  const before = seen.length;
  expect((await send(gate, method, path, bearer(API))).status).toBe(404);
  expect(seen.length).toBe(before);
});

it('토큰이 없거나 틀리면 404', async () => {
  const before = seen.length;
  for (const headers of [{}, bearer('fake-wrong-token'), { authorization: API }] as Record<string, string>[]) {
    expect((await send(gate, 'GET', '/v4/attestation', headers)).status).toBe(404);
  }
  expect(seen.length).toBe(before);
});

it('1MiB 를 넘는 본문은 넘기지 않는다', async () => {
  const before = seen.length;
  expect((await send(gate, 'POST', '/v4/store', bearer(WORKER), 'x'.repeat(1024 * 1024 + 1))).status).toBe(413);
  expect(seen.length).toBe(before);
});

it.each(['/v4/forward', '/v4/mail/submit'])('%s 는 첨부 20MB 가 커진 크기까지 넘기고 그보다 크면 거절한다', async (path) => {
  const fits = 'x'.repeat(28 * 1024 * 1024);
  expect((await send(gate, 'POST', path, bearer(WORKER), fits)).status).toBe(201);
  expect(seen.at(-1)!.body.length).toBe(fits.length);
  const before = seen.length;
  const refused = await send(gate, 'POST', path, bearer(WORKER), 'x'.repeat(32 * 1024 * 1024 + 1));
  expect([refused.status, JSON.parse(refused.body).code, seen.length]).toEqual([413, 'body_too_large', before]);
});

it('길이를 말하지 않은 큰 본문은 넘기지 않는다', async () => {
  const before = seen.length;
  const res = await send(gate, 'POST', '/v4/forward', { ...bearer(WORKER), 'transfer-encoding': 'chunked' }, 'x'.repeat(2 * 1024 * 1024));
  expect([res.status, seen.length]).toEqual([413, before]);
});

it('큰 본문을 함께 받는 크기에 상한이 있고, 끝난 만큼 다시 받는다', async () => {
  const body = 'x'.repeat(30 * 1024 * 1024);
  const first = [send(gate, 'POST', '/v4/forward', bearer(WORKER), `hold${body}`), send(gate, 'POST', '/v4/mail/submit', bearer(WORKER), `hold${body}`)];
  while (held.length < 2) await once(upstream, 'held');
  const over = await send(gate, 'POST', '/v4/forward', bearer(WORKER), body);
  expect([over.status, JSON.parse(over.body).code]).toEqual([503, 'capacity_unavailable']);
  // 작은 요청은 큰 것과 무관하게 지나간다.
  expect((await send(gate, 'POST', '/v4/forward', bearer(WORKER), 'x')).status).toBe(201);
  for (const res of held.splice(0)) res.writeHead(201).end();
  await Promise.all(first);
  expect((await send(gate, 'POST', '/v4/forward', bearer(WORKER), body)).status).toBe(201);
});

it('healthz 는 토큰 없이 답한다', async () => {
  expect((await send(gate, 'GET', '/healthz')).status).toBe(200);
});

it('노드가 없으면 502', async () => {
  const down = await listen(createCallerServer({ ...config, nodeUrl: new URL('http://127.0.0.1:1') }));
  expect((await send(down, 'GET', '/v4/health', bearer(API))).status).toBe(502);
});

it('기록 저장소 요청은 Host·서명·주소·본문을 그대로 중계한다', async () => {
  const headers = { host: 'vault-gate:9000', authorization: 'AWS4-HMAC-SHA256 Credential=fake', 'x-amz-content-sha256': 'fake-hash' };
  const res = await send(relay, 'PUT', '/pickle-log-0000/a/s/b?retention=', headers, 'ciphertext');
  expect([res.status, res.body, res.headers['x-store']]).toEqual([201, 'from-upstream', 'yes']);
  const got = seen.at(-1)!;
  expect([got.method, got.url, got.body]).toEqual(['PUT', '/pickle-log-0000/a/s/b?retention=', 'ciphertext']);
  expect(got.headers).toMatchObject(headers);
});

it('토큰이 없거나 같으면 뜨지 않는다', () => {
  expect(() => loadGateConfig({ VAULT_GATE_API_TOKEN: API })).toThrow('VAULT_GATE_WORKER_TOKEN');
  expect(() => loadGateConfig({ VAULT_GATE_API_TOKEN: API, VAULT_GATE_WORKER_TOKEN: API })).toThrow('달라야');
});
