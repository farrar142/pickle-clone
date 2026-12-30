// `VaultComputer` 의 Playwright 구현(명세 §5·§6·§9).
import type { BrowserContext, ElementHandle, Frame, Locator, Page } from 'playwright-core';
import type { FillField, LoginState } from '@pickle/vault';
import { BrowserToolError, PageStalledError } from './errors.js';
import { cachedFavicon } from './favicon.js';
import { STATE_PAGE_PATH } from './guard.js';
import { Redactor } from './redact.js';
import { registrableDomain, siteOf, squash, underSite } from './site.js';
import { TIMED_OUT, within } from './within.js';
import type { FillTarget, FrameSite, HeldFields, VaultComputer, VaultMark } from './vault.js';

export interface BrowserVaultOptions {
  context: BrowserContext;
  /** 지금 다루는 탭 */
  page: () => Page;
  /** 사용자가 연 내 탭인가. */
  mine?: (page: Page) => boolean;
  /** 스테이징 가짜 사이트만(`VAULT_ALLOW_HTTP_HOSTS`). */
  allowHttpHosts: string[];
  /** 컨테이너 자신을 막는 감시가 켜져 있다. 꺼져 있으면 로그인 상태를 넣지 않는다. */
  guarded: boolean;
  /** 값을 가리려고 페이지에 묻는 호출 하나의 한도(ms). */
  askTimeoutMs: number;
  /** 보이는 안쪽 프레임이 문서를 받기를 한도 안에서 기다린다. */
  awaitFrames: () => Promise<unknown>;
  /** 우리가 여는 탭은 「새 탭 따라가기」와 탐색 전 훅에서 뺀다. */
  internally: <T>(fn: () => Promise<T>) => Promise<T>;
}

/** 탭이 거쳐 온 최상위 문서. */
interface TabTrail {
  host: string | null;
  /** 지금 등록 도메인에 들어오기 직전의 최상위 호스트 */
  previous: string | null;
  /** 팝업이면 연 탭의 체인 */
  opener: string[];
}

const FIELD_SELECTOR = 'input[type=password], input[autocomplete~="one-time-code"], input[autocomplete~="cc-number"], input[autocomplete~="cc-csc"]';
const GUARDED_AUTOCOMPLETE = ['cc-number', 'cc-csc', 'one-time-code'];
const TEXT_TYPES = ['text', 'password', 'tel', 'number', 'email', 'url'];
const FILL_FAILED = '칸에 넣지 못했다 — 화면이 바뀌었을 수 있으니 browser_read 로 다시 읽는다';
/** 읽은 칸의 값을 계속 기억할 최소 길이. 「비밀번호 보기」로 칸 종류가 바뀌어도 가린다. */
const REMEMBER = 4;

interface FieldInfo {
  tag: string;
  type: string;
  autocomplete: string[];
  masked: boolean;
}

/** `fill` 이 실제로 적는 요소(라벨이면 그 칸)의 모양. */
const describeField = (el: ElementHandle): Promise<FieldInfo> =>
  el.evaluate((node) => {
    let e = node as HTMLElement;
    if (!/^(INPUT|TEXTAREA|SELECT)$/.test(e.nodeName) && !e.isContentEditable) e = (e.closest('label') as HTMLLabelElement | null)?.control ?? e;
    const input = e as HTMLInputElement;
    return {
      tag: e.nodeName.toLowerCase(),
      type: e.nodeName === 'INPUT' ? input.type : '',
      autocomplete: (e.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/),
      masked: getComputedStyle(e).getPropertyValue('-webkit-text-security') !== 'none' && getComputedStyle(e).getPropertyValue('-webkit-text-security') !== '',
    };
  });

function fits(f: FieldInfo, field: FillField, allowPlain: boolean): boolean {
  if (f.tag !== 'input' || !TEXT_TYPES.includes(f.type)) return false;
  if (field === 'password') return f.type === 'password';
  if (field === 'value') return allowPlain || f.type === 'password' || f.masked;
  return true;
}

export class BrowserVault implements VaultComputer {
  private readonly redactor = new Redactor();
  private readonly seen = new Set<string>();
  private filled: ElementHandle[] = [];
  /** 카드 번호·CVC 를 넣은 칸. 화면을 넘기기 전에 비운다. */
  private cardFields: ElementHandle[] = [];
  private screenshotBlocked = false;
  private readonly filledHosts = new Set<string>();
  private hook: ((url: string) => Promise<void>) | null = null;
  private readonly trails = new WeakMap<Page, TabTrail>();
  /** 코드가 잡은 칸(`PageProbe`). 모델의 ref(`e12`)와 겹치지 않게 `p` 로 시작한다. */
  private readonly probed = new Map<string, ElementHandle>();

  register(handle: ElementHandle): string {
    const ref = `p${this.probed.size + 1}`;
    this.probed.set(ref, handle);
    return ref;
  }

  probedRef(ref: string): ElementHandle | undefined {
    return this.probed.get(ref);
  }

  constructor(private readonly o: BrowserVaultOptions) {}

  // ── 탭의 지난 길 ──

  track(page: Page, opener?: Page | null): void {
    if (this.trails.has(page)) return;
    const from = opener ? this.trails.get(opener) : undefined;
    const trail: TabTrail = { host: null, previous: null, opener: from ? squash([...from.opener, ...tabChain(from)]) : [] };
    this.trails.set(page, trail);
    const visit = (url: string): void => {
      if (!/^https?:/.test(url)) return;
      const host = new URL(url).hostname;
      if (trail.host && registrableDomain(trail.host) !== registrableDomain(host)) trail.previous = trail.host;
      trail.host = host;
    };
    visit(page.url());
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) visit(f.url());
    });
  }

  beforeNavigate(url: string): Promise<void> {
    return this.hook?.(url) ?? Promise.resolve();
  }

  onBeforeNavigate(hook: (url: string) => Promise<void>): void {
    this.hook = hook;
  }

  // ── 사이트 판정 ──

  async currentSite(): Promise<FrameSite> {
    // 안쪽 프레임은 맨 위 문서보다 늦게 뜬다. 뜨는 중에 판정하면 칸이 없어 보여 맨 위 사이트가 된다.
    await this.o.awaitFrames();
    const page = this.o.page();
    let target = page.mainFrame();
    for (const frame of page.frames().filter(hasDocument)) {
      const visible = await frame
        .locator(FIELD_SELECTOR)
        .filter({ visible: true })
        .count()
        .catch(() => 0);
      if (visible > 0) {
        target = frame;
        break;
      }
    }
    return this.judge(target);
  }

  async favicon(host: string): Promise<string | null> {
    // 아이콘은 없어도 되는 것이라 늦거나 실패하면 글자 원으로 둔다.
    const got = await within(this.o.askTimeoutMs, cachedFavicon(this.o.page(), host).catch(() => null));
    return got === TIMED_OUT ? null : got;
  }

  /**
   * 값을 넣어도 되는 프레임의 주소. `about:`·`data:`·`blob:`·sandbox·`https` 아님은 거절한다.
   * 카드는 `about:blank`·`srcdoc` 이 부모의 출처를 잇고, sandbox 는 체인에서 본다(명세 §5 「거절하는 화면」).
   */
  private async judge(frame: Frame, card = false): Promise<FrameSite> {
    let source = frame;
    if (card) {
      while (source.parentFrame() && (source.url() === '' || source.url().startsWith('about:'))) source = source.parentFrame()!;
    } else {
      for (let f: Frame | null = frame; f?.parentFrame(); f = f.parentFrame()) {
        if ((await sandboxOf(f)) !== null) throw new BrowserToolError('sandbox 프레임에는 넣지 않는다');
      }
    }
    const site = siteOf(source.url(), this.o.allowHttpHosts);
    if (!site || (await opaque(frame))) throw new BrowserToolError('https 사이트의 화면이 아니라서 넣지 않는다');
    const top = frame.page().mainFrame().url();
    return { ...site, topHost: URL.canParse(top) ? new URL(top).hostname : '' };
  }

  /** 맨 위 문서부터 넣을 프레임까지의 호스트. 팝업은 연 탭, 다른 도메인에서 넘어왔으면 직전 최상위가 앞에 붙는다. */
  private async cardChain(frame: Frame): Promise<string[]> {
    const refuse = (): never => {
      throw new BrowserToolError('카드를 넣을 수 없는 화면이다(https 가 아니거나 출처를 알 수 없는 문서가 있다)');
    };
    const hosts: string[] = [];
    for (let f: Frame | null = frame; f; f = f.parentFrame()) {
      const sandbox = f.parentFrame() ? await sandboxOf(f) : null;
      if ((sandbox !== null && !sandbox.split(/\s+/).includes('allow-same-origin')) || (await opaque(f))) refuse();
      const url = f.url();
      // about:blank·srcdoc 은 부모의 출처를 잇는다. 맨 위라면 연 탭의 체인이 대신한다.
      if (url === '' || url.startsWith('about:')) continue;
      hosts.unshift((siteOf(url, this.o.allowHttpHosts) ?? refuse()).host);
    }
    const page = frame.page();
    const trail = this.trails.get(page);
    const chain = squash([...(trail?.opener ?? []), ...(trail?.previous ? [trail.previous] : []), ...hosts]);
    return chain.length ? chain : refuse();
  }

  // ── 채우기 ──

  async hold(target: FillTarget): Promise<HeldFields> {
    const page = this.o.page();
    const handles: ElementHandle[] = [];
    const dispose = async (): Promise<void> => {
      const kept = new Set([...this.filled, ...this.probed.values()]);
      for (const h of handles) if (!kept.has(h)) await h.dispose().catch(() => {});
    };
    try {
      if (target.refs.length === 0) throw new BrowserToolError('refs 가 비었다');
      for (const ref of target.refs) handles.push(this.probed.get(ref) ?? (await resolveRef(page, ref)));
      const frames = await Promise.all(handles.map((h) => h.ownerFrame()));
      const frame = frames[0];
      if (!frame || frames.some((f) => f !== frame)) throw new BrowserToolError('나뉜 칸은 모두 같은 프레임이어야 한다');
      const card = target.field === 'card_number' || target.field === 'card_cvc';
      const site = await this.judge(frame, card);
      if (target.sites && !underSite(site.host, target.sites)) throw new BrowserToolError(`${site.host} 은 저장한 사이트의 화면이 아니라서 넣지 않는다`);
      const cardChain = card ? await this.cardChain(frame) : null;
      const checkFields = async (): Promise<void> => {
        for (const h of handles) {
          if (!fits(await describeField(h), target.field, target.allowPlain)) throw new BrowserToolError(`${target.field} 값을 넣을 수 없는 종류의 칸이다`);
        }
      };
      await checkFields();
      return {
        site,
        cardChain,
        fill: async (value) => {
          let parts: string[];
          try {
            const now = await this.judge(frame, card);
            if (now.origin !== site.origin) throw new Error('moved');
            if (cardChain && (await this.cardChain(frame)).join() !== cardChain.join()) throw new Error('moved');
            await checkFields();
            parts = handles.length === 1 ? [value] : await split(value, handles);
          } catch (e) {
            if (e instanceof BrowserToolError) throw e;
            throw new BrowserToolError(FILL_FAILED);
          }
          // 넣다가 실패해도 값의 일부가 화면에 남을 수 있어 먼저 가리기 대상으로 올린다.
          this.redactor.addSecret(value, [site.host, site.topHost, ...(cardChain ?? [])].map(registrableDomain));
          if (target.field === 'card_number') this.redactor.show(value.slice(-4));
          this.screenshotBlocked = true;
          this.filledHosts.add(site.host);
          this.filled.push(...handles);
          if (card) this.cardFields.push(...handles);
          try {
            for (const [i, h] of handles.entries()) await h.fill(parts[i]!);
          } catch {
            // Playwright 의 오류 원문(호출 기록)에는 값이 들어 있다.
            throw new BrowserToolError(FILL_FAILED);
          }
        },
        dispose,
      };
    } catch (e) {
      await dispose();
      if (e instanceof BrowserToolError) throw e;
      throw new BrowserToolError(FILL_FAILED);
    }
  }

  /** 채운 카드 칸을 비운다(04 §7). 사라진 칸은 넘어가고, 남아 있는 칸을 비우지 못하면 던진다. */
  async clearCardFields(): Promise<void> {
    for (const h of this.cardFields) {
      const cleared = await within(
        this.o.askTimeoutMs,
        h
          .evaluate((node) => {
            const el = ((node as HTMLElement).closest('label') as HTMLLabelElement | null)?.control ?? (node as HTMLElement);
            const input = el as HTMLInputElement;
            if (!input.isConnected || !input.value) return true;
            // 화면의 상태를 들고 있는 페이지도 빈 값을 알게 입력 사건을 낸다.
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            return input.value === '';
          })
          // 사라진 문서의 칸에는 남은 것이 없다.
          .catch(async () => (await h.ownerFrame().catch(() => null)) === null),
      );
      if (cleared !== true) throw new BrowserToolError('카드 칸을 비우지 못했다');
    }
    this.cardFields = [];
  }

  /** 사용자가 직접 조작하며 친 값. 메모리의 가리기에만 더한다. */
  addTyped(value: string, domains: string[]): void {
    this.redactor.addSecret(value, domains);
  }

  /** `browser_type` 이 비밀 칸에 적지 못하게 한다. */
  async assertTypable(el: ElementHandle): Promise<void> {
    const f = await describeField(el);
    let secret = f.type === 'password' || f.autocomplete.some((a) => GUARDED_AUTOCOMPLETE.includes(a));
    for (const h of this.filled) secret ||= await h.evaluate((a, b) => a === b, el).catch(() => false);
    if (secret) throw new BrowserToolError('비밀번호·카드·인증번호 칸에는 browser_type 으로 적을 수 없다 — 비밀 도구(vault_fill, request_login·request_card·request_code)를 쓴다');
  }

  // ── 가리기 ──

  async redact(text: string): Promise<string> {
    const live = await this.liveValues();
    const top = this.o.page().url();
    return this.redactor.redact(text, { live, domain: /^https?:/.test(top) ? registrableDomain(new URL(top).hostname) : null });
  }

  /** 페이지를 읽지 않고 기억해 둔 값만 가린다. 이동이 멈춰 있는 동안(`onBeforeNavigate`)에는 페이지에 묻는 호출이 끝나지 않는다. */
  redactRemembered(text: string, domain: string): string {
    return this.redactor.redact(text, { live: [], domain });
  }

  /** 모든 탭·프레임의 비밀번호 칸과 채운 칸의 지금 값. 읽을 수 없는 것(닫힌 브라우저, 사라진 문서)은 기억해 둔 값이 대신한다. */
  async liveValues(): Promise<string[]> {
    const now: string[] = [];
    for (const page of this.o.context.pages()) {
      // 내 탭에서는 일회용 코드·카드 번호·보안 번호 칸의 값도 가린다(명세 08 §6).
      const mine = this.o.mine?.(page) ?? false;
      const read = async (): Promise<void> => {
        for (const frame of page.frames().filter(hasDocument)) {
          const fields = await this.ask('password_fields', () => frame.$$(mine ? FIELD_SELECTOR : 'input[type=password]'), []);
          for (const field of fields) {
            now.push(await this.valueOf('password_value', field));
            void field.dispose().catch(() => {});
          }
        }
      };
      // 대상이 아닌 내 탭이 멈춰 있어도 다른 도구는 돈다.
      await (mine && page !== this.o.page() ? read().catch(() => {}) : read());
    }
    for (const h of this.filled) now.push(await this.valueOf('filled_value', h));
    for (const v of now) if (v.length >= REMEMBER) this.seen.add(v);
    return [...new Set([...now.filter(Boolean), ...this.seen])];
  }

  private valueOf(at: string, field: ElementHandle): Promise<string> {
    return this.ask(at, () => field.inputValue({ timeout: this.o.askTimeoutMs }), '');
  }

  /**
   * 페이지에 묻는다. 물을 것이 사라졌으면(닫힌 탭, 바뀐 문서) [gone]. 돌아오지 않으면(이동 중이거나 멈춘 화면)
   * 한 번 더 묻고, 그래도 없으면 던진다: 읽지 못한 것을 없는 것으로 치면 그 값이 가려지지 않는다(#337).
   */
  private async ask<T>(at: string, call: () => Promise<T>, gone: T): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const answer = await within(this.o.askTimeoutMs, call().catch((e: unknown) => ((e as Error).name === 'TimeoutError' ? TIMED_OUT : gone)));
      if (answer !== TIMED_OUT) return answer;
    }
    throw new PageStalledError(at);
  }

  get blocksScreenshot(): boolean {
    return this.screenshotBlocked;
  }

  blockScreenshot(): void {
    this.screenshotBlocked = true;
  }

  mark(): VaultMark {
    return { screenshotBlocked: this.screenshotBlocked, filledHosts: [...this.filledHosts] };
  }

  restoreMark(mark: VaultMark): void {
    this.screenshotBlocked ||= mark.screenshotBlocked;
    for (const h of mark.filledHosts) this.filledHosts.add(h);
  }

  // ── 로그인 상태 ──

  async exportLoginState(domains: string[]): Promise<Array<{ domain: string; state: LoginState }>> {
    const all = await this.o.internally(() => this.o.context.storageState());
    return domains.flatMap((domain) => {
      const cookies = all.cookies
        .filter((c) => registrableDomain(c.domain.replace(/^\./, '')) === domain)
        .map(({ name, value, domain, path, expires, httpOnly, secure, sameSite }) => ({ name, value, domain, path, expires, httpOnly, secure, sameSite }));
      const origins = all.origins.filter((s) => registrableDomain(new URL(s.origin).hostname) === domain && s.localStorage.length > 0);
      return cookies.length || origins.length ? [{ domain, state: { cookies, origins } }] : [];
    });
  }

  async importLoginState(state: LoginState): Promise<void> {
    if (!this.o.guarded) throw new BrowserToolError('컨테이너를 지키는 감시가 없어 로그인 상태를 넣지 않는다');
    await this.o.context.addCookies(state.cookies);
    if (state.origins.length === 0) return;
    await this.o.internally(async () => {
      const page = await this.o.context.newPage();
      try {
        for (const { origin, localStorage } of state.origins) {
          await page.goto(new URL(STATE_PAGE_PATH, origin).toString());
          await page.evaluate((items) => {
            for (const { name, value } of items) window.localStorage.setItem(name, value);
          }, localStorage);
        }
      } finally {
        await page.close();
      }
    });
  }
}

/**
 * 받은 문서가 있는 프레임. 아직 못 받은 프레임(늦거나 막힌 주소, 화면 밖의 지연 로딩)은 주소가 비었고,
 * 거기에 묻는 호출은 문서가 올 때까지 돌아오지 않는다(#337). 칸이 없으니 묻지 않는다.
 */
const hasDocument = (frame: Frame): boolean => frame.url() !== '';

const tabChain = (t: TabTrail): string[] => [...(t.previous ? [t.previous] : []), ...(t.host ? [t.host] : [])];

/** ref 로 요소를 찾는다. 없으면 기다리지 않고 바로 알려 모델이 다시 읽게 한다. */
export async function locateRef(page: Page, ref: unknown): Promise<Locator> {
  if (typeof ref !== 'string' || !/^[A-Za-z0-9]{1,16}$/.test(ref)) throw new BrowserToolError('ref 는 browser_read 결과의 [ref=…] 값이어야 한다');
  const loc = page.getByRef(ref);
  if ((await loc.count()) === 0) throw new BrowserToolError(`ref ${ref} 를 찾을 수 없다 — 페이지가 바뀌었을 수 있으니 browser_read 로 다시 읽는다`);
  return loc;
}

export async function resolveRef(page: Page, ref: unknown): Promise<ElementHandle> {
  const handle = await (await locateRef(page, ref)).elementHandle();
  if (!handle) throw new BrowserToolError('요소를 잡지 못했다 — browser_read 로 다시 읽는다');
  return handle;
}

/** 프레임의 `sandbox` 속성. 없으면 `null`. */
async function sandboxOf(frame: Frame): Promise<string | null> {
  const el = await frame.frameElement();
  return el.getAttribute('sandbox');
}

/** CSP 등으로 출처가 없는 문서. 페이지의 답은 거절하는 쪽으로만 쓴다. */
const opaque = (frame: Frame): Promise<boolean> => frame.evaluate(() => self.origin === 'null').catch(() => true);

/** 나뉜 칸에 `maxlength` 만큼 차례로 나눈다. */
async function split(value: string, handles: ElementHandle[]): Promise<string[]> {
  let rest = value;
  const parts: string[] = [];
  for (const h of handles) {
    const max = Number(await h.getAttribute('maxlength'));
    if (!Number.isInteger(max) || max < 1) throw new BrowserToolError('나뉜 칸에는 maxlength 가 있어야 한다');
    parts.push(rest.slice(0, max));
    rest = rest.slice(max);
  }
  if (rest) throw new BrowserToolError('칸 수가 값의 길이보다 모자란다');
  return parts;
}
