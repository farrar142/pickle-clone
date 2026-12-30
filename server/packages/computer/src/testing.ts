// 가짜 `VaultComputer`: 브라우저 없이 지금 화면을 `page` 로 정한다. 값은 시험용 가짜 문자열만 넣는다.
import type { LoginState } from '@pickle/vault';
import type { LiveConnection } from '@pickle/protocol';
import { BrowserToolError } from './errors.js';
import type { ComputerEndpoint, ComputerHost } from './launcher.js';
import type { LiveStream } from './liveStream.js';
import type { TakeoverRun, TakeoverScreen } from './takeover.js';
import type { FillTarget, FrameSite, HeldFields, VaultComputer, VaultMark } from './vault.js';

export class FakeVaultComputer implements VaultComputer {
  page: FrameSite & { chain: string[] } = { origin: 'https://shop.example', host: 'shop.example', topHost: 'shop.example', chain: ['shop.example'] };
  /** 다음 `hold` 를 이 글로 거절한다. */
  refuse: string | null = null;
  readonly filled: Array<{ target: FillTarget; value: string }> = [];
  readonly imported: LoginState[] = [];
  readonly states = new Map<string, LoginState>();
  private hook: ((url: string) => Promise<void>) | null = null;
  private current: VaultMark = { screenshotBlocked: false, filledHosts: [] };

  async currentSite(): Promise<FrameSite> {
    return { origin: this.page.origin, host: this.page.host, topHost: this.page.topHost };
  }

  /** 캐시에 있는 파비콘. */
  icon: string | null = null;

  async favicon(host: string): Promise<string | null> {
    return host === this.page.topHost ? this.icon : null;
  }

  async hold(target: FillTarget): Promise<HeldFields> {
    const refusal = this.refuse;
    this.refuse = null;
    if (refusal) throw new BrowserToolError(refusal);
    const { host } = this.page;
    if (target.sites && !target.sites.some((s) => host === s || host.endsWith(`.${s}`))) throw new BrowserToolError('저장한 사이트의 화면이 아니다');
    const card = target.field === 'card_number' || target.field === 'card_cvc';
    const site = await this.currentSite();
    return {
      site,
      cardChain: card ? [...this.page.chain] : null,
      fill: async (value) => {
        if (this.page.origin !== site.origin) throw new BrowserToolError('채우지 못했다');
        this.filled.push({ target, value });
        this.current = { screenshotBlocked: true, filledHosts: [...new Set([...this.current.filledHosts, site.host])] };
      },
      dispose: async () => {},
    };
  }

  async exportLoginState(domains: string[]) {
    return domains.flatMap((domain) => {
      const state = this.states.get(domain);
      return state ? [{ domain, state }] : [];
    });
  }

  async importLoginState(state: LoginState): Promise<void> {
    this.imported.push(state);
  }

  onBeforeNavigate(hook: (url: string) => Promise<void>): void {
    this.hook = hook;
  }

  /** 시험이 탐색을 흉내 낸다. */
  async navigate(url: string): Promise<void> {
    await this.hook?.(url);
  }

  async redact(text: string): Promise<string> {
    return this.filled.reduce((out, f) => (f.value ? out.replaceAll(f.value, '••••') : out), text);
  }

  redactRemembered(text: string): string {
    return this.filled.reduce((out, f) => (f.value ? out.replaceAll(f.value, '••••') : out), text);
  }

  blockScreenshot(): void {
    this.current = { ...this.current, screenshotBlocked: true };
  }

  mark(): VaultMark {
    return structuredClone(this.current);
  }

  restoreMark(mark: VaultMark): void {
    this.current = structuredClone(mark);
  }
}

export class FakeComputerHost implements ComputerHost {
  /** live 가 붙어 있는 작업. */
  readonly attached = new Set<string>();

  async attachLive(taskId: string): Promise<void> {
    this.attached.add(taskId);
  }

  async detachLive(taskId: string): Promise<void> {
    this.attached.delete(taskId);
  }
}

export class FakeLiveStream implements LiveStream {
  running = false;
  /** 켜기·끄기를 이 글로 실패시킨다. */
  startError: string | null = null;
  stopError: string | null = null;

  async start(ep: ComputerEndpoint): Promise<LiveConnection> {
    if (this.startError) throw new Error(this.startError);
    this.running = true;
    return { host: ep.host, port: 8080, credentials: { admin: ep.neko?.adminPassword ?? 'fake-admin', user: ep.neko?.userPassword ?? 'fake-user' } };
  }

  async stop(): Promise<void> {
    if (this.stopError) throw new Error(this.stopError);
    this.running = false;
  }
}

export class FakeTakeoverScreen implements TakeoverScreen {
  host = 'shop.example';
  /** 넘기기·끝맺기를 이 글로 실패시킨다. */
  startError: string | null = null;
  finishError: string | null = null;
  started = 0;
  finished = 0;
  private onHost: ((host: string) => void) | null = null;

  frontHost(): string {
    return this.host;
  }

  async start(o: { onHost(host: string): void }): Promise<TakeoverRun> {
    if (this.startError) throw new Error(this.startError);
    this.started++;
    this.onHost = o.onHost;
    return {
      finish: async () => {
        this.finished++;
        this.onHost = null;
        if (this.finishError) throw new Error(this.finishError);
      },
    };
  }

  /** 시험이 조작 중의 화면 이동을 흉내 낸다. */
  navigate(host: string): void {
    this.host = host;
    this.onHost?.(host);
  }
}
