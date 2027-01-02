import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { computerEntrypoint, LauncherError } from '@pickle/computer';
import { DEFAULT_IMAGE, loadLauncherConfig, type LauncherConfig } from '../src/config.js';
import { LauncherService } from '../src/service.js';
import { FakeDocker } from './fakeDocker.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

let docker: FakeDocker;
let cfg: LauncherConfig;
let svc: LauncherService;
const logs: string[] = [];

beforeEach(() => {
  docker = new FakeDocker();
  cfg = loadLauncherConfig({});
  logs.length = 0;
  svc = new LauncherService({ docker, config: cfg, now: () => docker.now, selfId: 'launcher0', log: (m) => logs.push(m) });
});

describe('create', () => {
  it('고정 옵션으로 전용 네트워크와 컨테이너를 만들고 worker 를 붙인다', async () => {
    const ep = await svc.create('task-a', U1);
    expect(ep).toEqual({
      id: expect.any(String),
      host: expect.stringMatching(/^10\.240\.0\.\d+$/),
      cdpPort: 9222,
      apiPort: 10001,
      neko: { adminPassword: expect.stringMatching(/^[\w-]{32}$/), userPassword: expect.stringMatching(/^[\w-]{32}$/) },
      expiresAt: new Date(docker.now + 3600_000).toISOString(),
    });

    const net = [...docker.networks.values()].find((n) => n.name === 'pickle-net-task-a')!;
    expect(net.subnet).toBe('10.240.0.0/24');
    expect(net.labels).toEqual({ 'pickle.task': 'task-a' });
    expect(net.containerIds).toContain('worker0'); // worker 가 같은 네트워크에 붙었다
    expect(net.containerIds).not.toContain('launcher0'); // launcher 는 컴퓨터 네트워크에 붙지 않는다

    const c = [...docker.containers.values()].find((x) => x.name === 'pickle-computer-task-a')!;
    expect(c.state).toBe('running');
    expect(c.labels).toEqual({ 'pickle.task': 'task-a', 'pickle.user': U1 });
    expect(c.spec).toMatchObject({
      image: DEFAULT_IMAGE,
      network: 'pickle-net-task-a',
      volume: { name: `pickle-ws-${U1}`, target: '/workspace' },
      memoryBytes: 1536 * 1024 ** 2,
    });
    expect(c.spec!.dropCaps).toContain('NET_RAW');
    expect(c.spec!.entrypoint).toEqual(computerEntrypoint());
    expect(docker.volumes.get(`pickle-ws-${U1}`)).toEqual({ 'pickle.user': U1 });
  });

  it('시험 https 서버를 켠 구성이면 그 서비스를 이름을 붙여 작업 네트워크에 붙이고 컴퓨터에 CA 를 준다', async () => {
    docker.addContainer({ id: 'tls0', name: 'pickle-clone-dev-tls-1', labels: { 'com.docker.compose.project': 'pickle-clone', 'com.docker.compose.service': 'dev-tls' } });
    const caFile = join(mkdtempSync(join(tmpdir(), 'dev-ca-')), 'ca.crt');
    writeFileSync(caFile, '-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n');
    const dev = loadLauncherConfig({ DEV_COMPUTER_CA_FILE: caFile, DEV_COMPUTER_PEER_SERVICE: 'dev-tls', DEV_COMPUTER_PEER_HOSTS: 'dev-mcp.test' });
    svc = new LauncherService({ docker, config: dev, selfId: 'launcher0', log: (m) => logs.push(m) });
    await svc.create('task-a', U1);
    const net = [...docker.networks.values()].find((n) => n.name === 'pickle-net-task-a')!;
    expect(net.containerIds).toContain('tls0');
    expect(docker.aliases.get('tls0')).toEqual(['dev-mcp.test']);
    const c = [...docker.containers.values()].find((x) => x.name === 'pickle-computer-task-a')!;
    expect(c.spec!.entrypoint).toEqual(computerEntrypoint({ ca: '-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n', hosts: ['dev-mcp.test'] }));
    expect(c.spec!.entrypoint.join('\n')).toContain('"CACertificates":["QUJD"]');
    await svc.delete('task-a');
    expect(docker.networks.size).toBe([...docker.networks.values()].filter((n) => !n.name.startsWith('pickle-net-')).length);
  });

  it('운영 구성의 컴퓨터는 시험 CA 도 바로 잇는 이름도 받지 않는다', () => {
    expect(cfg.devTls).toBeUndefined();
    expect(computerEntrypoint().join('\n')).not.toContain('CACertificates');
    expect(computerEntrypoint().at(-1)).toBe('');
    expect(() => loadLauncherConfig({ DEV_COMPUTER_CA_FILE: '/x' })).toThrow('함께');
  });

  it('작업마다 다른 /24 를 받는다', async () => {
    await svc.create('task-a', U1);
    await svc.create('task-b', U2);
    const subnets = [...docker.networks.values()].filter((n) => n.name.startsWith('pickle-net-')).map((n) => n.subnet);
    expect(subnets).toEqual(['10.240.0.0/24', '10.240.1.0/24']);
  });

  it('동시에 부른 create 도 같은 대역을 잡지 않는다', async () => {
    const res = await Promise.allSettled([svc.create('task-a', U1), svc.create('task-b', U2), svc.create('task-c', U1)]);
    expect(res.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    expect(((res[2] as PromiseRejectedResult).reason as LauncherError).code).toBe('busy');
    expect(docker.leftovers().containers).toHaveLength(2);
  });

  it('칸이 다 차면 busy 이고 아무것도 만들지 않는다', async () => {
    await svc.create('task-a', U1);
    await svc.create('task-b', U2);
    const before = docker.networks.size;
    await expect(svc.create('task-c', U1)).rejects.toMatchObject({ code: 'busy' });
    expect(docker.networks.size).toBe(before);
    await svc.delete('task-a');
    await expect(svc.create('task-c', U1)).resolves.toBeTruthy(); // 비면 다시 받는다
  });

  it('같은 작업을 다시 부르면 새로 만들지 않고 같은 곳을 알려 준다', async () => {
    const a = await svc.create('task-a', U1);
    const b = await svc.create('task-a', U1);
    expect(b).toEqual(a);
    expect(docker.leftovers().containers).toHaveLength(1);
  });

  it('입력 검증', async () => {
    await expect(svc.create('../x', U1)).rejects.toMatchObject({ code: 'bad_request' });
    await expect(svc.create('a b', U1)).rejects.toMatchObject({ code: 'bad_request' });
    await expect(svc.create('task-a', 'not-a-uuid')).rejects.toMatchObject({ code: 'bad_request' });
    await expect(svc.create('', U1)).rejects.toMatchObject({ code: 'bad_request' });
    await expect(svc.delete('x;rm')).rejects.toMatchObject({ code: 'bad_request' });
    await expect(svc.ensureVolume('../../etc')).rejects.toMatchObject({ code: 'bad_request' });
    expect(docker.calls).toEqual([]);
  });

  it.each(['createNetwork', 'ensureVolume', 'createContainer', 'start', 'connect'])('%s 가 실패하면 만든 것을 모두 지운다', async (op) => {
    docker.failOn.add(op);
    await expect(svc.create('task-a', U1)).rejects.toBeInstanceOf(LauncherError);
    expect(docker.leftovers()).toEqual({ containers: [], networks: [] });
    expect(docker.networks.get('net1')?.containerIds ?? []).not.toContain('worker0');
  });

  it('대역이 겹쳐 네트워크 만들기가 실패하면 다른 대역으로 다시 시도한다', async () => {
    const real = docker.createNetwork.bind(docker);
    let first = true;
    docker.createNetwork = async (s) => {
      if (first) {
        first = false;
        // 다른 곳이 같은 순간 그 대역을 잡았다.
        docker.networks.set('rival', { id: 'rival', name: 'rival', labels: {}, subnets: [s.subnet], subnet: s.subnet, containerIds: [] });
      }
      return real(s);
    };
    await svc.create('task-a', U1);
    expect([...docker.networks.values()].find((n) => n.name === 'pickle-net-task-a')!.subnet).toBe('10.240.1.0/24');
  });

  it('풀이 다 차면 busy', async () => {
    for (let i = 0; i < 256; i++) docker.networks.set(`x${i}`, { id: `x${i}`, name: `x${i}`, labels: {}, subnets: [`10.240.${i}.0/24`], subnet: `10.240.${i}.0/24`, containerIds: [] });
    await expect(svc.create('task-a', U1)).rejects.toMatchObject({ code: 'busy' });
  });

  it('LAUNCHER_WORKER_CONTAINER 로 worker 를 직접 지정할 수 있다', async () => {
    docker.addContainer({ id: 'smoke-worker', name: 'smoke-worker' });
    const s = new LauncherService({ docker, config: { ...cfg, workerContainer: 'smoke-worker' }, selfId: 'nope', log: () => {} });
    await s.create('task-a', U1);
    expect([...docker.networks.values()].find((n) => n.name === 'pickle-net-task-a')!.containerIds).toContain('smoke-worker');
  });

  it('worker 를 못 찾으면 알리고 붙이지 않은 채 돌려준다', async () => {
    docker.containers.delete('worker0');
    await svc.create('task-a', U1);
    expect(logs.join('\n')).toContain('worker 컨테이너를 찾지 못했다');
  });
});

describe('delete', () => {
  it('컨테이너·네트워크를 지우고 worker 를 먼저 뗀다', async () => {
    await svc.create('task-a', U1);
    docker.calls.length = 0;
    await svc.delete('task-a');
    expect(docker.leftovers()).toEqual({ containers: [], networks: [] });
    expect(docker.calls).toEqual(['disconnect', 'removeContainer', 'removeNetwork']);
    expect(docker.containers.has('worker0')).toBe(true); // worker 자신은 그대로
    expect(docker.volumes.has(`pickle-ws-${U1}`)).toBe(true); // 사용자 볼륨은 남는다
  });

  it('없는 작업·두 번 지우기는 조용히 지나간다', async () => {
    await svc.delete('nothing');
    await svc.create('task-a', U1);
    await svc.delete('task-a');
    await svc.delete('task-a');
  });

  it('한 단계가 실패해도 나머지를 지우고 마지막에 알린다', async () => {
    await svc.create('task-a', U1);
    docker.failOn.add('disconnect');
    await expect(svc.delete('task-a')).rejects.toMatchObject({ code: 'docker' });
    expect(docker.containers.has('c2')).toBe(false); // 컨테이너는 지워졌다
    docker.failOn.clear();
    await svc.delete('task-a'); // 다시 부르면 마저 정리된다
    expect(docker.leftovers()).toEqual({ containers: [], networks: [] });
  });

  it('다른 작업은 건드리지 않는다', async () => {
    await svc.create('task-a', U1);
    await svc.create('task-b', U2);
    await svc.delete('task-a');
    expect(docker.leftovers()).toEqual({ containers: ['pickle-computer-task-b'], networks: ['pickle-net-task-b'] });
  });
});

describe('list·reap', () => {
  it('라벨이 붙은 컨테이너와 네트워크만 돌려준다', async () => {
    await svc.create('task-a', U1);
    const l = await svc.list();
    expect(l.containers.map((c) => c.taskId)).toEqual(['task-a']);
    expect(l.networks.map((n) => n.taskId)).toEqual(['task-a']);
    expect(l.containers[0]!.createdAt).toBe(new Date(docker.now).toISOString());
  });

  it('오래된 것과 컨테이너 없는 네트워크만 지운다', async () => {
    await svc.create('task-a', U1);
    docker.now += 3_599_000;
    await svc.create('task-b', U2);
    // 컨테이너 없이 남은 네트워크(만들다 죽은 흔적)
    docker.networks.set('orphan', { id: 'orphan', name: 'pickle-net-orphan', labels: { 'pickle.task': 'orphan' }, subnets: ['10.240.9.0/24'], subnet: '10.240.9.0/24', containerIds: [] });
    docker.now += 2_000; // task-a 는 3601초, task-b 는 2초
    expect(await svc.reapExpired()).toBe(2);
    expect(docker.leftovers()).toEqual({ containers: ['pickle-computer-task-b'], networks: ['pickle-net-task-b'] });
  });
});

describe('live 붙이기·떼기', () => {
  const liveOf = (taskId: string) => [...docker.networks.values()].find((n) => n.name === `pickle-net-${taskId}`)!.containerIds;
  const cpusOf = (taskId: string) => [...docker.containers.values()].find((c) => c.name === `pickle-computer-${taskId}`)!.spec!.cpus;

  beforeEach(async () => {
    docker.addContainer({ id: 'live0', name: 'pickle-live' });
    svc = new LauncherService({ docker, config: { ...cfg, liveContainer: 'pickle-live' }, now: () => docker.now, selfId: 'launcher0', log: (m) => logs.push(m) });
    await svc.create('task-a', U1);
  });

  it('작업 네트워크에 live 를 붙이고 CPU 를 올리며, 떼면 되돌린다. 여러 번 불러도 같다', async () => {
    await svc.attachLive('task-a');
    await svc.attachLive('task-a');
    expect(liveOf('task-a').filter((c) => c === 'live0')).toHaveLength(1);
    expect(cpusOf('task-a')).toBe(2);
    await svc.detachLive('task-a');
    await svc.detachLive('task-a');
    expect(liveOf('task-a')).not.toContain('live0');
    expect(cpusOf('task-a')).toBe(1);
  });

  it('컴퓨터를 지울 때 live 도 뗀다', async () => {
    await svc.attachLive('task-a');
    await svc.delete('task-a');
    expect(docker.leftovers()).toEqual({ containers: [], networks: [] });
    await expect(svc.detachLive('task-a')).resolves.toBeUndefined();
  });

  it('컴퓨터가 없거나 live 설정이 없으면 거절하고 아무것도 붙이지 않는다', async () => {
    await expect(svc.attachLive('task-none')).rejects.toMatchObject({ code: 'bad_request' });
    const bare = new LauncherService({ docker, config: cfg, selfId: 'launcher0', log: () => {} });
    await expect(bare.attachLive('task-a')).rejects.toMatchObject({ code: 'docker' });
    expect(liveOf('task-a')).not.toContain('live0');
  });

  it('CPU 를 못 올리면 붙인 live 를 도로 뗀다', async () => {
    docker.failOn.add('updateCpus');
    await expect(svc.attachLive('task-a')).rejects.toMatchObject({ code: 'docker' });
    expect(liveOf('task-a')).not.toContain('live0');
  });

  it('같은 작업을 다시 부르면 컨테이너가 가진 neko 비밀번호를 그대로 알려 준다', async () => {
    const again = await svc.create('task-a', U1);
    const c = [...docker.containers.values()].find((x) => x.name === 'pickle-computer-task-a')!;
    expect(c.spec!.env).toContain(`NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD=${again.neko!.adminPassword}`);
    const other = await svc.create('task-b', U2);
    expect(other.neko!.adminPassword).not.toBe(again.neko!.adminPassword);
  });
});
