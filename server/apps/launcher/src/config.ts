/** 컴퓨터 컨테이너 안에서 브라우저 CDP 와 `/fs`·`/process` API 가 듣는 포트(kernel-images 가 정한 값). */
export const CDP_PORT = 9222;
export const API_PORT = 10001;
/** 공유 메모리(`/dev/shm`) 크기. 브라우저가 쓴다. 메모리 한도(`mem_limit`)에 포함된다. */
export const SHM_BYTES = 512 * 1024 * 1024;
export const PIDS_LIMIT = 1024;
/** 브라우저에 필요 없는 권한을 뗀다(특권 없음·`no-new-privileges` 와 함께). */
export const DROP_CAPS = ['NET_RAW', 'MKNOD', 'AUDIT_WRITE', 'SETFCAP'];

export const LABEL_TASK = 'pickle.task';
export const LABEL_USER = 'pickle.user';

export const networkName = (taskId: string): string => `pickle-net-${taskId}`;
export const containerName = (taskId: string): string => `pickle-computer-${taskId}`;
export const volumeName = (userId: string): string => `pickle-ws-${userId}`;

export interface LauncherConfig {
  /** 이 이미지만 띄운다. 다이제스트로 고정된 값이어야 한다. */
  image: string;
  memLimitBytes: number;
  /** 컨테이너 하나가 쓸 수 있는 CPU 코어 수(소수 가능). 한 작업이 호스트를 다 먹지 않게 한다. */
  cpus: number;
  maxConcurrent: number;
  /** 작업 네트워크를 /24 로 떼어 내는 풀(CIDR). */
  subnetPool: string;
  host: string;
  port: number;
  /** docker 엔진 소켓(리눅스) 또는 이름 있는 파이프(윈도). */
  dockerSocket: string;
  /** 작업 네트워크에 붙일 worker 컨테이너(이름·id). 비면 compose 라벨로 찾는다. */
  workerContainer?: string;
  /** 이 시간(초)보다 오래 산 컨테이너는 worker 가 못 지웠다고 보고 지운다. */
  maxAgeSeconds: number;
}

export const DEFAULT_IMAGE = 'docker.io/onkernel/chromium-headless@sha256:615a5a5db2049b8a754f331a0f132b289c879421113d4c895f8e2819b6c36933';

const IMAGE_PATTERN = /^[a-z0-9][a-z0-9./_-]*(:[\w.-]+)?@sha\x32\x35\x36:[0-9a-f]{64}$/;

export function parseSize(v: string): number {
  const m = /^(\d+)([kmg]?)$/i.exec(v.trim());
  if (!m) throw new Error(`크기를 읽을 수 없다: ${v} (예: 1536m)`);
  const mult = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[m[2]!.toLowerCase() as '' | 'k' | 'm' | 'g'];
  return Number(m[1]) * mult;
}

function positiveInt(env: NodeJS.ProcessEnv, key: string, dflt: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return dflt;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${key} 는 양의 정수여야 한다: ${raw}`);
  return n;
}

function positiveNumber(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${key} 는 0 보다 큰 수여야 한다: ${raw}`);
  return n;
}

/** 환경 변수에서 읽는다. 이미지가 다이제스트로 고정돼 있지 않으면 시작하지 않는다. */
export function loadLauncherConfig(env: NodeJS.ProcessEnv = process.env): LauncherConfig {
  const image = env.COMPUTER_IMAGE || DEFAULT_IMAGE;
  if (!IMAGE_PATTERN.test(image)) throw new Error(`COMPUTER_IMAGE 는 이름 뒤에 sha256 다이제스트(64자)가 붙은 꼴로 다이제스트가 고정돼야 한다: ${image}`);
  return {
    image,
    memLimitBytes: parseSize(env.COMPUTER_MEM_LIMIT || '1536m'),
    cpus: positiveNumber(env, 'COMPUTER_CPUS', 1),
    maxConcurrent: positiveInt(env, 'COMPUTER_MAX_CONCURRENT', 2),
    subnetPool: env.COMPUTER_NETWORK_SUBNET_POOL || '10.240.0.0/16',
    host: env.LAUNCHER_HOST || '0.0.0.0',
    port: positiveInt(env, 'LAUNCHER_PORT', 8090),
    dockerSocket: env.DOCKER_SOCKET || '/var/run/docker.sock',
    ...(env.LAUNCHER_WORKER_CONTAINER ? { workerContainer: env.LAUNCHER_WORKER_CONTAINER } : {}),
    maxAgeSeconds: positiveInt(env, 'COMPUTER_MAX_AGE_SECONDS', 3600),
  };
}
