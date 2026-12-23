import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DockerClient, DockerError } from '../src/docker.js';
import { DROP_CAPS, loadLauncherConfig, PIDS_LIMIT, SHM_BYTES, computerEnv } from '../src/config.js';
import { LauncherService } from '../src/service.js';

interface Seen {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
}

let server: Server;
let client: DockerClient;
const seen: Seen[] = [];
const reply: Array<{ status: number; json?: unknown }> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: req.method!, url: req.url!, body: text ? (JSON.parse(text) as Record<string, unknown>) : null });
      const r = reply.shift() ?? { status: 204 };
      res.statusCode = r.status;
      if (r.json !== undefined) res.setHeader('content-type', 'application/json');
      res.end(r.json === undefined ? '' : JSON.stringify(r.json));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  client = new DockerClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
});
afterAll(() => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }));

describe('DockerClient — 엔진에 보내는 요청의 모양', () => {
  it('컨테이너: 고정 옵션만, 환경 변수·호스트 포트·특권 없음', async () => {
    // 이 프로세스에 비밀이 있어도 컨테이너로 새지 않는다.
    process.env.ANTHROPIC_API_KEY = 'canary-should-not-leak';
    process.env.SESSION_JWT_SECRET = 'jwt-secret-should-not-leak';
    seen.length = 0;
    reply.push({ status: 201, json: { Id: 'abc' } });
    await client.createContainer({
      name: 'pickle-computer-t1',
      image: 'img@sha' + '256:' + 'a'.repeat(64),
      labels: { 'pickle.task': 't1' },
      network: 'pickle-net-t1',
      volume: { name: 'pickle-ws-u1', target: '/workspace' },
      memoryBytes: 1536 * 1024 ** 2,
      cpus: 1.5,
      shmBytes: SHM_BYTES,
      pidsLimit: PIDS_LIMIT,
      dropCaps: DROP_CAPS,
      entrypoint: ['/bin/sh', '-c', 'exec /wrapper'],
      env: ['WIDTH=1280'],
    });
    const s = seen[0]!;
    expect(s.method).toBe('POST');
    expect(s.url).toBe('/containers/create?name=pickle-computer-t1');
    const b = s.body as { Env: string[]; HostConfig: Record<string, unknown> } & Record<string, unknown>;
    expect(b.Env).toEqual(['WIDTH=1280']); // 이 프로세스의 env 는 섞이지 않는다
    expect(b.Cmd).toBeUndefined();
    expect(b.Entrypoint).toEqual(['/bin/sh', '-c', 'exec /wrapper']);
    expect(JSON.stringify(s.body)).not.toMatch(/canary|jwt-secret|ANTHROPIC|SECRET|PASSWORD/);
    expect(b.HostConfig).toMatchObject({
      Memory: 1536 * 1024 ** 2,
      MemorySwap: 1536 * 1024 ** 2,
      NanoCpus: 1_500_000_000,
      ShmSize: SHM_BYTES,
      NetworkMode: 'pickle-net-t1',
      Privileged: false,
      PublishAllPorts: false,
      PortBindings: {},
      SecurityOpt: ['no-new-privileges:true'],
      CapDrop: DROP_CAPS,
      RestartPolicy: { Name: 'no' },
      Mounts: [{ Type: 'volume', Source: 'pickle-ws-u1', Target: '/workspace' }],
    });
    expect(b.HostConfig.Binds).toBeUndefined(); // docker.sock 등 호스트 경로를 붙이지 않는다
    expect(b.HostConfig.Devices).toBeUndefined();
  });

  it('live: env 읽기와 CPU 갱신', async () => {
    seen.length = 0;
    reply.push({ status: 200, json: { Config: { Env: ['A=1'] } } }, { status: 200, json: { Warnings: [] } });
    expect(await client.containerEnv('c1')).toEqual(['A=1']);
    await client.updateCpus('c1', 2);
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['GET /containers/c1/json', 'POST /containers/c1/update']);
    expect(seen[1]!.body).toEqual({ NanoCpus: 2_000_000_000 });
  });

  it('네트워크: 풀의 /24, 브리지, 라벨', async () => {
    seen.length = 0;
    reply.push({ status: 201, json: { Id: 'n1' } });
    await client.createNetwork({ name: 'pickle-net-t1', subnet: '10.240.3.0/24', gateway: '10.240.3.1', labels: { 'pickle.task': 't1' } });
    expect(seen[0]!.body).toMatchObject({ Name: 'pickle-net-t1', Driver: 'bridge', Internal: false, Labels: { 'pickle.task': 't1' }, IPAM: { Config: [{ Subnet: '10.240.3.0/24', Gateway: '10.240.3.1' }] } });
  });

  it('지우기: 강제·익명 볼륨 포함, 이미 없으면(404) 괜찮다', async () => {
    seen.length = 0;
    reply.push({ status: 404, json: { message: 'No such container' } }, { status: 404, json: { message: 'network not found' } });
    await client.removeContainer('c1');
    await client.removeNetwork('n1');
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['DELETE /containers/c1?force=true&v=true', 'DELETE /networks/n1']);
  });

  it('붙이기·떼기: 이미 붙었거나 이미 떨어졌으면 괜찮다', async () => {
    reply.push({ status: 403, json: { message: 'endpoint with name w already exists in network n1' } }, { status: 403, json: { message: 'container w is not connected to network n1' } });
    await client.connect('n1', 'w');
    await client.disconnect('n1', 'w');
    reply.push({ status: 500, json: { message: '진짜 오류' } });
    await expect(client.connect('n1', 'w')).rejects.toBeInstanceOf(DockerError);
  });

  // 이름이 앞선 작업 네트워크가 기본 게이트웨이를 가져가면 live 의 게시 포트가 끊긴다.
  it('붙이기: 그 네트워크는 기본 게이트웨이가 되지 않는다', async () => {
    seen.length = 0;
    await client.connect('n1', 'live');
    expect(seen[0]!.body).toEqual({ Container: 'live', EndpointConfig: { GwPriority: -1 } });
  });

  it('목록: 라벨로 거르고 응답을 풀어 읽는다', async () => {
    seen.length = 0;
    reply.push({
      status: 200,
      json: [{ Id: 'c1', Names: ['/pickle-computer-t1'], Labels: { 'pickle.task': 't1' }, State: 'running', Created: 1700000000, NetworkSettings: { Networks: { 'pickle-net-t1': { IPAddress: '10.240.0.2' } } } }],
    });
    const cs = await client.listContainers({ label: ['pickle.task'] });
    expect(decodeURIComponent(seen[0]!.url)).toContain('"label":["pickle.task"]');
    expect(cs).toEqual([{ id: 'c1', name: 'pickle-computer-t1', labels: { 'pickle.task': 't1' }, state: 'running', createdMs: 1700000000000, ips: { 'pickle-net-t1': '10.240.0.2' } }]);

    // 목록 응답에는 Containers 가 없다 — 상세 조회로 채운다.
    reply.push({ status: 200, json: [{ Id: 'n1', Name: 'bridge', IPAM: { Config: [{ Subnet: '172.17.0.0/16' }, {}] } }] }, { status: 200, json: { Id: 'n1', Containers: { x: {} } } });
    expect(await client.listNetworks('pickle.task')).toEqual([{ id: 'n1', name: 'bridge', labels: {}, subnets: ['172.17.0.0/16'], containerIds: ['x'] }]);
  });

  it('서비스 → 클라이언트: create 한 번에 엔진으로 나가는 호출 순서', async () => {
    seen.length = 0;
    const svc = new LauncherService({ docker: client, config: { ...loadLauncherConfig({}), workerContainer: 'w1' }, log: () => {} });
    reply.push(
      { status: 200, json: [] }, // 이 작업의 기존 컨테이너
      { status: 200, json: [] }, // 전체 라벨 컨테이너(칸 수)
      { status: 200, json: [{ Id: 'b', Name: 'bridge', IPAM: { Config: [{ Subnet: '172.17.0.0/16' }] } }] }, // allSubnets
      { status: 201, json: { Id: 'n1' } }, // createNetwork
      { status: 201, json: { Name: 'pickle-ws-11111111-1111-4111-8111-111111111111' } }, // volume
      { status: 201, json: { Id: 'c1' } }, // createContainer
      { status: 204 }, // start
      { status: 204 }, // connect
      { status: 200, json: [{ Id: 'c1', Names: ['/pickle-computer-task-a'], Labels: {}, State: 'running', Created: 1, NetworkSettings: { Networks: { 'pickle-net-task-a': { IPAddress: '10.240.0.2' } } } }] },
    );
    const ep = await svc.create('task-a', '11111111-1111-4111-8111-111111111111');
    expect(ep.host).toBe('10.240.0.2');
    expect(seen.map((s) => `${s.method} ${s.url.split('?')[0]}`)).toEqual([
      'GET /containers/json',
      'GET /containers/json',
      'GET /networks',
      'POST /networks/create',
      'POST /volumes/create',
      'POST /containers/create',
      'POST /containers/c1/start',
      'POST /networks/n1/connect',
      'GET /containers/json',
    ]);
    const created = seen.find((r) => r.url.startsWith('/containers/create'))!.body as { Env: string[] };
    expect(created.Env).toEqual(computerEnv(ep.neko!));
  });
});
