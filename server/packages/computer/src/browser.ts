import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { BrowserToolError } from './errors.js';
import { localTargets, startGuard, type Guard, type GuardOptions } from './guard.js';
import { BrowserVault, locateRef, resolveRef } from './vaultBrowser.js';

export { BrowserToolError };

export interface BrowserOptions {
  /** 한 동작의 제한(ms). 열기는 더 길게 본다. */
  actionTimeoutMs?: number;
  navigationTimeoutMs?: number;
  /** 페이지가 컨테이너 자신(loopback)의 컴퓨터 API·CDP 를 부르지 못하게 한다. */
  guard?: GuardOptions;
  /** 스테이징 가짜 사이트만: 이 호스트의 `http` 에도 비밀을 넣는다. */
  allowHttpHosts?: string[];
  /** 붙는 동안 어느 기다림에 들어가는지 알린다(고정 이름, 멈춘 자리 로그용). */
  onWait?: (at: string) => void;
}

export interface PageInfo {
  url: string;
  title: string;
}

/**
 * 탭이 브라우저의 새 탭 화면에 머물러 있는가. 정책이 그 화면을 바깥 주소로 바꿔도(kernel-images 는 검색 사이트)
 * CDP 의 탭 주소는 `chrome://newtab/` 이라, 누가 실제로 그 사이트에 간 것과 갈린다.
 */
async function onNewTabScreen(context: BrowserContext, page: Page): Promise<boolean> {
  const cdp = await context.newCDPSession(page);
  try {
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    return /^chrome:\/\/(newtab|new-tab-page)\//.test(targetInfo.url);
  } finally {
    await cdp.detach();
  }
}

/**
 * CDP 로 붙은 Chromium 하나를 잡고 페이지 하나를 다룬다. 주소만 받으므로 컴퓨터 컨테이너든 평범한 Chromium 이든 같다.
 * 클릭으로 새 탭이 열리면 가장 나중 탭을 따라간다.
 */
export class BrowserSession {
  private page: Page;
  private ownTabs = 0;
  /** 지금 기다리는 자리(고정 이름). 돌아오지 않을 때 로그에 남긴다. */
  waitingAt = 'idle';
  private guardConnection: Guard | null = null;
  /** 비밀 보관 확장(명세 §5·§6·§9). */
  readonly vault: BrowserVault;

  private constructor(
    private readonly browser: Browser,
    context: BrowserContext,
    page: Page,
    private readonly opts: { actionTimeoutMs: number; navigationTimeoutMs: number },
    o: BrowserOptions,
  ) {
    this.page = page;
    this.vault = new BrowserVault({
      context,
      page: () => this.page,
      allowHttpHosts: o.allowHttpHosts ?? [],
      guarded: o.guard !== undefined,
      internally: async (fn) => {
        this.ownTabs++;
        try {
          return await fn();
        } finally {
          this.ownTabs--;
        }
      },
    });
    for (const p of context.pages()) this.vault.track(p);
    context.on('page', (p) => {
      if (this.ownTabs) return;
      const before = this.page;
      this.page = p;
      // 새 탭의 지난 길에는 연 탭의 것이 붙는다. 연 탭을 모르면 직전에 보던 탭으로 본다.
      void p.opener().then(
        (opener) => this.vault.track(p, opener ?? before),
        () => this.vault.track(p, before),
      );
    });
  }

  /** `cdpUrl` 예: `http://127.0.0.1:9222`. */
  static async connect(cdpUrl: string, o: BrowserOptions = {}): Promise<BrowserSession> {
    const opts = { actionTimeoutMs: o.actionTimeoutMs ?? 10_000, navigationTimeoutMs: o.navigationTimeoutMs ?? 30_000 };
    const wait = o.onWait ?? (() => {});
    wait('cdp_connect');
    const browser = await chromium.connectOverCDP(cdpUrl, { timeout: opts.navigationTimeoutMs });
    const context = browser.contexts()[0] ?? (await browser.newContext());
    wait('page');
    const page = context.pages()[0] ?? (await context.newPage());
    // 지난 길을 따라가기 전에 비운다. 시작 화면은 거쳐 온 곳이 아니다(#279).
    wait('new_tab_check');
    if (await onNewTabScreen(context, page)) await page.goto('about:blank', { timeout: opts.navigationTimeoutMs });
    page.setDefaultTimeout(opts.actionTimeoutMs);
    context.setDefaultTimeout(opts.actionTimeoutMs);
    const session = new BrowserSession(browser, context, page, opts, o);
    if (o.guard) {
      const blocked = localTargets(o.guard);
      wait('guard');
      // `Fetch` 는 WebSocket 을 멈추지 않는다.
      await context.routeWebSocket(/.*/, async (ws) => {
        if (await blocked(ws.url())) await ws.close();
        else ws.connectToServer();
      });
      session.guardConnection = await startGuard({
        cdpUrl,
        blocked,
        beforeNavigate: async (url) => {
          if (!session.ownTabs) await session.vault.beforeNavigate(url);
        },
        timeoutMs: opts.navigationTimeoutMs,
      });
    }
    return session;
  }

  /** 연결을 끊는다(브라우저 프로세스는 컨테이너가 내려갈 때 같이 간다). */
  async close(): Promise<void> {
    this.guardConnection?.close();
    await this.browser.close().catch(() => {});
  }

  info = async (): Promise<PageInfo> => {
    this.waitingAt = 'title';
    return { url: this.page.url(), title: await this.page.title().catch(() => '') };
  };

  async open(rawUrl: unknown): Promise<PageInfo & { status: number | null }> {
    if (typeof rawUrl !== 'string') throw new BrowserToolError('url 은 문자열이어야 한다');
    let u: URL;
    try {
      u = new URL(rawUrl);
    } catch {
      throw new BrowserToolError(`올바른 주소가 아니다: ${rawUrl}`);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new BrowserToolError('http·https 주소만 열 수 있다');
    // 감시가 없는 브라우저(시험)에서는 여는 길에서만 훅을 부른다.
    this.waitingAt = 'before_navigate';
    if (!this.guardConnection) await this.vault.beforeNavigate(u.toString()).catch(() => {});
    this.waitingAt = 'goto';
    const res = await this.page.goto(u.toString(), { waitUntil: 'domcontentloaded', timeout: this.opts.navigationTimeoutMs });
    return { ...(await this.info()), status: res?.status() ?? null };
  }

  /** 접근성 트리(ref 포함)를 읽는다. `scope` 는 이전 읽기에서 얻은 ref — 그 아래만 읽는다. */
  async read(scope?: unknown): Promise<PageInfo & { snapshot: string }> {
    if (scope !== undefined && scope !== null && typeof scope !== 'string') throw new BrowserToolError('scope 는 ref 문자열이어야 한다');
    // 읽는 사이에 칸이 비워져도 가릴 수 있게 값을 먼저 기억해 둔다.
    await this.vault.liveValues();
    const snapshot = scope ? await (await locateRef(this.page, scope)).ariaSnapshot({ mode: 'ai' }) : await this.page.ariaSnapshot({ mode: 'ai' });
    return { ...(await this.info()), snapshot };
  }

  /** 화면에 보이는 글. 못 읽으면 빈 문자열. */
  async text(): Promise<string> {
    return this.page.locator('body').innerText().catch(() => '');
  }

  async click(ref: unknown): Promise<PageInfo> {
    await (await locateRef(this.page, ref)).click();
    await this.settle();
    return this.info();
  }

  async type(ref: unknown, text: unknown, submit?: unknown): Promise<PageInfo> {
    if (typeof text !== 'string') throw new BrowserToolError('text 는 문자열이어야 한다');
    const el = await resolveRef(this.page, ref);
    await this.vault.assertTypable(el);
    await el.fill(text);
    if (submit) {
      await el.press('Enter');
      await this.settle();
    }
    return this.info();
  }

  async screenshot(): Promise<Uint8Array> {
    if (this.vault.blocksScreenshot) throw new BrowserToolError('비밀 값을 다룬 작업에서는 화면 사진을 찍지 않는다 — browser_read 로 읽는다');
    return this.page.screenshot({ type: 'png' });
  }

  /** 동작이 이동을 일으켰으면 문서가 올라올 때까지만 기다린다(고정 대기 없음). */
  private async settle(): Promise<void> {
    await this.page.waitForLoadState('domcontentloaded', { timeout: this.opts.navigationTimeoutMs }).catch(() => {});
  }
}
