import type { NekoCredentials } from '@pickle/computer';

/** 컴퓨터 컨테이너 안에서 브라우저 CDP 와 `/fs`·`/process` API 가 듣는 포트(kernel-images 가 정한 값). */
export const CDP_PORT = 9222;
export const API_PORT = 10001;
/** 공유 메모리(`/dev/shm`) 크기. 브라우저가 쓴다. 메모리 한도(`mem_limit`)에 포함된다. */
export const SHM_BYTES = 512 * 1024 * 1024;
export const PIDS_LIMIT = 1024;
/** 브라우저에 필요 없는 권한을 뗀다(특권 없음·`no-new-privileges` 와 함께). */
export const DROP_CAPS = ['NET_RAW', 'MKNOD', 'AUDIT_WRITE', 'SETFCAP'];

/** 원격 화면 크기(가로, 명세 04 §4). neko 의 화면과 X 화면을 같게 둔다. */
export const SCREEN_WIDTH = 1280;
export const SCREEN_HEIGHT = 720;
/** neko 영상이 쓰는 UDP 포트 하나. 호스트에는 열지 않는다. */
export const NEKO_UDP_PORT = 8081;

/**
 * Chromium 플래그. `CHROMIUM_FLAGS` 를 주면 headless 이미지의 기본 목록이 통째로 바뀌고 headful 이미지는 기본 목록이 없어서,
 * 지금까지 headless 가 쓰던 목록(화면 없음·GPU 흉내 플래그는 뺌)을 그대로 적고 `--no-sandbox`·`--kiosk` 를 더한다.
 * `--no-sandbox` 가 없으면 launcher 의 제한에서 Chromium 이 뜨지 않는다(명세 04 §3).
 */
export const CHROMIUM_FLAGS = [
  '--accept-lang=en-US,en',
  '--allow-pre-commit-input',
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4',
  '--crash-dumps-dir=/tmp/chromium-dumps',
  '--disable-back-forward-cache',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-blink-features=AutomationControlled',
  '--disable-breakpad',
  '--disable-client-side-phishing-detection',
  '--disable-component-extensions-with-background-pages',
  '--disable-crash-reporter',
  '--disable-crashpad',
  '--disable-dev-shm-usage',
  '--disable-features=AcceptCHFrame,AutoExpandDetailsElement,AvoidUnnecessaryBeforeUnloadCheckSync,CertificateTransparencyComponentUpdater,DeferRendererTasksAfterInput,DestroyProfileOnBrowserClose,DialMediaRouteProvider,ExtensionManifestV2Disabled,GlobalMediaControls,HttpsUpgrades,ImprovedCookieControls,LazyFrameLoading,LensOverlay,MediaRouter,PaintHolding,ThirdPartyStoragePartitioning,Translate',
  '--disable-field-trial-config',
  '--disable-gcm-registration',
  '--disable-hang-monitor',
  '--disable-ipc-flooding-protection',
  '--disable-notifications',
  '--disable-popup-blocking',
  '--disable-prompt-on-repost',
  '--disable-renderer-backgrounding',
  '--disable-search-engine-choice-screen',
  '--enable-features=WebMCP,WebMCPTesting,DevToolsWebMCPSupport',
  '--enable-use-zoom-for-dsf=false',
  '--export-tagged-pdf',
  '--force-color-profile=srgb',
  '--hide-crash-restore-bubble',
  '--hide-scrollbars',
  '--metrics-recording-only',
  '--no-default-browser-check',
  '--no-first-run',
  '--no-service-autorun',
  '--password-store=basic',
  '--silent-debugger-extension-api',
  '--unsafely-disable-devtools-self-xss-warnings',
  '--use-mock-keychain',
  '--no-sandbox',
  '--kiosk',
].join(' ');

/**
 * 컴퓨터 컨테이너에 넘기는 env 는 이것이 전부다(launcher 프로세스의 값은 넘기지 않는다).
 * `ENABLE_WEBRTC` 를 주지 않아 영상(neko)은 꺼진 채 뜬다. neko 비밀번호는 컨테이너마다 새로 만든 값이고,
 * `NEKO_ADMIN_PASSWORD` 는 컨테이너의 API 가 neko 를 부를 때 쓰므로 admin 것과 같다.
 */
export function computerEnv(neko: NekoCredentials): string[] {
  return Object.entries({
    CHROMIUM_FLAGS,
    WIDTH: String(SCREEN_WIDTH),
    HEIGHT: String(SCREEN_HEIGHT),
    NEKO_DESKTOP_SCREEN: `${SCREEN_WIDTH}x${SCREEN_HEIGHT}@25`,
    NEKO_DESKTOP_INPUT_ENABLED: 'false', // XTest 로 넣어야 스크롤이 휠 한 칸씩 된다
    NEKO_WEBRTC_UDPMUX: String(NEKO_UDP_PORT),
    NEKO_WEBRTC_IP_RETRIEVAL_URL: 'http://127.0.0.1:9/', // 닿지 않는 주소: 공인 주소를 밖에 묻지 않는다
    NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD: neko.adminPassword,
    NEKO_MEMBER_MULTIUSER_USER_PASSWORD: neko.userPassword,
    NEKO_ADMIN_PASSWORD: neko.adminPassword,
  }).map(([k, v]) => `${k}=${v}`);
}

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
  /** 직접 조작 때 작업 네트워크에 붙이는 live 컨테이너(이름·id). 비면 붙이기를 거절한다. */
  liveContainer?: string;
  /** 직접 조작 동안 컴퓨터 컨테이너의 CPU 코어 수. */
  takeoverCpus: number;
  /** 개발·스테이징의 가짜 https 서버. 작업 망마다 그 compose 서비스를 [hosts] 이름으로 붙이고 컴퓨터가 시험 CA 를 믿는다. 운영에는 없다. */
  devTls?: { caFile: string; service: string; hosts: string[] };
}

export const DEFAULT_IMAGE = 'ghcr.io/farrar142/pickle-clone@sha256:10e86f7bf2dae0334b93545d3fd8c958c0b9c2d00d92a2959b8994558058d036';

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

function devTls(env: NodeJS.ProcessEnv): LauncherConfig['devTls'] {
  const caFile = env.DEV_COMPUTER_CA_FILE;
  const service = env.DEV_COMPUTER_PEER_SERVICE;
  const hosts = (env.DEV_COMPUTER_PEER_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  if (!caFile && !service && !hosts.length) return undefined;
  if (!caFile || !service || !hosts.length) throw new Error('DEV_COMPUTER_CA_FILE·DEV_COMPUTER_PEER_SERVICE·DEV_COMPUTER_PEER_HOSTS 는 함께 준다');
  return { caFile, service, hosts };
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
    ...(env.LAUNCHER_LIVE_CONTAINER ? { liveContainer: env.LAUNCHER_LIVE_CONTAINER } : {}),
    takeoverCpus: positiveNumber(env, 'TAKEOVER_CPUS', 2),
    ...(devTls(env) ? { devTls: devTls(env)! } : {}),
  };
}
