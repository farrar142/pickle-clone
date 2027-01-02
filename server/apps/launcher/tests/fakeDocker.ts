import { DockerError, type ContainerInfo, type ContainerSpec, type DockerEngine, type NetworkInfo, type NetworkSpec } from '../src/docker.js';
import { parseCidr } from '../src/subnet.js';

interface FakeNet extends NetworkInfo {
  subnet: string;
}
interface FakeContainer extends ContainerInfo {
  spec: ContainerSpec | null;
}

/** 도커 엔진 대신: 이름 중복·서브넷 겹침·붙은 채로 네트워크 삭제 불가 같은 규칙만 흉내 낸다. */
export class FakeDocker implements DockerEngine {
  networks = new Map<string, FakeNet>();
  containers = new Map<string, FakeContainer>();
  volumes = new Map<string, Record<string, string>>();
  calls: string[] = [];
  /** 이름이 여기 있으면 그 호출을 실패시킨다. */
  failOn = new Set<string>();
  now = 1_700_000_000_000;
  private seq = 0;

  constructor() {
    // 도커 기본 브리지(풀과 무관)와 compose 로 뜬 launcher·worker.
    this.networks.set('bridge0', { id: 'bridge0', name: 'bridge', labels: {}, subnets: ['172.17.0.0/16'], subnet: '172.17.0.0/16', containerIds: [] });
    this.addContainer({ id: 'launcher0', name: 'pickle-clone-launcher-1', labels: { 'com.docker.compose.project': 'pickle-clone', 'com.docker.compose.service': 'launcher' }, state: 'running' });
    this.addContainer({ id: 'worker0', name: 'pickle-clone-worker-1', labels: { 'com.docker.compose.project': 'pickle-clone', 'com.docker.compose.service': 'worker' }, state: 'running' });
  }

  addContainer(c: Partial<ContainerInfo> & { id: string }): void {
    this.containers.set(c.id, { name: c.id, labels: {}, state: 'running', createdMs: this.now, ips: {}, spec: null, ...c });
  }

  private fail(op: string): void {
    this.calls.push(op);
    if (this.failOn.has(op)) throw new DockerError(500, `가짜 실패: ${op}`);
  }

  async allSubnets(): Promise<string[]> {
    return [...this.networks.values()].map((n) => n.subnet);
  }
  async listNetworks(label: string): Promise<NetworkInfo[]> {
    const [k, v] = label.split('=');
    return [...this.networks.values()].filter((n) => (v === undefined ? k! in n.labels : n.labels[k!] === v));
  }
  async createNetwork(s: NetworkSpec): Promise<string> {
    this.fail('createNetwork');
    if ([...this.networks.values()].some((n) => n.name === s.name)) throw new DockerError(409, `network with name ${s.name} already exists`);
    const a = parseCidr(s.subnet);
    for (const n of this.networks.values()) {
      const b = parseCidr(n.subnet);
      if (a.start <= b.end && b.start <= a.end) throw new DockerError(403, 'Pool overlaps with other one on this address space');
    }
    const id = `net${++this.seq}`;
    this.networks.set(id, { id, name: s.name, labels: s.labels, subnets: [s.subnet], subnet: s.subnet, containerIds: [] });
    return id;
  }
  async removeNetwork(id: string): Promise<void> {
    this.fail('removeNetwork');
    const n = this.networks.get(id);
    if (!n) return;
    if (n.containerIds.length) throw new DockerError(403, `network ${n.name} has active endpoints`);
    this.networks.delete(id);
  }
  /** 붙일 때 준 다른 이름(컨테이너 id → 이름들). */
  readonly aliases = new Map<string, string[]>();
  async connect(networkId: string, containerId: string, aliases?: string[]): Promise<void> {
    this.fail('connect');
    const n = this.networks.get(networkId)!;
    const c = this.find(containerId);
    if (aliases) this.aliases.set(c.id, aliases);
    if (!n.containerIds.includes(c.id)) n.containerIds.push(c.id);
    c.ips[n.name] = this.ip(n);
  }
  async disconnect(networkId: string, containerId: string): Promise<void> {
    this.fail('disconnect');
    const n = this.networks.get(networkId);
    if (!n) return;
    const c = [...this.containers.values()].find((x) => x.id === containerId || x.name === containerId);
    n.containerIds = n.containerIds.filter((x) => x !== c?.id);
    delete c?.ips[n.name];
  }
  async listContainers(f: { label?: string[]; status?: string[]; name?: string; id?: string }): Promise<ContainerInfo[]> {
    return [...this.containers.values()].filter((c) => {
      if (f.id && !c.id.startsWith(f.id)) return false;
      if (f.status && !f.status.includes(c.state)) return false;
      return (f.label ?? []).every((l) => {
        const [k, v] = l.split('=');
        return v === undefined ? k! in c.labels : c.labels[k!] === v;
      });
    });
  }
  async createContainer(s: ContainerSpec): Promise<string> {
    this.fail('createContainer');
    const net = [...this.networks.values()].find((n) => n.name === s.network);
    if (!net) throw new DockerError(404, `network ${s.network} not found`);
    const id = `c${++this.seq}`;
    this.containers.set(id, { id, name: s.name, labels: s.labels, state: 'created', createdMs: this.now, ips: {}, spec: s });
    return id;
  }
  async start(id: string): Promise<void> {
    this.fail('start');
    const c = this.containers.get(id)!;
    const net = [...this.networks.values()].find((n) => n.name === c.spec!.network)!;
    net.containerIds.push(id);
    c.ips[net.name] = this.ip(net);
    c.state = 'running';
  }
  async removeContainer(id: string): Promise<void> {
    this.fail('removeContainer');
    const c = this.containers.get(id);
    if (!c) return;
    for (const n of this.networks.values()) n.containerIds = n.containerIds.filter((x) => x !== id);
    this.containers.delete(id);
  }
  async containerEnv(id: string): Promise<string[]> {
    return this.containers.get(id)?.spec?.env ?? [];
  }
  async updateCpus(id: string, cpus: number): Promise<void> {
    this.fail('updateCpus');
    const c = this.containers.get(id)!;
    c.spec = { ...c.spec!, cpus };
  }
  async ensureVolume(name: string, labels: Record<string, string>): Promise<void> {
    this.fail('ensureVolume');
    if (!this.volumes.has(name)) this.volumes.set(name, labels);
  }

  async removeVolume(name: string): Promise<void> {
    this.fail('removeVolume');
    this.volumes.delete(name);
  }

  /** 시험 확인용: 작업 라벨이 붙은 것들. */
  leftovers(): { containers: string[]; networks: string[] } {
    return {
      containers: [...this.containers.values()].filter((c) => 'pickle.task' in c.labels).map((c) => c.name),
      networks: [...this.networks.values()].filter((n) => 'pickle.task' in n.labels).map((n) => n.name),
    };
  }

  /** 엔진처럼 id 나 이름으로 찾는다. */
  private find(ref: string): FakeContainer {
    const c = [...this.containers.values()].find((x) => x.id === ref || x.name === ref);
    if (!c) throw new DockerError(404, `No such container: ${ref}`);
    return c;
  }

  private ip(n: FakeNet): string {
    const base = n.subnet.split('/')[0]!.split('.').slice(0, 3).join('.');
    return `${base}.${2 + n.containerIds.length}`;
  }
}
