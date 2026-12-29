/**
 * 비밀 보관 e2e 의 무대(셋째 조각 명세 §15): 빌드된 api·worker 를 진짜 프로세스로 띄우고, 진짜 vault-node 앞에 vault-gate 를 세우고,
 * 모델·launcher·기기만 시험용으로 갈음한다. `VAULT_NODE_URL` 이 있을 때만 쓴다(deploy/vault-node/test.sh).
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { pickles, sessions, users } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { Redis } from 'ioredis';
import { startDevShop } from '../../api/src/dev/devShop.js';
import { signAccessToken } from '../../api/src/session.js';
import type { Config } from '../../api/src/config.js';
import { createCallerServer } from '../../vault-gate/src/gate.js';
import type { GateConfig } from '../../vault-gate/src/config.js';
import { findChromium, launchChromium, type RunningChromium } from '../../../packages/computer/tests/chromium.js';

const env = process.env;

/** 저장하는 사이트, 그 이름을 닮은 사이트, `http` 허용 목록에 없는 하위 이름. 셋 다 같은 가짜 가게로 간다. */
export const SHOP_HOST = 'shop.pickle.test';
export const LOOKALIKE_HOST = 'shop-pickle.test';
export const PLAIN_HTTP_HOST = 'www.shop.pickle.test';
/** 결제: 가게·결제 대행·다른 가게. 등록 도메인이 서로 다르다. */
export const SITE_HOST = 'cookie-store.test';
export const PAY_HOST = 'pay-agency.test';
export const OTHER_HOST = 'other-store.test';
/** 누가 봐도 가짜인 CVC. 가짜 가게의 기본값(`000`)은 뒤질 수 없게 흔하다. */
export const CARD_CVC = '739';
const HOSTS = [SHOP_HOST, LOOKALIKE_HOST, PLAIN_HTTP_HOST, SITE_HOST, PAY_HOST, OTHER_HOST];

const SESSION_SECRET = 'fake-session-secret-for-tests-only';
const TOKENS = { api: 'fake-api-token', worker: 'fake-worker-token' };

const listen = (server: Server, host = '127.0.0.1') => new Promise<number>((resolve) => server.listen(0, host, () => resolve((server.address() as AddressInfo).port)));
const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
const body = async (req: AsyncIterable<unknown>) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
};

// ── 모델 ──

export type Reply = { text: string } | { tool: string; input: object };
/** 주 모델의 차례 하나. 받은 요청 본문을 보고 답한다. */
export type Step = (request: string) => Reply;

/** Anthropic Messages API 의 스트림만 흉내 낸다. 주 모델은 대본대로, 가벼운 모델은 늘 작업 제목을 답한다. */
export class FakeLlm {
  readonly requests: string[] = [];
  readonly unexpected: string[] = [];
  private steps: Step[] = [];
  private readonly server = createServer((req, res) => {
    void body(req).then((raw) => {
      this.requests.push(raw);
      const model = (JSON.parse(raw) as { model: string }).model;
      let reply: Reply = { text: '가게 로그인' };
      if (model === 'fake-main') {
        const step = this.steps.shift();
        try {
          reply = step ? step(raw) : { text: '대본에 없는 차례' };
          if (!step) this.unexpected.push('대본이 끝난 뒤의 호출');
        } catch (e) {
          this.unexpected.push((e as Error).message);
          reply = { text: '대본 실패' };
        }
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(sse(model, reply));
    });
  });

  async start(): Promise<string> {
    return `http://127.0.0.1:${await listen(this.server)}`;
  }

  script(steps: Step[]): void {
    this.steps = [...steps];
  }

  get left(): number {
    return this.steps.length;
  }

  stop(): Promise<void> {
    return close(this.server);
  }
}

function sse(model: string, reply: Reply): string {
  const id = randomBytes(8).toString('hex');
  const usage = { input_tokens: 1, output_tokens: 1 };
  const tool = 'tool' in reply;
  const events: Array<[string, object]> = [
    ['message_start', { message: { id: `msg_${id}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } }],
    ['content_block_start', { index: 0, content_block: tool ? { type: 'tool_use', id: `toolu_${id}`, name: reply.tool, input: {} } : { type: 'text', text: '' } }],
    ['content_block_delta', { index: 0, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(reply.input) } : { type: 'text_delta', text: reply.text } }],
    ['content_block_stop', { index: 0 }],
    ['message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage }],
    ['message_stop', {}],
  ];
  return events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join('');
}

// ── 컴퓨터 ──

interface Computer {
  cdpPort: number;
  host: string;
  apiPort: number;
  stop(): Promise<void>;
}

/** 로컬 Chromium. 시험 이름들을 이 기계의 가짜 가게로 푼다. `/fs` 는 준비 확인에만 답한다. */
async function localComputer(exe: string): Promise<Computer> {
  const fs = createServer((_, res) => res.end('[]'));
  const apiPort = await listen(fs);
  const chrome: RunningChromium = await launchChromium(exe, ['--host-resolver-rules=MAP *.test 127.0.0.1']);
  const cdp = new URL(chrome.cdpUrl);
  return {
    host: cdp.hostname,
    cdpPort: Number(cdp.port),
    apiPort,
    stop: async () => {
      await chrome.stop();
      await close(fs);
    },
  };
}

/** 실제 작업이 쓰는 이미지(`E2E_COMPUTER_IMAGE`). 이 기계의 가짜 가게에는 컨테이너의 host-gateway 로 닿는다. */
function containerComputer(image: string, name: string, logs: string[]): Computer {
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  docker('run', '-d', '--name', name, '--shm-size', '512m', ...HOSTS.flatMap((h) => ['--add-host', `${h}:host-gateway`]), image);
  const host = docker('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', name).trim();
  return {
    host,
    cdpPort: 9222,
    apiPort: 10001,
    stop: async () => {
      logs.push(execFileSync('sh', ['-c', `docker logs ${name} 2>&1`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
      docker('rm', '-f', '-v', name);
    },
  };
}

/** worker 가 부르는 launcher 의 네 호출. 작업마다 새 컴퓨터를 띄운다. */
class FakeLauncher {
  readonly logs: string[] = [];
  private readonly running = new Map<string, Computer>();
  private count = 0;
  private idle: Array<() => void> = [];
  private readonly server = createServer((req, res) => {
    void body(req)
      .then(async (raw) => {
        const { taskId } = raw ? (JSON.parse(raw) as { taskId: string }) : { taskId: '' };
        let answer: object = {};
        if (req.url === '/v1/create') {
          const c = this.running.get(taskId) ?? (await this.boot());
          this.running.set(taskId, c);
          answer = { host: c.host, cdpPort: c.cdpPort, apiPort: c.apiPort };
        } else if (req.url === '/v1/delete') {
          await this.running.get(taskId)?.stop();
          this.running.delete(taskId);
          if (this.running.size === 0) this.idle.splice(0).forEach((wake) => wake());
        } else if (req.url === '/v1/list') {
          answer = { containers: [...this.running.keys()].map((id) => ({ taskId: id, id, state: 'running', createdAt: new Date().toISOString() })), networks: [] };
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
      })
      .catch((e: unknown) => res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 'docker', message: (e as Error).message })));
  });

  private async boot(): Promise<Computer> {
    if (env.E2E_COMPUTER_IMAGE) return containerComputer(env.E2E_COMPUTER_IMAGE, `${env.COMPOSE_PROJECT_NAME ?? 'pickle-vault'}-computer-${++this.count}`, this.logs);
    const exe = findChromium();
    if (!exe) throw new Error('Chromium 이 없다(CHROMIUM_PATH)');
    return localComputer(exe);
  }

  /** 띄운 컴퓨터가 모두 내려갈 때 끝난다. */
  gone(): Promise<void> {
    return this.running.size === 0 ? Promise.resolve() : new Promise((resolve) => this.idle.push(resolve));
  }

  async start(): Promise<string> {
    return `http://127.0.0.1:${await listen(this.server)}`;
  }

  async stop(): Promise<void> {
    await Promise.all([...this.running.values()].map((c) => c.stop()));
    await close(this.server);
  }
}

// ── 프로세스 ──

interface Service {
  child: ChildProcess;
  out: () => string;
}

/** 빌드된 `dist/main.js` 를 띄우고, `ready` 가 로그에 나올 때까지 사건으로 기다린다. */
async function service(app: 'api' | 'worker', vars: NodeJS.ProcessEnv, ready: (log: string) => Promise<boolean> | boolean): Promise<Service> {
  const main = fileURLToPath(new URL(`../../${app}/dist/main.js`, import.meta.url));
  const child = spawn(process.execPath, [main], { env: { PATH: env.PATH, HOME: env.HOME, ...vars }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  let wake = () => {};
  const collect = (d: Buffer) => {
    log += d.toString();
    wake();
  };
  child.stdout!.on('data', collect);
  child.stderr!.on('data', collect);
  child.once('exit', () => wake());
  while (!(await ready(log))) {
    if (child.exitCode !== null) throw new Error(`${app} 가 바로 끝났다:\n${log}`);
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  }
  return { child, out: () => log };
}

const stopService = async (s: Service | undefined) => {
  if (!s || s.child.exitCode !== null) return;
  const done = new Promise<void>((resolve) => s.child.once('exit', () => resolve()));
  s.child.kill('SIGTERM');
  const force = setTimeout(() => s.child.kill('SIGKILL'), 5_000);
  await done;
  clearTimeout(force);
};

async function freePort(): Promise<number> {
  const s = createServer();
  const port = await listen(s);
  await close(s);
  return port;
}

export const compose = (...args: string[]) => {
  const [command, ...base] = env.VAULT_COMPOSE!.split(' ');
  return execFileSync(command!, [...base, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
};

/** 호스트 포트를 정해 두지 않아, 앞선 시험이 노드를 다시 시작했으면 env 의 주소는 옛것이다. */
export const nodeUrl = () => new URL(env.VAULT_COMPOSE ? `http://${compose('port', 'vault-node', '8080')}` : env.VAULT_NODE_URL!);

export interface StackOptions {
  /** 결제 프레임의 답을 늦춘다. */
  payDelayMs?: number;
  /** 대본 모델 대신 쓸 모델 서버. 가게의 포트를 받아 띄운다. */
  llm?: (shopPort: string) => Promise<{ url: string; apiKey: string }>;
}

export async function createStack(o: StackOptions = {}) {
  const db: TestDb = await createTestDb();
  const redisUrl = new URL(env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');
  // 다른 시험의 큐와 섞이지 않게 따로 쓴다.
  redisUrl.pathname = '/7';
  const redis = new Redis(redisUrl.toString());
  await redis.flushdb();

  const shop = await startDevShop({ port: 0, host: env.E2E_COMPUTER_IMAGE ? '0.0.0.0' : '127.0.0.1', payHost: PAY_HOST, cardCvc: CARD_CVC, payDelayMs: o.payDelayMs });
  const shopPort = new URL(shop.url).port;

  // 노드를 다시 시작하면 주소가 바뀌어 `nodeUrl` 을 갈아 끼운다.
  const gateConfig: GateConfig = { apiToken: TOKENS.api, workerToken: TOKENS.worker, nodeUrl: nodeUrl(), logStoreUrl: new URL(env.VAULT_MINIO_URL!), port: 0, logPort: 0 };
  const gate = createCallerServer(gateConfig);
  const gateUrl = `http://127.0.0.1:${await listen(gate)}`;

  const llm = new FakeLlm();
  const launcher = new FakeLauncher();
  const [scripted, launcherUrl] = await Promise.all([llm.start(), launcher.start()]);
  const model = o.llm ? await o.llm(shopPort) : { url: scripted, apiKey: 'fake-llm-key' };

  const common: NodeJS.ProcessEnv = {
    DATABASE_URL: db.url,
    REDIS_URL: redisUrl.toString(),
    MINIO_ENDPOINT: env.VAULT_MINIO_URL!,
    MINIO_ROOT_USER: env.VAULT_ROOT_USER!,
    MINIO_ROOT_PASSWORD: env.VAULT_ROOT_PASSWORD!,
    VAULT_GATE_URL: gateUrl,
    VAULT_ALLOW_HTTP_HOSTS: [SHOP_HOST, LOOKALIKE_HOST, SITE_HOST, PAY_HOST, OTHER_HOST].join(),
    ANTHROPIC_API_KEY: model.apiKey,
    ANTHROPIC_BASE_URL: model.url,
    MODEL_MAIN: 'fake-main',
    MODEL_LIGHT: 'fake-light',
  };
  const apiPort = await freePort();
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const api = await service(
    'api',
    {
      ...common,
      API_PORT: String(apiPort),
      PUBLIC_BASE_URL: 'https://pickle.test',
      OIDC_PROVIDERS: 'main',
      OIDC_MAIN_ISSUER: 'https://auth.test',
      OIDC_MAIN_CLIENT_ID: 'fake-client',
      OIDC_MAIN_CLIENT_SECRET: 'fake-client-secret',
      OIDC_MAIN_REDIRECT_URI: 'https://pickle.test/auth/callback',
      ANDROID_PACKAGE: 'app.pickleclone.test',
      SESSION_JWT_SECRET: SESSION_SECRET,
      VAULT_GATE_API_TOKEN: TOKENS.api,
      VAULT_LOG_NAME: env.VAULT_LOG_NAME!,
      VAULT_LOG_READ_ACCESS_KEY: env.VAULT_READER_USER!,
      VAULT_LOG_READ_SECRET_KEY: env.VAULT_READER_PASSWORD!,
    },
    // 듣기 시작했다는 줄이 없어 첫 로그 뒤에 healthz 가 답할 때까지 두드린다.
    async (log) => {
      if (!log.includes('llm_config')) return false;
      for (;;) {
        if (await fetch(`${apiUrl}/healthz`).then((r) => r.ok, () => false)) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
    },
  );
  const worker = await service('worker', { ...common, LAUNCHER_URL: launcherUrl, VAULT_GATE_WORKER_TOKEN: TOKENS.worker }, (log) => log.includes('[worker] 시작'));

  /** 온보딩을 마친 사용자와 그 기기의 액세스 토큰. */
  async function newUser(): Promise<{ userId: string; token: string }> {
    const [u] = await db.db.insert(users).values({ name: '지은', onboardingStep: 'done' }).returning({ id: users.id });
    await db.db.insert(pickles).values({ userId: u!.id, name: '피클이' });
    const sessionId = randomUUID();
    await db.db.insert(sessions).values({ id: sessionId, userId: u!.id, refreshHash: randomBytes(16).toString('hex'), expiresAt: new Date(Date.now() + 3_600_000) });
    const config = { sessionJwtSecret: SESSION_SECRET, accessTokenTtlSeconds: 3600 } as Config;
    return { userId: u!.id, token: await signAccessToken(config, u!.id, sessionId, Date.now()) };
  }

  return {
    db,
    redis,
    llm,
    launcher,
    apiUrl,
    gateUrl,
    gateTokens: TOKENS,
    gateConfig,
    shopPort,
    shopSessions: shop.sessions,
    hits: async () => (await (await fetch(`${shop.url}/__hits`)).json()) as Record<string, number>,
    logs: () => ({ api: api.out(), worker: worker.out() }),
    newUser,
    async close() {
      await Promise.all([stopService(api), stopService(worker)]);
      await launcher.stop();
      await llm.stop();
      await close(gate);
      await shop.close();
      redis.disconnect();
      await db.drop();
    },
  };
}

export type Stack = Awaited<ReturnType<typeof createStack>>;
