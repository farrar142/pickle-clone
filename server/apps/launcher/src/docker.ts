import http from 'node:http';

/** 도커 엔진 호출 중 launcher 가 쓰는 것만. 시험에서 가짜를 끼운다. */
export interface NetworkInfo {
  id: string;
  name: string;
  labels: Record<string, string>;
  subnets: string[];
  /** 붙어 있는 컨테이너 id */
  containerIds: string[];
}

export interface ContainerInfo {
  id: string;
  name: string;
  labels: Record<string, string>;
  state: string;
  /** 만든 시각(ms) */
  createdMs: number;
  /** 네트워크 이름 → 그 안의 IP */
  ips: Record<string, string>;
}

export interface NetworkSpec {
  name: string;
  subnet: string;
  gateway: string;
  labels: Record<string, string>;
}

export interface ContainerSpec {
  name: string;
  image: string;
  labels: Record<string, string>;
  network: string;
  volume: { name: string; target: string };
  memoryBytes: number;
  /** CPU 코어 수(소수 가능) → `NanoCpus` */
  cpus: number;
  shmBytes: number;
  pidsLimit: number;
  dropCaps: string[];
  /** 이미지의 시작 프로그램 대신 돌릴 것. */
  entrypoint: string[];
  /** `이름=값`. 여기 든 것만 컨테이너에 넘어간다. */
  env: string[];
}

export class DockerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'DockerError';
  }
}

export interface DockerEngine {
  /** 모든 네트워크(도커 기본 포함)의 서브넷. 풀에서 겹치지 않는 것을 고를 때 쓴다. */
  allSubnets(): Promise<string[]>;
  listNetworks(label: string): Promise<NetworkInfo[]>;
  createNetwork(spec: NetworkSpec): Promise<string>;
  removeNetwork(id: string): Promise<void>;
  /** [aliases] 는 그 네트워크에서 이 컨테이너를 부르는 다른 이름이다. */
  connect(networkId: string, containerId: string, aliases?: string[]): Promise<void>;
  disconnect(networkId: string, containerId: string): Promise<void>;
  listContainers(filters: { label?: string[]; status?: string[]; name?: string; id?: string }): Promise<ContainerInfo[]>;
  createContainer(spec: ContainerSpec): Promise<string>;
  start(id: string): Promise<void>;
  removeContainer(id: string): Promise<void>;
  /** 컨테이너를 만들 때 넘긴 env(이미지 기본값 포함). */
  containerEnv(id: string): Promise<string[]>;
  /** 돌고 있는 컨테이너의 CPU 코어 수를 바꾼다. */
  updateCpus(id: string, cpus: number): Promise<void>;
  ensureVolume(name: string, labels: Record<string, string>): Promise<void>;
  /** 없는 것을 지워도 성공이다. 컨테이너가 쓰는 중이면 실패한다. */
  removeVolume(name: string): Promise<void>;
}

export interface DockerClientOptions {
  /** 유닉스 소켓 경로나 윈도 파이프(`//./pipe/docker_engine`). */
  socketPath?: string;
  /** 시험용: `http://127.0.0.1:1234` */
  baseUrl?: string;
  timeoutMs?: number;
}

/** 도커 엔진 HTTP API 클라이언트(소켓). 필요한 호출만 얇게 감쌌다. */
export class DockerClient implements DockerEngine {
  constructor(private readonly o: DockerClientOptions) {}

  private request(method: string, path: string, body?: unknown, okStatuses: number[] = []): Promise<{ status: number; json: unknown }> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const target = this.o.baseUrl ? { ...urlParts(this.o.baseUrl) } : { socketPath: this.o.socketPath };
      const req = http.request(
        { ...target, method, path, timeout: this.o.timeoutMs ?? 60_000, headers: payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {} },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json: unknown;
            try {
              json = text ? JSON.parse(text) : null;
            } catch {
              json = text;
            }
            const status = res.statusCode ?? 0;
            if (status >= 400 && !okStatuses.includes(status)) {
              const msg = (json && typeof json === 'object' && 'message' in json ? String((json as { message: unknown }).message) : text).slice(0, 300);
              reject(new DockerError(status, `docker ${method} ${path.split('?')[0]} → ${status}: ${msg}`));
            } else resolve({ status, json });
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('docker 요청 시간 초과')));
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async allSubnets(): Promise<string[]> {
    const { json } = await this.request('GET', '/networks');
    return (json as RawNetwork[]).flatMap(subnetsOf);
  }

  async listNetworks(label: string): Promise<NetworkInfo[]> {
    const { json } = await this.request('GET', `/networks?filters=${encodeURIComponent(JSON.stringify({ label: [label] }))}`);
    // 목록 응답에는 붙은 컨테이너가 없다 — 하나씩 들여다봐야 안다(붙은 채로는 네트워크를 못 지운다).
    return Promise.all(
      (json as RawNetwork[]).map(async (n) => {
        const { json: detail } = await this.request('GET', `/networks/${encodeURIComponent(n.Id)}`, undefined, [404]);
        const d = (detail && typeof detail === 'object' && 'Id' in detail ? detail : n) as RawNetwork;
        return { id: n.Id, name: n.Name, labels: n.Labels ?? {}, subnets: subnetsOf(n), containerIds: Object.keys(d.Containers ?? {}) };
      }),
    );
  }

  async createNetwork(s: NetworkSpec): Promise<string> {
    const { json } = await this.request('POST', '/networks/create', {
      Name: s.name,
      Driver: 'bridge',
      CheckDuplicate: true,
      Internal: false,
      EnableIPv6: false,
      Labels: s.labels,
      IPAM: { Driver: 'default', Config: [{ Subnet: s.subnet, Gateway: s.gateway }] },
    });
    return (json as { Id: string }).Id;
  }

  async removeNetwork(id: string): Promise<void> {
    await this.request('DELETE', `/networks/${encodeURIComponent(id)}`, undefined, [404]);
  }

  async connect(networkId: string, containerId: string, aliases?: string[]): Promise<void> {
    try {
      // docker 는 이름이 앞선 네트워크를 기본 게이트웨이로 삼는다. 뒤에 붙는 것이 가져가면 게시한 포트의 응답 길이 바뀐다.
      await this.request('POST', `/networks/${encodeURIComponent(networkId)}/connect`, { Container: containerId, EndpointConfig: { GwPriority: -1, ...(aliases ? { Aliases: aliases } : {}) } });
    } catch (e) {
      // 이미 붙어 있으면 그대로 둔다.
      if (!(e instanceof DockerError && /already exists in network|endpoint with name .* already exists/i.test(e.message))) throw e;
    }
  }

  async disconnect(networkId: string, containerId: string): Promise<void> {
    try {
      await this.request('POST', `/networks/${encodeURIComponent(networkId)}/disconnect`, { Container: containerId, Force: true });
    } catch (e) {
      // 이미 떨어졌거나 없어졌으면 목적은 이뤄졌다.
      if (!(e instanceof DockerError && (e.status === 404 || /is not connected|No such/i.test(e.message)))) throw e;
    }
  }

  async listContainers(f: { label?: string[]; status?: string[]; name?: string; id?: string }): Promise<ContainerInfo[]> {
    const filters: Record<string, string[]> = {};
    if (f.label) filters.label = f.label;
    if (f.status) filters.status = f.status;
    if (f.name) filters.name = [f.name];
    if (f.id) filters.id = [f.id];
    const { json } = await this.request('GET', `/containers/json?all=true&filters=${encodeURIComponent(JSON.stringify(filters))}`);
    return (json as RawContainer[]).map((c) => ({
      id: c.Id,
      name: (c.Names?.[0] ?? '').replace(/^\//, ''),
      labels: c.Labels ?? {},
      state: c.State,
      createdMs: c.Created * 1000,
      ips: Object.fromEntries(Object.entries(c.NetworkSettings?.Networks ?? {}).map(([k, v]) => [k, v.IPAddress])),
    }));
  }

  async createContainer(s: ContainerSpec): Promise<string> {
    const { json } = await this.request('POST', `/containers/create?name=${encodeURIComponent(s.name)}`, {
      Image: s.image,
      // launcher 프로세스의 env 는 넘기지 않는다. 컨테이너가 받는 것은 `computerEnv` 뿐이다.
      Env: s.env,
      Entrypoint: s.entrypoint,
      Labels: s.labels,
      HostConfig: {
        Memory: s.memoryBytes,
        MemorySwap: s.memoryBytes,
        NanoCpus: Math.round(s.cpus * 1e9),
        ShmSize: s.shmBytes,
        PidsLimit: s.pidsLimit,
        NetworkMode: s.network,
        Mounts: [{ Type: 'volume', Source: s.volume.name, Target: s.volume.target }],
        Privileged: false,
        PublishAllPorts: false,
        PortBindings: {},
        CapDrop: s.dropCaps,
        SecurityOpt: ['no-new-privileges:true'],
        RestartPolicy: { Name: 'no' },
        AutoRemove: false,
      },
    });
    return (json as { Id: string }).Id;
  }

  async start(id: string): Promise<void> {
    await this.request('POST', `/containers/${encodeURIComponent(id)}/start`, undefined, [304]);
  }

  async removeContainer(id: string): Promise<void> {
    await this.request('DELETE', `/containers/${encodeURIComponent(id)}?force=true&v=true`, undefined, [404]);
  }

  async containerEnv(id: string): Promise<string[]> {
    const { json } = await this.request('GET', `/containers/${encodeURIComponent(id)}/json`);
    return (json as { Config?: { Env?: string[] } }).Config?.Env ?? [];
  }

  async updateCpus(id: string, cpus: number): Promise<void> {
    await this.request('POST', `/containers/${encodeURIComponent(id)}/update`, { NanoCpus: Math.round(cpus * 1e9) });
  }

  async removeVolume(name: string): Promise<void> {
    await this.request('DELETE', `/volumes/${encodeURIComponent(name)}`, undefined, [404]);
  }

  async ensureVolume(name: string, labels: Record<string, string>): Promise<void> {
    await this.request('POST', '/volumes/create', { Name: name, Labels: labels });
  }
}

interface RawNetwork {
  Id: string;
  Name: string;
  Labels?: Record<string, string>;
  IPAM?: { Config?: Array<{ Subnet?: string }> };
  Containers?: Record<string, unknown>;
}
interface RawContainer {
  Id: string;
  Names?: string[];
  Labels?: Record<string, string>;
  State: string;
  Created: number;
  NetworkSettings?: { Networks?: Record<string, { IPAddress: string }> };
}

const subnetsOf = (n: RawNetwork): string[] => (n.IPAM?.Config ?? []).flatMap((c) => (c.Subnet ? [c.Subnet] : []));

function urlParts(base: string): { host: string; port: number } {
  const u = new URL(base);
  return { host: u.hostname, port: Number(u.port) };
}
