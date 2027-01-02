import { LauncherError, TIMED_OUT, within, BrowserSession, ComputerTools, KernelFs, waitForComputer, stillThere, whileMine, type ComputerEndpoint, type Launcher, type OutputStore, type GuardOptions, type NaverSetup, type NaverSetupUrls, type PageProbe, type TakeoverScreen, type ToolOutcome, type VaultComputer, type UploadFile } from '@pickle/computer';
import type { PressGate } from '@pickle/computer';
import { VAULT_ENV } from '@pickle/vault';
import { ComputerStuckError, type ComputerProvider, type ComputerSession, type LoginScreen } from './computer.js';
import type { WorkspaceProvisioner } from './workspace.js';

/** launcher 가 띄운 컴퓨터에 붙어 도구를 실행하는 쪽. 시험에서 가짜를 끼운다. */
export interface ComputerBackend {
  /** `mine` 이 거짓이면 그 주소의 컴퓨터는 이 작업의 것이 아니다: 붙지도 보내지도 않는다. */
  connect(ep: ComputerEndpoint, taskId: string, outputs: OutputStore, onWait?: (at: string) => void, mine?: () => Promise<boolean>, login?: LoginScreen): Promise<Connection>;
}

export interface Connection {
  execute(tool: string, input: unknown, ctx: { seq: number; gate?: PressGate; file?: UploadFile }): Promise<ToolOutcome>;
  uploadTarget?(ref: unknown): Promise<{ host: string; to: string | null }>;
  close(): Promise<void>;
  waitingAt?(): string;
  vault?: VaultComputer;
  probe?: PageProbe;
  setup?(urls: NaverSetupUrls): NaverSetup;
  takeover?: TakeoverScreen;
  navigate?(url: string): Promise<void>;
}

/** 원문 보관소가 없는 배포(MINIO_ENDPOINT 없음): 저장하지 않고 단계 기록에 남을 이름만 만든다. 모델에게는 결과가 그대로 간다. */
export const unstoredOutputs: OutputStore = {
  put: async (o) => `unstored:${o.taskId}/${o.seq}.${o.kind}`,
};

/**
 * 기본 백엔드: CDP 로 브라우저에 붙고 `/fs`·`/process` API 로 파일을 쓴다. 페이지가 컨테이너 자신을 부르는 요청은 막는다.
 * `guard` 는 loopback 의 가짜 사이트를 여는 시험만 준다.
 */
export function cdpBackend(guard: GuardOptions = {}): ComputerBackend {
  return {
    async connect(ep, taskId, outputs, onWait, mine, login) {
      const allowHttpHosts = (process.env[VAULT_ENV.allowHttpHosts] ?? '').split(',').map((h) => h.trim()).filter(Boolean);
      const browser = await BrowserSession.connect(`http://${ep.host}:${ep.cdpPort}`, { guard: { ownHosts: [ep.host], ...guard, ...login }, bareUrls: !!login, allowHttpHosts, onWait, mine, onEmptyFrame: (r) => console.warn('[worker] 빈 프레임', JSON.stringify({ taskId, ...r })) });
      const tools = new ComputerTools({ taskId, browser, fs: new KernelFs({ baseUrl: `http://${ep.host}:${ep.apiPort}`, ...(mine ? { fetch: whileMine(mine) } : {}) }), outputs, guardNaverSecurity: process.env.NAVER_SETUP_ENABLED === '1' });
      return { execute: (tool, input, ctx) => tools.execute(tool, input, ctx), uploadTarget: (ref) => browser.uploadTarget(ref), close: () => browser.close(), navigate: async (url: string) => void (await browser.open(url)), waitingAt: () => browser.waitingAt, vault: browser.vault, probe: browser.probe, setup: (urls) => browser.setup(urls), takeover: browser.takeover };
    },
  };
}

export interface LauncherComputerOptions {
  launcher: Launcher;
  backend?: ComputerBackend;
  /** 컨테이너가 CDP·`/fs` 에 답할 때까지 기다리는 한도(ms). */
  readyTimeoutMs?: number;
  /** 준비된 컨테이너에 붙기(CDP·감시)의 한도(ms, 기본 1분). */
  connectTimeoutMs?: number;
  /** 연결 끊기를 기다리는 한도(ms, 기본 5초). 넘으면 컨테이너부터 지운다. */
  closeTimeoutMs?: number;
  /** 준비 대기(시험에서 끼운다). 기본은 CDP·/fs 에 실제로 두드린다. */
  waitReady?: (ep: ComputerEndpoint) => Promise<void>;
  /** launcher 칸이 다 찼을 때(`busy`) 실패하지 않고 다시 두드리는 간격(ms, 기본 2초). */
  busyRetryMs?: number;
  /** 칸이 날 때까지 기다리는 한도(ms, 기본 2분). 넘으면 `busy` 로 실패한다. */
  busyWaitMs?: number;
  /** 사용자별 단계 원문 보관소. 없으면 저장하지 않는다. */
  outputsFor?: (userId: string) => OutputStore;
}

/**
 * 작업마다 launcher 로 컴퓨터를 만들어 붙인다(명세 §9). 어떤 길로 끝나든(성공·실패·시간 초과·붙기 실패)
 * 컨테이너와 전용 네트워크는 `delete` 로 내린다. 내리기가 실패해도 launcher 의 오래된 것 정리가 안전망이다.
 */
export class LauncherComputer implements ComputerProvider {
  private readonly backend: ComputerBackend;

  constructor(private readonly o: LauncherComputerOptions) {
    this.backend = o.backend ?? cdpBackend();
  }

  /** 컴퓨터를 못 받은 채 끝난 작업의 흔적(만들다 만 컨테이너·네트워크)을 지운다. */
  async cleanup({ taskId }: { taskId: string }): Promise<void> {
    await this.o.launcher.delete(taskId).catch((e) => console.error('[worker] 컴퓨터 지우기 실패', { taskId }, e));
  }

  /** 칸이 다 찼으면(다른 작업의 컴퓨터가 내려가는 중이거나 지우기가 늦은 고아) 바로 실패하지 않고 잠깐 기다린다. */
  private async createWhenFree(taskId: string, userId: string, waitMs = this.o.busyWaitMs ?? 120_000): Promise<ComputerEndpoint> {
    const retryMs = this.o.busyRetryMs ?? 2_000;
    const deadline = Date.now() + waitMs;
    for (;;) {
      try {
        return await this.o.launcher.create(taskId, userId);
      } catch (e) {
        if (!(e instanceof LauncherError && e.code === 'busy') || Date.now() + retryMs > deadline) throw e;
        await new Promise((r) => setTimeout(r, retryMs));
      }
    }
  }

  /** 방금 만든 컨테이너의 id. 옛 launcher 는 endpoint 에 싣지 않아 목록에서 찾는다. */
  private async containerOf(taskId: string, ep: ComputerEndpoint): Promise<string> {
    const id = ep.id ?? (await this.o.launcher.list()).containers.find((c) => c.taskId === taskId && c.state === 'running')?.id;
    if (!id) throw new LauncherError('docker', '만든 컴퓨터가 목록에 없다');
    return id;
  }

  /** 붙기가 돌아오지 않으면 놓아 준다: 다시 잇기를 멈추고, 늦게 붙은 연결은 닫는다. */
  private async connectWithin(ep: ComputerEndpoint, taskId: string, userId: string, login?: LoginScreen): Promise<Connection> {
    const id = await this.containerOf(taskId, ep);
    let at = 'connect';
    let dropped = false;
    const mine = async () => !dropped && (await stillThere(this.o.launcher, id));
    const connecting = this.backend.connect(ep, taskId, this.o.outputsFor?.(userId) ?? unstoredOutputs, (next) => (at = next), mine, login);
    const conn = await within(this.o.connectTimeoutMs ?? 60_000, connecting);
    if (conn !== TIMED_OUT) return conn;
    dropped = true;
    void connecting.then((late) => late.close()).catch(() => {});
    throw new ComputerStuckError(`open:${at}`);
  }

  async open({ taskId, userId, busyWaitMs, login }: Parameters<ComputerProvider['open']>[0]): Promise<ComputerSession> {
    const { launcher } = this.o;
    const teardown = () => launcher.delete(taskId).catch((e) => console.error('[worker] 컴퓨터 지우기 실패', { taskId }, e));
    try {
      const ep = await this.createWhenFree(taskId, userId, busyWaitMs);
      await (this.o.waitReady ?? ((p) => waitForComputer(p, { timeoutMs: this.o.readyTimeoutMs ?? 60_000 })))(ep);
      const conn = await this.connectWithin(ep, taskId, userId, login);
      let closed = false;
      return {
        run: (tool, input, ctx) => conn.execute(tool, input, ctx),
        ...(conn.uploadTarget ? { uploadTarget: (ref: unknown) => conn.uploadTarget!(ref) } : {}),
        ...(conn.vault ? { vault: conn.vault } : {}),
        ...(conn.probe ? { probe: conn.probe } : {}),
        ...(conn.setup ? { setup: (urls: NaverSetupUrls) => conn.setup!(urls) } : {}),
        ...(conn.takeover ? { takeover: { endpoint: ep, screen: conn.takeover } } : {}),
        ...(conn.waitingAt ? { waitingAt: () => conn.waitingAt!() } : {}),
        ...(conn.navigate ? { navigate: (url: string) => conn.navigate!(url) } : {}),
        // launcher 가 안 닿으면 살아 있다고 본다: 정말 죽었으면 다음 도구가 실패로 드러낸다.
        alive: () =>
          launcher.list().then(
            (l) => l.containers.some((c) => c.taskId === taskId && c.state === 'running'),
            () => true,
          ),
        close: async () => {
          if (closed) return;
          closed = true;
          await within(this.o.closeTimeoutMs ?? 5_000, conn.close().catch(() => {}));
          await teardown();
        },
      };
    } catch (e) {
      // 만들다 만 컨테이너·네트워크도 남기지 않는다.
      await teardown();
      throw e;
    }
  }
}

/** 사용자 `/workspace` 볼륨을 launcher 로 만든다(세팅 작업). */
export function launcherWorkspace(launcher: Launcher): WorkspaceProvisioner {
  return { ensure: (userId) => launcher.ensureVolume(userId) };
}
