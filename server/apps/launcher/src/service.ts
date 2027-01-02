import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { computerEntrypoint, isTaskId, isUserId, LauncherError, type ComputerEndpoint, type ComputerHost, type DevComputerTrust, type Launcher, type LauncherListing, type NekoCredentials } from '@pickle/computer';
import { API_PORT, CDP_PORT, computerEnv, containerName, DROP_CAPS, LABEL_TASK, LABEL_USER, networkName, PIDS_LIMIT, SHM_BYTES, volumeName, type LauncherConfig } from './config.js';
import { DockerError, type ContainerInfo, type DockerEngine, type NetworkInfo } from './docker.js';
import { pickSubnet } from './subnet.js';

const COMPOSE_PROJECT = 'com.docker.compose.project';
const COMPOSE_SERVICE = 'com.docker.compose.service';

export interface LauncherServiceOptions {
  docker: DockerEngine;
  config: LauncherConfig;
  now?: () => number;
  log?: (msg: string) => void;
  /** 자기 컨테이너 식별자(도커는 호스트 이름을 짧은 컨테이너 id 로 둔다). */
  selfId?: string;
}

/**
 * 컴퓨터 컨테이너 수명 전담. 입력은 id 뿐이고 이미지·메모리·볼륨·라벨·네트워크는 모두 여기서 고정한다.
 * 컨테이너와 네트워크에는 모두 `pickle.task` 라벨을 붙여 `list`·정리가 그것만 본다.
 */
export class LauncherService implements Launcher, ComputerHost {
  private readonly docker: DockerEngine;
  private readonly cfg: LauncherConfig;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  private readonly selfId: string;
  /** create 끼리 직렬화한다: 칸 수 확인과 서브넷 고르기가 서로 밟지 않게. */
  private createChain: Promise<unknown> = Promise.resolve();
  private lastSubnet: string | undefined;

  constructor(o: LauncherServiceOptions) {
    this.docker = o.docker;
    this.cfg = o.config;
    this.now = o.now ?? Date.now;
    this.log = o.log ?? ((m) => console.log(`[launcher] ${m}`));
    this.selfId = o.selfId ?? hostname();
  }

  create(taskId: string, userId: string): Promise<ComputerEndpoint> {
    if (!isTaskId(taskId)) return Promise.reject(new LauncherError('bad_request', 'taskId 가 올바르지 않다'));
    if (!isUserId(userId)) return Promise.reject(new LauncherError('bad_request', 'userId 가 올바르지 않다'));
    return this.serial(() => this.createOne(taskId, userId).catch((e: unknown) => {
      if (e instanceof LauncherError) throw e;
      throw new LauncherError('docker', e instanceof Error ? e.message : String(e));
    }));
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.createChain.then(fn);
    this.createChain = run.catch(() => {});
    return run;
  }

  private async createOne(taskId: string, userId: string): Promise<ComputerEndpoint> {
    const label = `${LABEL_TASK}=${taskId}`;
    const existing = (await this.docker.listContainers({ label: [label] }))[0];
    if (existing?.state === 'running') {
      // 같은 작업이 다시 부르면 새로 만들지 않고 같은 곳을 알려 준다.
      const nets = await this.docker.listNetworks(label);
      if (nets[0]) return this.endpoint(existing, nets[0], nekoFromEnv(await this.docker.containerEnv(existing.id)));
    }
    const all = await this.docker.listContainers({ label: [LABEL_TASK] });
    if (all.filter((c) => c.labels[LABEL_TASK] !== taskId).length >= this.cfg.maxConcurrent) {
      throw new LauncherError('busy', `컴퓨터 칸이 다 찼다(동시 ${this.cfg.maxConcurrent}개)`);
    }
    if (existing) await this.delete(taskId); // 멈춘 흔적이 있으면 치우고 새로 만든다

    const subnet = await this.createNetwork(taskId);
    try {
      const labels = { [LABEL_TASK]: taskId, [LABEL_USER]: userId };
      await this.docker.ensureVolume(volumeName(userId), { [LABEL_USER]: userId });
      const neko: NekoCredentials = { adminPassword: randomPassword(), userPassword: randomPassword() };
      const id = await this.docker.createContainer({
        name: containerName(taskId),
        image: this.cfg.image,
        labels,
        network: networkName(taskId),
        volume: { name: volumeName(userId), target: '/workspace' },
        memoryBytes: this.cfg.memLimitBytes,
        cpus: this.cfg.cpus,
        shmBytes: SHM_BYTES,
        pidsLimit: PIDS_LIMIT,
        dropCaps: DROP_CAPS,
        entrypoint: computerEntrypoint(this.devTrust()),
        env: computerEnv(neko),
      });
      await this.docker.start(id);
      const worker = await this.findWorker();
      if (worker) await this.docker.connect(subnet.id, worker);
      else this.log(`worker 컨테이너를 찾지 못했다 — ${taskId} 의 네트워크에 붙이지 않았다`);
      await this.connectDevTls(subnet.id);
      const c = (await this.docker.listContainers({ label: [label] }))[0];
      if (!c) throw new LauncherError('docker', '만든 컨테이너를 찾지 못했다');
      return this.endpoint(c, subnet, neko);
    } catch (e) {
      await this.delete(taskId).catch((e2) => this.log(`정리 실패 ${taskId}: ${e2 instanceof Error ? e2.message : String(e2)}`));
      throw e;
    }
  }

  /** 풀에서 /24 를 골라 네트워크를 만든다. 다른 곳이 먼저 같은 대역을 잡았으면(겹침) 다시 고른다. */
  private async createNetwork(taskId: string): Promise<NetworkInfo> {
    const name = networkName(taskId);
    for (let attempt = 0; attempt < 5; attempt++) {
      const picked = pickSubnet(this.cfg.subnetPool, await this.docker.allSubnets(), this.lastSubnet);
      if (!picked) throw new LauncherError('busy', '작업 네트워크 대역이 모자란다');
      try {
        const id = await this.docker.createNetwork({ name, subnet: picked.subnet, gateway: picked.gateway, labels: { [LABEL_TASK]: taskId } });
        this.lastSubnet = picked.subnet;
        return { id, name, labels: { [LABEL_TASK]: taskId }, subnets: [picked.subnet], containerIds: [] };
      } catch (e) {
        if (e instanceof DockerError && /overlap|already in use/i.test(e.message)) continue;
        throw e;
      }
    }
    throw new LauncherError('docker', '겹치지 않는 대역을 잡지 못했다');
  }

  private endpoint(c: ContainerInfo, net: NetworkInfo, neko: NekoCredentials | undefined): ComputerEndpoint {
    const host = c.ips[net.name];
    if (!host) throw new LauncherError('docker', '컴퓨터 컨테이너의 주소를 알 수 없다');
    const expiresAt = new Date(c.createdMs + this.cfg.maxAgeSeconds * 1000).toISOString();
    return { id: c.id, host, cdpPort: CDP_PORT, apiPort: API_PORT, ...(neko ? { neko } : {}), expiresAt };
  }

  /** worker 컨테이너: 설정으로 지정했으면 그것, 아니면 자기와 같은 compose 프로젝트의 `worker` 서비스. */
  private async findWorker(): Promise<string | null> {
    return this.cfg.workerContainer || this.findService('worker');
  }

  /** 같은 compose 프로젝트에서 돌고 있는 서비스의 컨테이너. */
  private async findService(service: string): Promise<string | null> {
    try {
      const self = (await this.docker.listContainers({ id: this.selfId }))[0];
      const project = self?.labels[COMPOSE_PROJECT];
      if (!project) return null;
      const found = (await this.docker.listContainers({ label: [`${COMPOSE_PROJECT}=${project}`, `${COMPOSE_SERVICE}=${service}`], status: ['running'] }))[0];
      return found?.id ?? null;
    } catch {
      return null;
    }
  }

  /** 시험 CA. 아직 만들어지지 않았으면 믿지 않고 띄운다. */
  private devTrust(): DevComputerTrust | undefined {
    const dev = this.cfg.devTls;
    if (!dev) return undefined;
    try {
      return { ca: readFileSync(dev.caFile, 'utf8'), hosts: dev.hosts };
    } catch {
      this.log(`시험 CA 를 읽지 못했다 — ${dev.caFile}`);
      return undefined;
    }
  }

  /** 가짜 https 서버를 작업 네트워크에 붙인다. 그 서비스를 켜지 않은 구성이면 지나간다. */
  private async connectDevTls(networkId: string): Promise<void> {
    const dev = this.cfg.devTls;
    const peer = dev && (await this.findService(dev.service));
    if (peer) await this.docker.connect(networkId, peer, dev!.hosts);
  }

  /** live 를 작업 네트워크에 붙이고 컴퓨터의 CPU 를 올린다. 여러 번 불러도 같다. */
  attachLive(taskId: string): Promise<void> {
    if (!isTaskId(taskId)) return Promise.reject(new LauncherError('bad_request', 'taskId 가 올바르지 않다'));
    return this.serial(() => this.dockerErrors(async () => {
      const live = this.cfg.liveContainer;
      if (!live) throw new LauncherError('docker', 'LAUNCHER_LIVE_CONTAINER 가 없어 live 를 붙일 수 없다');
      const label = `${LABEL_TASK}=${taskId}`;
      const c = (await this.docker.listContainers({ label: [label], status: ['running'] }))[0];
      const net = (await this.docker.listNetworks(label))[0];
      if (!c || !net) throw new LauncherError('bad_request', '넘길 컴퓨터가 없다');
      await this.docker.connect(net.id, live);
      try {
        await this.docker.updateCpus(c.id, this.cfg.takeoverCpus);
      } catch (e) {
        await this.docker.disconnect(net.id, live).catch((e2) => this.log(`live 떼기 실패 ${taskId}: ${message(e2)}`));
        throw e;
      }
    }));
  }

  /** live 를 떼고 CPU 를 되돌린다. 붙어 있지 않거나 컴퓨터가 이미 없어도 된다. */
  detachLive(taskId: string): Promise<void> {
    if (!isTaskId(taskId)) return Promise.reject(new LauncherError('bad_request', 'taskId 가 올바르지 않다'));
    return this.serial(() => this.dockerErrors(async () => {
      const label = `${LABEL_TASK}=${taskId}`;
      const live = this.cfg.liveContainer;
      if (live) for (const n of await this.docker.listNetworks(label)) await this.docker.disconnect(n.id, live);
      for (const c of await this.docker.listContainers({ label: [label], status: ['running'] })) await this.docker.updateCpus(c.id, this.cfg.cpus);
    }));
  }

  private async dockerErrors<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof LauncherError) throw e;
      throw new LauncherError('docker', message(e));
    }
  }

  /** 컨테이너·네트워크를 지운다. 없는 것은 넘어가고, 하나가 실패해도 나머지는 계속한 뒤 마지막에 알린다. */
  async delete(taskId: string): Promise<void> {
    if (!isTaskId(taskId)) throw new LauncherError('bad_request', 'taskId 가 올바르지 않다');
    const label = `${LABEL_TASK}=${taskId}`;
    const errors: string[] = [];
    const attempt = async (what: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (e) {
        errors.push(`${what}: ${message(e)}`);
      }
    };
    const containers = await this.docker.listContainers({ label: [label] });
    const nets = await this.docker.listNetworks(label);
    // live 는 멈춰 있으면 네트워크의 붙은 목록에 없다. 붙은 채 네트워크가 사라지면 다시 뜨지 못하므로 이름으로도 뗀다.
    const live = this.cfg.liveContainer;
    if (live) for (const n of nets) await attempt(`live 떼기 ${n.name}`, () => this.docker.disconnect(n.id, live));
    // 네트워크에 붙은 worker 를 먼저 뗀다 — 붙은 채로는 네트워크를 못 지운다.
    const own = new Set(containers.map((c) => c.id));
    for (const n of nets) for (const cid of n.containerIds) if (!own.has(cid)) await attempt(`떼기 ${n.name}`, () => this.docker.disconnect(n.id, cid));
    for (const c of containers) await attempt(`컨테이너 ${c.name}`, () => this.docker.removeContainer(c.id));
    for (const n of nets) await attempt(`네트워크 ${n.name}`, () => this.docker.removeNetwork(n.id));
    if (errors.length) throw new LauncherError('docker', `정리하지 못한 것이 있다 — ${errors.join('; ')}`);
  }

  async list(): Promise<LauncherListing> {
    const [cs, ns] = await Promise.all([this.docker.listContainers({ label: [LABEL_TASK] }), this.docker.listNetworks(LABEL_TASK)]);
    return {
      containers: cs.map((c) => ({ taskId: c.labels[LABEL_TASK]!, id: c.id, state: c.state, createdAt: new Date(c.createdMs).toISOString() })),
      networks: ns.map((n) => ({ taskId: n.labels[LABEL_TASK]!, id: n.id, name: n.name })),
    };
  }

  async ensureVolume(userId: string): Promise<void> {
    if (!isUserId(userId)) throw new LauncherError('bad_request', 'userId 가 올바르지 않다');
    await this.docker.ensureVolume(volumeName(userId), { [LABEL_USER]: userId });
  }

  async removeVolume(userId: string): Promise<void> {
    if (!isUserId(userId)) throw new LauncherError('bad_request', 'userId 가 올바르지 않다');
    await this.docker.removeVolume(volumeName(userId));
  }

  /** worker 가 못 지운 오래된 것을 지운다(안전망). 지운 작업 수를 돌려준다. */
  reapExpired(): Promise<number> {
    // create 도중의(네트워크만 있는) 작업을 지우지 않게 create 와 같은 줄에 선다.
    return this.serial(() => this.reapNow());
  }

  private async reapNow(): Promise<number> {
    const cutoff = this.now() - this.cfg.maxAgeSeconds * 1000;
    const { containers, networks } = await this.list();
    const old = new Set(containers.filter((c) => Date.parse(c.createdAt) < cutoff).map((c) => c.taskId));
    // 컨테이너 없이 네트워크만 남은 것은 나이를 모르니 컨테이너가 없는 것으로 보고 지운다.
    for (const n of networks) if (!containers.some((c) => c.taskId === n.taskId)) old.add(n.taskId);
    let n = 0;
    for (const taskId of old) {
      try {
        await this.delete(taskId);
        this.log(`오래된 컴퓨터 정리: ${taskId}`);
        n++;
      } catch (e) {
        this.log(`오래된 컴퓨터 정리 실패 ${taskId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return n;
  }
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const randomPassword = (): string => randomBytes(24).toString('base64url');

/** 이미 뜬 컨테이너의 neko 비밀번호(launcher 가 다시 떠도 컨테이너가 갖고 있다). 옛 launcher 가 만든 것에는 없다. */
function nekoFromEnv(env: string[]): NekoCredentials | undefined {
  const value = (key: string) => env.find((e) => e.startsWith(`${key}=`))?.slice(key.length + 1);
  const adminPassword = value('NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD');
  const userPassword = value('NEKO_MEMBER_MULTIUSER_USER_PASSWORD');
  return adminPassword && userPassword ? { adminPassword, userPassword } : undefined;
}
