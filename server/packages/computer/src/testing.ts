// 가짜 `VaultComputer`: 브라우저 없이 지금 화면을 `page` 로 정한다. 값은 시험용 가짜 문자열만 넣는다.
import type { LoginState } from '@pickle/vault';
import { BrowserToolError } from './errors.js';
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
