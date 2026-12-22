import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';

export class BrowserToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserToolError';
  }
}

export interface BrowserOptions {
  /** 한 동작의 제한(ms). 열기는 더 길게 본다. */
  actionTimeoutMs?: number;
  navigationTimeoutMs?: number;
}

export interface PageInfo {
  url: string;
  title: string;
}

/**
 * CDP 로 붙은 Chromium 하나를 잡고 페이지 하나를 다룬다. 주소만 받으므로 컴퓨터 컨테이너든 평범한 Chromium 이든 같다.
 * 클릭으로 새 탭이 열리면 가장 나중 탭을 따라간다.
 */
export class BrowserSession {
  private page: Page;

  private constructor(
    private readonly browser: Browser,
    private readonly context: BrowserContext,
    page: Page,
    private readonly opts: Required<BrowserOptions>,
  ) {
    this.page = page;
    context.on('page', (p) => {
      this.page = p;
    });
  }

  /** `cdpUrl` 예: `http://127.0.0.1:9222`. */
  static async connect(cdpUrl: string, o: BrowserOptions = {}): Promise<BrowserSession> {
    const opts = { actionTimeoutMs: o.actionTimeoutMs ?? 10_000, navigationTimeoutMs: o.navigationTimeoutMs ?? 30_000 };
    const browser = await chromium.connectOverCDP(cdpUrl, { timeout: opts.navigationTimeoutMs });
    const context = browser.contexts()[0] ?? (await browser.newContext());
    const page = context.pages()[0] ?? (await context.newPage());
    page.setDefaultTimeout(opts.actionTimeoutMs);
    context.setDefaultTimeout(opts.actionTimeoutMs);
    return new BrowserSession(browser, context, page, opts);
  }

  /** 연결을 끊는다(브라우저 프로세스는 컨테이너가 내려갈 때 같이 간다). */
  async close(): Promise<void> {
    await this.browser.close().catch(() => {});
  }

  info = async (): Promise<PageInfo> => ({ url: this.page.url(), title: await this.page.title().catch(() => '') });

  async open(rawUrl: unknown): Promise<PageInfo & { status: number | null }> {
    if (typeof rawUrl !== 'string') throw new BrowserToolError('url 은 문자열이어야 한다');
    let u: URL;
    try {
      u = new URL(rawUrl);
    } catch {
      throw new BrowserToolError(`올바른 주소가 아니다: ${rawUrl}`);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new BrowserToolError('http·https 주소만 열 수 있다');
    const res = await this.page.goto(u.toString(), { waitUntil: 'domcontentloaded', timeout: this.opts.navigationTimeoutMs });
    return { ...(await this.info()), status: res?.status() ?? null };
  }

  /** 접근성 트리(ref 포함)를 읽는다. `scope` 는 이전 읽기에서 얻은 ref — 그 아래만 읽는다. */
  async read(scope?: unknown): Promise<PageInfo & { snapshot: string }> {
    if (scope !== undefined && scope !== null && typeof scope !== 'string') throw new BrowserToolError('scope 는 ref 문자열이어야 한다');
    const snapshot = scope ? await (await this.resolve(scope)).ariaSnapshot({ mode: 'ai' }) : await this.page.ariaSnapshot({ mode: 'ai' });
    return { ...(await this.info()), snapshot };
  }

  async click(ref: unknown): Promise<PageInfo> {
    await (await this.resolve(ref)).click();
    await this.settle();
    return this.info();
  }

  async type(ref: unknown, text: unknown, submit?: unknown): Promise<PageInfo> {
    if (typeof text !== 'string') throw new BrowserToolError('text 는 문자열이어야 한다');
    const el = await this.resolve(ref);
    await el.fill(text);
    if (submit) {
      await el.press('Enter');
      await this.settle();
    }
    return this.info();
  }

  /** 화면에 보이는 글. 접근성 트리를 다시 읽지 않아 모델이 쥔 ref 가 그대로다. */
  async text(): Promise<string> {
    return this.page.locator('body').innerText().catch(() => '');
  }

  async screenshot(): Promise<Uint8Array> {
    return this.page.screenshot({ type: 'png' });
  }

  /** ref 로 요소를 찾는다. 없으면 기다리지 않고 바로 알려 모델이 다시 읽게 한다. */
  private async resolve(ref: unknown) {
    if (typeof ref !== 'string' || !/^[A-Za-z0-9]{1,16}$/.test(ref)) throw new BrowserToolError('ref 는 browser_read 결과의 [ref=…] 값이어야 한다');
    const loc = this.page.getByRef(ref);
    if ((await loc.count()) === 0) throw new BrowserToolError(`ref ${ref} 를 찾을 수 없다 — 페이지가 바뀌었을 수 있으니 browser_read 로 다시 읽는다`);
    return loc;
  }

  /** 동작이 이동을 일으켰으면 문서가 올라올 때까지만 기다린다(고정 대기 없음). */
  private async settle(): Promise<void> {
    await this.page.waitForLoadState('domcontentloaded', { timeout: this.opts.navigationTimeoutMs }).catch(() => {});
  }
}
