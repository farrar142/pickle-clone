import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright-core';
import { BrowserToolError, PageStalledError } from './errors.js';
import { localTargets, startGuard, type Guard, type GuardOptions } from './guard.js';
import { BrowserVault, locateRef, resolveRef } from './vaultBrowser.js';
import { TIMED_OUT, within } from './within.js';

export { BrowserToolError, PageStalledError };

export interface BrowserOptions {
  /** 한 동작의 제한(ms). 열기는 더 길게 본다. */
  actionTimeoutMs?: number;
  navigationTimeoutMs?: number;
  /** 읽기 전에 보이는 안쪽 프레임의 문서를 기다리는 한도(ms, 기본 2초). */
  frameWaitMs?: number;
  /** 제목·칸 값처럼 페이지에 묻는 호출 하나의 한도(ms, 기본 5초). */
  askTimeoutMs?: number;
  /** 페이지가 컨테이너 자신(loopback)의 컴퓨터 API·CDP 를 부르지 못하게 한다. */
  guard?: GuardOptions;
  /** 스테이징 가짜 사이트만: 이 호스트의 `http` 에도 비밀을 넣는다. */
  allowHttpHosts?: string[];
  /** 붙는 동안 어느 기다림에 들어가는지 알린다(고정 이름, 멈춘 자리 로그용). */
  onWait?: (at: string) => void;
}

/** 끝내 안 뜬 프레임이 있을 때 접근성 트리가 그 프레임을 기다리는 한도(ms). 넘으면 그 안만 비운 채 읽힌다. */
const PENDING_SNAPSHOT_MS = 500;

/** 접근성 트리에서 안이 빈 iframe: 자식이 아예 없거나 `/baseURI` 같은 속성 줄뿐이다. */
const EMPTY_IFRAME = /^( *)- iframe((?: \[[^\]]*\])*)(?::(?:\n\1 +- \/[^\n]*)+)?(?=\n(?!\1 )|(?![\s\S]))/gm;

/** 문서에 그릴 것이 생겼는가. 브라우저 안에서 돈다. */
const HAS_CONTENT = `!!document.body && ([...document.body.children].some((e) => !/^(SCRIPT|STYLE|NOSCRIPT|LINK|TEMPLATE)$/.test(e.tagName)) || document.body.innerText.trim() !== '')`;

/** 프레임이 문서를 받아 다 읽었는가. 아직이면 [timeout] 까지 기다린다. `src` 는 그 iframe 의 속성이다. */
async function documentReady(frame: Frame, src: string, timeout: number): Promise<boolean> {
  const url = frame.url();
  // 주소가 비었으면 받은 문서가 없다. `about:blank` 는 `src` 로 갈 곳이 따로 있을 때만 아직인 것이다.
  const waiting = url === '' || (url === 'about:blank' && src !== '' && !/^(about|data|javascript|blob):/i.test(src));
  try {
    if (waiting) await frame.waitForURL((u) => u.href !== 'about:blank', { waitUntil: 'domcontentloaded', timeout });
    else await frame.waitForLoadState('domcontentloaded', { timeout });
    return true;
  } catch {
    return false;
  }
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
  /** 한도까지 기다려도 안 뜬 프레임과 그때의 `src`. 같은 것은 다시 끝까지 기다리지 않는다. */
  private readonly gaveUp = new WeakMap<Frame, string>();
  /** 비밀 보관 확장(명세 §5·§6·§9). */
  readonly vault: BrowserVault;

  private constructor(
    private readonly browser: Browser,
    context: BrowserContext,
    page: Page,
    private readonly opts: { actionTimeoutMs: number; navigationTimeoutMs: number; frameWaitMs: number; askTimeoutMs: number },
    o: BrowserOptions,
  ) {
    this.page = page;
    this.vault = new BrowserVault({
      context,
      page: () => this.page,
      allowHttpHosts: o.allowHttpHosts ?? [],
      guarded: o.guard !== undefined,
      askTimeoutMs: opts.askTimeoutMs,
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
    const opts = { actionTimeoutMs: o.actionTimeoutMs ?? 10_000, navigationTimeoutMs: o.navigationTimeoutMs ?? 30_000, frameWaitMs: o.frameWaitMs ?? 2_000, askTimeoutMs: o.askTimeoutMs ?? 5_000 };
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
    const title = await within(this.opts.askTimeoutMs, this.page.title().catch(() => ''));
    return { url: this.page.url(), title: title === TIMED_OUT ? '' : title };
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

  /**
   * 접근성 트리(ref 포함)를 읽는다. `scope` 는 이전 읽기에서 얻은 ref — 그 아래만 읽는다.
   * `pendingFrames` 는 한도까지 문서를 다 받지 못한 채 읽은, 보이는 프레임의 수다.
   */
  async read(scope?: unknown): Promise<PageInfo & { snapshot: string; pendingFrames: number }> {
    if (scope !== undefined && scope !== null && typeof scope !== 'string') throw new BrowserToolError('scope 는 ref 문자열이어야 한다');
    // 결제 창 같은 안쪽 프레임은 맨 위 문서보다 늦게 뜬다(#337).
    this.waitingAt = 'frames';
    const deadline = Date.now() + this.opts.frameWaitMs;
    let pendingFrames = await this.awaitFrames(deadline);
    // 읽는 사이에 칸이 비워져도 가릴 수 있게 값을 먼저 기억해 둔다.
    this.waitingAt = 'redact';
    await this.vault.liveValues();
    this.waitingAt = 'snapshot';
    const target = scope ? await locateRef(this.page, scope) : this.page;
    const full = (): Promise<string> => target.ariaSnapshot({ mode: 'ai' });
    const take = (): Promise<string> => (pendingFrames ? target.ariaSnapshot({ mode: 'ai', timeout: PENDING_SNAPSHOT_MS }).catch(full) : full());
    let snapshot = await take();
    // 기다린 뒤에도 트리의 프레임이 비어 있을 수 있다(#346). 읽은 것을 보고 내용이 생길 때까지 다시 읽는다.
    let empty = await this.emptyFrames(snapshot);
    for (let again = false; empty.waiting.length > 0 && Date.now() < deadline; again = true) {
      this.waitingAt = 'frames';
      // 내용이 있다는데 트리가 비면 헛돌지 않게 다음 프레임 소식을 잠깐 기다린다.
      if (again) await this.page.waitForEvent('framenavigated', { timeout: 100 }).catch(() => {});
      await Promise.race(empty.waiting.map((e) => this.awaitContent(e.frame, deadline)));
      this.waitingAt = 'redact';
      await this.vault.liveValues();
      this.waitingAt = 'snapshot';
      snapshot = await take();
      empty = await this.emptyFrames(snapshot);
    }
    for (const e of empty.waiting) if (e.frame) this.gaveUp.set(e.frame, e.src);
    pendingFrames = Math.max(pendingFrames, empty.count);
    return { ...(await this.info()), snapshot, pendingFrames };
  }

  /** 보이는 프레임이 문서를 받기를 다 합쳐 `frameWaitMs` 까지 기다리고, 끝내 안 뜬 수를 센다. 숨은 프레임은 보지 않는다. */
  private async awaitFrames(deadline: number): Promise<number> {
    const settle = async (parent: Frame): Promise<number> => {
      const counts = await Promise.all(
        parent.childFrames().map(async (frame) => {
          const element = await frame.frameElement().catch(() => null);
          if (!element || !(await element.isVisible().catch(() => false))) return 0;
          const src = (await element.getAttribute('src').catch(() => null)) ?? '';
          // 0 은 「한도 없음」이라 1 밑으로 내리지 않는다. 이미 뜬 프레임은 1ms 로도 바로 끝난다.
          const limit = this.gaveUp.get(frame) === src ? 1 : Math.max(1, deadline - Date.now());
          if (await documentReady(frame, src, limit)) return settle(frame);
          this.gaveUp.set(frame, src);
          return 1;
        }),
      );
      return counts.reduce<number>((a, b) => a + b, 0);
    };
    return settle(this.page.mainFrame());
  }

  /** 트리에서 빈 채인 프레임 가운데 갈 곳(`src`)이 있는 것. `waiting` 은 아직 더 기다려 볼 것. */
  private async emptyFrames(snapshot: string): Promise<{ count: number; waiting: Array<{ frame: Frame | null; src: string }> }> {
    const found = await Promise.all(
      [...snapshot.matchAll(EMPTY_IFRAME)].map(async (m) => {
        const ref = /\[ref=(\w+)\]/.exec(m[2]!)?.[1];
        const element = ref ? await this.page.locator(`aria-ref=${ref}`).elementHandle({ timeout: PENDING_SNAPSHOT_MS }).catch(() => null) : null;
        const src = (await element?.getAttribute('src').catch(() => null)) ?? '';
        if (!element || !src || /^(about|data|javascript|blob):/i.test(src)) return null;
        return { frame: await element.contentFrame().catch(() => null), src };
      }),
    );
    const real = found.filter((x) => x !== null);
    return { count: real.length, waiting: real.filter((x) => !x.frame || this.gaveUp.get(x.frame) !== x.src) };
  }

  /** 그 프레임에 그릴 것이 생기기를 기다린다. 프레임이 아직 붙지 않았으면 붙기를 기다린다. */
  private async awaitContent(frame: Frame | null, deadline: number): Promise<void> {
    const timeout = Math.max(1, deadline - Date.now());
    if (frame) await frame.waitForFunction(HAS_CONTENT, undefined, { timeout }).catch(() => {});
    else await this.page.waitForEvent('frameattached', { timeout }).catch(() => {});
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
