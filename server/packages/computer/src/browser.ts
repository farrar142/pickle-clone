import { download, type DownloadOptions, type Downloaded } from './download.js';
import { maskedScreenshot } from './mask.js';
import { chromium, errors, type Browser, type BrowserContext, type ElementHandle, type Frame, type Locator, type Page, type Request } from 'playwright-core';
import type { Press, PressGate } from './press.js';
import { BrowserToolError, PageStalledError } from './errors.js';
import { ComputerGoneError } from './launcher.js';
import { naverSetup, type NaverSetup, type NaverSetupUrls } from './naverSetup.js';
import { localTargets, startGuard, withoutUrls, type Guard, type GuardOptions, type GuardStats } from './guard.js';
import { BrowserProbe, type PageProbe } from './probe.js';
import { BrowserTakeover, type TakeoverScreen } from './takeover.js';
import { BrowserVault, locateRef, resolveRef } from './vaultBrowser.js';
import { TIMED_OUT, within } from './within.js';

export { BrowserToolError, PageStalledError };

export interface BrowserOptions {
  /** 붙을 주소의 컴퓨터가 아직 이 작업의 것인지. 거짓이면 붙지 않고, 붙었으면 아무것도 하지 않고 끊는다. */
  mine?: () => Promise<boolean>;
  /** 한 동작의 제한(ms). 열기는 더 길게 본다. */
  actionTimeoutMs?: number;
  navigationTimeoutMs?: number;
  /** CDP 붙기 한 번의 한도(기본 10초). 넘으면 새로 잇는다. 전체 한도는 `navigationTimeoutMs`. */
  connectAttemptMs?: number;
  /** 읽기 전에 보이는 안쪽 프레임의 문서를 기다리는 한도(ms, 기본 2초). */
  frameWaitMs?: number;
  /** 제목·칸 값처럼 페이지에 묻는 호출 하나의 한도(ms, 기본 5초). */
  askTimeoutMs?: number;
  /** 페이지가 컨테이너 자신(loopback)의 컴퓨터 API·CDP 를 부르지 못하게 한다. */
  guard?: GuardOptions;
  /** 모델에게 주는 화면 주소와 링크에서 쿼리·조각을 뺀다(명세 23 §7). */
  bareUrls?: boolean;
  /** 스테이징 가짜 사이트만: 이 호스트의 `http` 에도 비밀을 넣는다. */
  allowHttpHosts?: string[];
  /** 붙는 동안 어느 기다림에 들어가는지 알린다(고정 이름, 멈춘 자리 로그용). */
  onWait?: (at: string) => void;
  /** 프레임이 빈 채로 읽혔을 때의 진단(#350). 주소와 값은 싣지 않는다. */
  onEmptyFrame?: (report: EmptyFrameReport) => void;
}

interface EmptyFrame {
  frame: Frame | null;
  src: string;
  url: string;
  element: ElementHandle;
}

export interface EmptyFrameReport {
  /** 끝내 비었거나 안 뜬 프레임 수. */
  pending: number;
  /** 이번 읽기에서 잃어서 다시 꽂은 프레임 수. */
  remounted: number;
  /** 안쪽 프레임마다 주소 종류와 문서 상태. */
  frames: Array<{ kind: 'blank' | 'error' | 'normal' | 'other'; state: string }>;
  /** 안쪽 프레임 문서 요청의 결과(상태 코드나 net 오류), 최근 것. */
  documents: string[];
  guard: GuardStats | null;
}

/** 끝내 안 뜬 프레임이 있을 때 접근성 트리가 그 프레임을 기다리는 한도(ms). 넘으면 그 안만 비운 채 읽힌다. */
const PENDING_SNAPSHOT_MS = 500;
/** 잃은 프레임을 다시 꽂는 횟수의 한도(#350). */
const REMOUNT_MAX = 2;

/** 접근성 트리에서 안이 빈 iframe: 자식이 아예 없거나 `/baseURI` 같은 속성 줄뿐이다. */
const EMPTY_IFRAME = /^( *)- iframe((?: \[[^\]]*\])*)(?::(?:\n\1 +- \/[^\n]*)+)?(?=\n(?!\1 )|(?![\s\S]))/gm;

/** 접근성 트리의 링크 주소 줄. */
const SNAPSHOT_URL = /^( *- \/url: )(.*)$/gm;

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

/** 출처와 경로. 웹 주소가 아니면 그대로다. */
export function bare(url: string): string {
  if (!/^https?:/i.test(url) || !URL.canParse(url)) return url;
  const { origin, pathname } = new URL(url);
  return `${origin}${pathname}`;
}

/** `ariaSnapshot` 은 앞서 읽은 ref 를 새로 매기므로 쓰지 않고 요소에서 직접 읽는다. */
function pressedLine(target: ElementHandle | Locator): Promise<string> {
  return (target as Locator)
    .evaluate((node) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const e = (node as any).closest('button, a[href], input[type=button], input[type=submit], input[type=image], [role=button], [role=link], [role=menuitem]');
      if (!e) return '';
      const name: string = e.getAttribute('aria-label') || (e.tagName === 'INPUT' ? e.value || e.getAttribute('alt') : e.innerText) || '';
      return `- button ${JSON.stringify(name)}`;
    }, undefined, { timeout: 500 })
    .catch(() => '');
}

/** 누르는 요소(`submit` 이면 Enter 가 누르게 되는 양식의 보내기 버튼)의 이름·역할·둘레 글. 못 읽으면 이름이 없는 것이다. */
function pressTarget(target: ElementHandle | Locator, submit: boolean): Promise<Pick<Press, 'names' | 'pick' | 'role' | 'around' | 'link' | 'unread'>> {
  const unread = { names: [] as string[], pick: false, role: '', around: '', unread: true };
  return (target as Locator)
    .evaluate(
      (node, submitting) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const n = node as any;
        const PICK = 'input:not([type=button]):not([type=submit]):not([type=image]):not([type=reset]), textarea, select, [contenteditable=true], [role=textbox], [role=radio], [role=checkbox], [role=switch], [role=tab], [role=option], [role=combobox]';
        const PRESS = `button, a[href], input[type=button], input[type=submit], input[type=image], [role=button], [role=link], [role=menuitem], ${PICK}`;
        // `form=` 로 양식 밖에 둔 버튼도 그 양식의 보내기 버튼이다.
        const sender = () => [...n.ownerDocument.querySelectorAll('button, input[type=submit], input[type=image]')].find((b: { form: unknown; type: string }) => b.form === n.form && (b.type === 'submit' || b.type === 'image'));
        const e = submitting ? (n.form ? sender() : null) : (n.closest(PRESS) ?? n);
        let box = e ?? n;
        for (let i = 0; i < 3 && box.parentElement && String(box.parentElement.innerText ?? '').length <= 300; i++) box = box.parentElement;
        const around = String(box.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
        if (!e) return { names: [], pick: false, role: submitting ? 'enter' : '', around };
        const role: string = submitting ? 'enter' : (e.getAttribute('role') ?? (e.tagName === 'INPUT' ? e.type : e.tagName.toLowerCase()));
        if (!submitting && (e.matches(PICK) || e.closest('label')?.control?.matches('input[type=radio], input[type=checkbox]'))) return { names: [], pick: true, role, around };
        const labelled: string = (e.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((id: string) => e.ownerDocument.getElementById(id)?.textContent ?? '').join(' ');
        const pictures: string = [...e.querySelectorAll('img[alt], [aria-label]')].map((c) => c.getAttribute('alt') || c.getAttribute('aria-label')).join(' ');
        const own: string = e.tagName === 'INPUT' ? e.value || e.getAttribute('alt') || '' : e.innerText || '';
        const all = [e.getAttribute('aria-label') ?? '', labelled, own, pictures, e.getAttribute('title') ?? ''].map((x) => String(x).replace(/\s+/g, ' ').trim());
        const to: string = !submitting && e.tagName === 'A' && !e.getAttribute('role') && !e.getAttribute('onclick') ? (e.getAttribute('href') ?? '') : '';
        const link = to && !to.startsWith('#') && /^https?:/.test(e.href) ? (e.href as string) : undefined;
        return { names: [...new Set(all.filter(Boolean))], pick: false, role, around, ...(link ? { link } : {}) };
      },
      submit,
      { timeout: 500 },
    )
    .catch(() => unread);
}

/** 그때의 화면: 카드 번호 칸·비밀번호·인증번호 칸(프레임 안 포함)·제목·글. */
async function pressPage(page: Page): Promise<Pick<Press, 'url' | 'title' | 'cardField' | 'secretField' | 'headings' | 'text' | 'unread'>> {
  const frames = await Promise.all(
    page.frames().map((f) =>
      f
        .locator('body')
        .evaluate(
          (node) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const body = node as any;
            const cardField = [...body.querySelectorAll('input')].some((i) =>
              /^cc-(?:number|csc)|card[ _-]?(?:num|no\b)|카드\s*번호|カード番号/i.test([i.getAttribute('autocomplete'), i.name, i.getAttribute('aria-label'), i.placeholder, ...[...(i.labels ?? [])].map((l) => l.textContent)].join(' | ')) && i.getClientRects().length > 0,
            );
            const secretField = [...body.querySelectorAll('input:not([type=hidden])')].some(
              (i) =>
                i.getClientRects().length > 0 &&
                (i.type === 'password' ||
                  /one-time-code|\botp\b|one[-_ ]?time|verification.?code|인증\s*(?:번호|코드)|確認コード|認証コード|验证码|驗證碼|doğrulama kodu/i.test([i.getAttribute('autocomplete'), i.name, i.id, i.getAttribute('aria-label'), i.placeholder, ...[...(i.labels ?? [])].map((l) => l.textContent)].join(' | '))),
            );
            const headings: string[] = [...body.querySelectorAll('h1, h2, h3, [role=heading]')].map((h) => h.innerText ?? '');
            return { cardField, secretField, headings, text: String(body.innerText ?? '') };
          },
          undefined,
          { timeout: 500 },
        )
        .catch(() => ({ cardField: false, secretField: false, headings: [] as string[], text: '', unread: true })),
    ),
  );
  // 읽었을 때는 싣지 않는다: 누르는 것을 못 읽었다는 표시를 덮지 않는다.
  const unread = frames.some((f) => 'unread' in f) ? { unread: true } : {};
  return { ...unread, url: page.url(), title: await page.title().catch(() => ''), cardField: frames.some((f) => f.cardField), secretField: frames.some((f) => f.secretField), headings: frames.flatMap((f) => f.headings), text: frames.map((f) => f.text).join('\n') };
}

/**
 * 누르면(`submit` 이면 Enter 로 보내면) 새 창이 열리는 링크·양식의 주소. 아니면 null, 주소를 만들 수 없는 양식(POST)은 ''.
 * 문자열이 아니라 함수로 넘긴다. 브라우저 안에서 돈다.
 */
function windowTarget(el: ElementHandle | Locator, submit = false): Promise<string | null> {
  return (el as Locator).evaluate((node, submitting) => {
    // 이 패키지는 DOM 타입 없이 짓는다.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e = node as any;
    const doc = e.ownerDocument;
    const base: string = doc.querySelector('base[target]')?.getAttribute('target') ?? '';
    const fresh = (t: string): boolean => !!t && !['_self', '_top', '_parent'].includes(t.toLowerCase());
    const link = submitting ? null : e.closest('a[href], area[href]');
    if (link) return fresh(link.getAttribute('target') ?? base) ? (link.href as string) : null;
    const button = submitting ? null : e.closest('button, input[type=submit], input[type=image]');
    if (!submitting && (!button || (button.type !== 'submit' && button.type !== 'image'))) return null;
    const form = submitting ? e.form : button.form;
    if (!form || !fresh(button?.getAttribute('formtarget') ?? form.getAttribute('target') ?? base)) return null;
    if ((button?.getAttribute('formmethod') ?? form.getAttribute('method') ?? 'get').toLowerCase() !== 'get') return '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g = globalThis as any;
    const url = new g.URL(button?.getAttribute('formaction') ?? form.getAttribute('action') ?? doc.URL, doc.baseURI);
    url.search = new g.URLSearchParams(new g.FormData(form)).toString();
    return url.href as string;
  }, submit);
}

/**
 * CDP 로 붙은 Chromium 하나를 잡고 페이지 하나를 다룬다. 주소만 받으므로 컴퓨터 컨테이너든 평범한 Chromium 이든 같다.
 * 클릭으로 새 탭이 열리면 가장 나중 탭을 따라가고, 그 탭이 닫히면 연 탭(없으면 남은 가장 나중 탭)으로 돌아간다.
 */
/** WebSocket 은 이어졌는데 브라우저가 답하지 않는 일이 있다. 같은 연결을 끝까지 기다리지 않고 새로 잇는다. */
async function connectCdp(cdpUrl: string, totalMs: number, attemptMs: number, mine: () => Promise<boolean>) {
  const deadline = Date.now() + totalMs;
  for (let attempt = 1; ; attempt++) {
    // 주소는 컴퓨터를 지우면 다른 컴퓨터가 이어받는다: 시도 전마다, 붙은 뒤에도 확인한다.
    if (!(await mine())) throw new ComputerGoneError();
    try {
      const browser = await chromium.connectOverCDP(cdpUrl, { timeout: Math.max(1, Math.min(attemptMs, deadline - Date.now())) });
      if (await mine()) return browser;
      await browser.close().catch(() => {});
      throw new ComputerGoneError();
    } catch (e) {
      if (!(e instanceof errors.TimeoutError) || Date.now() >= deadline) throw e;
      console.warn(`[computer] CDP 붙기 시간 초과, 새로 잇는다(${attempt}번째)`);
    }
  }
}

/** 사이트가 접근을 막은 응답. 그 페이지의 글은 찾던 내용이 아니다. */
export const REFUSED_STATUS: ReadonlySet<number> = new Set([401, 403, 429]);

const hostOfDocument = (url: string): string => (/^https?:/.test(url) ? new URL(url).host : '');

export class BrowserSession {
  private page: Page;
  private ownTabs = 0;
  /** 열린 순서의 탭(안에서 잠깐 여는 것은 뺀다). */
  private tabs: Page[] = [];
  private readonly openers = new WeakMap<Page, Page>();
  /** 그 창의 마지막 문서 응답이 접근 거부였는지. 확인 화면이 저절로 넘어가면 다음 응답이 지운다. */
  private readonly refused = new WeakMap<Page, boolean>();
  /** 보던 창이 닫혀 옮겼고 아직 알리지 않았다. */
  private moved = false;
  /** 옮긴 뒤 다시 읽지 않았다. 닫힌 창에서 읽은 ref 는 지금 창의 다른 요소를 가리킬 수 있다. */
  private staleRefs = false;
  private probing: PageProbe | null = null;
  /** 지금 기다리는 자리(고정 이름). 돌아오지 않을 때 로그에 남긴다. */
  waitingAt = 'idle';
  private guardConnection: Guard | null = null;
  private readonly onEmptyFrame: BrowserOptions['onEmptyFrame'];
  private readonly documents: string[] = [];
  /** 문서 응답을 받은 안쪽 프레임의 주소. 로그에 싣지 않는다. */
  private readonly delivered = new Set<string>();
  /** 지금 문서에서 안쪽 프레임을 누르거나 적었다. 그 뒤에는 프레임을 다시 꽂지 않는다(두 번 결제). */
  private actedInFrame = false;
  /** 한도까지 기다려도 안 뜬 프레임과 그때의 `src`. 같은 것은 다시 끝까지 기다리지 않는다. */
  private readonly gaveUp = new WeakMap<Frame, string>();
  /** 빌린 내 탭(명세 08 §6). 피클의 지금 창(`page`)과 따로 두고, 있으면 읽기·누르기·입력·찍기의 대상이다. 닫혀도 다른 창으로 넘어가지 않는다. */
  private mine: Page | null = null;
  private readonly lent = new WeakSet<Page>();
  /** 내 탭을 빌리는 중. 그동안 온 새 화면은 내 탭이다. */
  private lending = 0;
  /** 내 탭을 마지막으로 읽은 주소(쿼리·조각 제외). */
  private mineReadAt: string | null = null;
  private readonly targetIds = new WeakMap<Page, string>();
  private readonly context: BrowserContext;
  /** 비밀 보관 확장(명세 §5·§6·§9). */
  readonly vault: BrowserVault;
  /** 화면을 사용자에게 넘기기(04 §7). */
  readonly takeover: TakeoverScreen;

  private constructor(
    private readonly browser: Browser,
    context: BrowserContext,
    page: Page,
    private readonly opts: { actionTimeoutMs: number; navigationTimeoutMs: number; frameWaitMs: number; askTimeoutMs: number; bareUrls: boolean },
    o: BrowserOptions,
  ) {
    this.page = page;
    this.context = context;
    this.vault = new BrowserVault({
      context,
      page: () => this.current,
      mine: (p) => this.lent.has(p),
      allowHttpHosts: o.allowHttpHosts ?? [],
      guarded: o.guard !== undefined,
      askTimeoutMs: opts.askTimeoutMs,
      awaitFrames: () => this.awaitFrames(Date.now() + opts.frameWaitMs),
      internally: async (fn) => {
        this.ownTabs++;
        try {
          return await fn();
        } finally {
          this.ownTabs--;
        }
      },
    });
    this.takeover = new BrowserTakeover({ context, page: () => this.current, vault: this.vault, askTimeoutMs: opts.askTimeoutMs });
    for (const p of context.pages()) {
      this.vault.track(p);
      this.watchTab(p);
    }
    this.onEmptyFrame = o.onEmptyFrame;
    context.on('request', (r) => {
      // 같은 주소를 다시 여는 중이면 앞의 응답은 이 프레임의 것이 아니다.
      if (r.isNavigationRequest()) this.delivered.delete(r.url());
      // 맨 위 문서가 새로 열리면 처음부터 다시 본다.
      if (r.isNavigationRequest() && r.resourceType() === 'document' && r.method() === 'GET') {
        try {
          if (r.frame() === this.current.mainFrame()) this.actedInFrame = false;
        } catch {
          // 새 탭의 첫 요청에는 프레임이 없다.
        }
      }
    });
    const document = (r: Request, result: string): void => {
      if (!r.isNavigationRequest()) return;
      // 새 탭의 첫 요청·서비스 워커의 요청에는 아직 프레임이 없어 frame() 이 던진다.
      try {
        if (!r.frame().parentFrame()) return;
      } catch {
        return;
      }
      this.documents.push(result);
      if (this.documents.length > 10) this.documents.shift();
    };
    context.on('request', (r) => document(r, 'sent'));
    context.on('response', (r) => {
      document(r.request(), String(r.status()));
      this.noteRefusal(r.request(), r.status());
      if (r.request().isNavigationRequest()) this.delivered.add(r.url());
    });
    context.on('requestfailed', (r) => document(r, withoutUrls(r.failure()?.errorText ?? 'failed')));
    context.on('page', (p) => {
      if (this.ownTabs) return;
      if (this.lending) {
        this.lent.add(p);
        this.vault.track(p);
        return;
      }
      const before = this.page;
      this.page = p;
      this.watchTab(p);
      // 새 탭의 지난 길에는 연 탭의 것이 붙는다. 연 탭을 모르면 직전에 보던 탭으로 본다.
      void p.opener().then(
        (opener) => {
          // 내 탭이 연 창은 내 탭이다: 피클의 지금 창을 바꾸지 않는다.
          if (opener && this.lent.has(opener)) {
            this.lent.add(p);
            this.tabs = this.tabs.filter((t) => t !== p);
            if (this.page === p) this.page = before;
          } else if (opener) this.openers.set(p, opener);
          this.vault.track(p, opener ?? before);
        },
        () => this.vault.track(p, before),
      );
    });
  }

  private noteRefusal(r: Request, status: number): void {
    if (!r.isNavigationRequest()) return;
    try {
      const frame = r.frame();
      if (!frame.parentFrame()) this.refused.set(frame.page(), REFUSED_STATUS.has(status));
    } catch {
      // 새 탭의 첫 요청에는 프레임이 없다.
    }
  }

  private watchTab(p: Page): void {
    this.tabs.push(p);
    p.once('close', () => this.leave(p));
  }

  /** 보던 창이 닫혔으면 연 창(없으면 남은 가장 나중 창)으로 돌아간다. */
  private leave(closed: Page): void {
    this.tabs = this.tabs.filter((p) => p !== closed && !p.isClosed());
    if (this.page !== closed) return;
    const opener = this.openers.get(closed);
    const back = opener && !opener.isClosed() ? opener : this.tabs.at(-1);
    if (!back) return;
    this.page = back;
    this.moved = true;
    this.staleRefs = true;
  }

  /** 닫힘 소식보다 먼저 다음 동작이 온 경우. */
  private leaveIfClosed(): void {
    if (this.page.isClosed()) this.leave(this.page);
  }

  /** 지난 알림 뒤에 보던 창이 닫혀 다른 창으로 옮겼는가. */
  takeTabMoved(): boolean {
    const moved = this.moved;
    this.moved = false;
    return moved;
  }

  private assertFreshRefs(): void {
    this.assertOpen();
    this.leaveIfClosed();
    if (this.staleRefs) throw new BrowserToolError(this.mine ? '이 탭을 browser_read 로 먼저 읽고 누른다' : '보던 창이 닫혔다 — browser_read 로 지금 창을 다시 읽고 누른다');
    if (this.mine && this.mineReadAt !== bare(this.mine.url())) throw new BrowserToolError('화면이 바뀌었어요 — browser_read 로 다시 읽는다');
  }

  private assertOpen(): void {
    if (this.mine?.isClosed()) throw new BrowserToolError('그 탭이 닫혔어요');
  }

  private get current(): Page {
    return this.mine ?? this.page;
  }

  /** 대상이 내 탭인가. */
  get onMine(): boolean {
    return this.mine !== null;
  }

  /** 사용자가 연 탭을 대상으로 삼는다. `attach` 는 그 탭에 붙고 targetId 를 돌려준다. */
  async lend(attach: () => Promise<string>): Promise<void> {
    this.lending++;
    try {
      const page = await this.pageOf(await attach());
      this.lent.add(page);
      this.tabs = this.tabs.filter((t) => t !== page);
      if (page === this.mine) return;
      this.mine = page;
      this.mineReadAt = null;
      this.staleRefs = true;
    } finally {
      this.lending--;
    }
  }

  /** 대상을 피클 창으로 되돌린다. */
  own(): void {
    if (!this.mine) return;
    this.mine = null;
    this.staleRefs = true;
  }

  /** 피클 탭 가운데 하나를 지금 창으로 삼는다. */
  async select(targetId: string): Promise<void> {
    this.own();
    this.page = await this.pageOf(targetId);
    this.staleRefs = true;
  }

  private async targetIdOf(page: Page): Promise<string | undefined> {
    const known = this.targetIds.get(page);
    if (known) return known;
    const cdp = await this.context.newCDPSession(page).catch(() => null);
    if (!cdp) return undefined;
    try {
      const { targetInfo } = await cdp.send('Target.getTargetInfo');
      this.targetIds.set(page, targetInfo.targetId);
      return targetInfo.targetId;
    } finally {
      await cdp.detach().catch(() => {});
    }
  }

  private async pageOf(targetId: string): Promise<Page> {
    const deadline = Date.now() + this.opts.askTimeoutMs;
    for (;;) {
      // 훑는 사이에 오는 것도 놓치지 않게 먼저 기다리기를 건다.
      const next = this.context.waitForEvent('page', { timeout: Math.max(1, deadline - Date.now()) }).catch(() => null);
      for (const page of this.context.pages()) if (!page.isClosed() && (await this.targetIdOf(page)) === targetId) return page;
      if (Date.now() >= deadline) throw new BrowserToolError('그 탭이 답하지 않아요');
      await next;
    }
  }

  /** 누르거나 적는 사이에 창이 스스로 닫히면 실패가 아니다. */
  private async unlessClosed(page: Page, act: () => Promise<void>): Promise<void> {
    try {
      await act();
    } catch (e) {
      if (!page.isClosed()) throw e;
    }
  }

  /** `cdpUrl` 예: `http://127.0.0.1:9222`. */
  static async connect(cdpUrl: string, o: BrowserOptions = {}): Promise<BrowserSession> {
    const opts = { actionTimeoutMs: o.actionTimeoutMs ?? 10_000, navigationTimeoutMs: o.navigationTimeoutMs ?? 30_000, frameWaitMs: o.frameWaitMs ?? 2_000, askTimeoutMs: o.askTimeoutMs ?? 5_000, bareUrls: o.bareUrls ?? false };
    const wait = o.onWait ?? (() => {});
    wait('cdp_connect');
    const mine = o.mine ?? (() => Promise.resolve(true));
    const browser = await connectCdp(cdpUrl, opts.navigationTimeoutMs, o.connectAttemptMs ?? 10_000, mine);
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
      try {
        const blocked = localTargets(o.guard);
        wait('guard');
        // `Fetch` 는 WebSocket 을 멈추지 않는다.
        await context.routeWebSocket(/.*/, async (ws) => {
          if (await blocked(ws.url())) await ws.close();
          else ws.connectToServer();
        });
        session.guardConnection = await startGuard({
          cdpUrl,
          mine,
          blocked,
          capture: o.guard.capture,
          sealWorkerSockets: !!o.guard.deny,
          beforeNavigate: async (url) => {
            if (!session.ownTabs) await session.vault.beforeNavigate(url);
          },
          timeoutMs: opts.navigationTimeoutMs,
        });
      } catch (e) {
        await session.close();
        throw e;
      }
    }
    return session;
  }

  /** 네이버 메일 설정 스크립트(명세 21 §10). 피클 창에서 돈다. */
  setup(urls: NaverSetupUrls): NaverSetup {
    this.own();
    this.leaveIfClosed();
    return naverSetup(() => this.current, urls);
  }

  /** 지금 창을 빈 화면으로 돌린다. */
  async blank(): Promise<void> {
    await this.current.goto('about:blank').catch(() => {});
  }

  /** 코드가 여는 확인(명세 11 §9). */
  get probe(): PageProbe {
    return (this.probing ??= new BrowserProbe({
      page: () => this.current,
      open: async (url) => ({ status: (await this.open(url)).status }),
      redact: (text) => this.vault.redact(text),
      register: (h) => this.vault.register(h),
      lookup: (ref) => this.vault.probedRef(ref),
      navigationTimeoutMs: this.opts.navigationTimeoutMs,
    }));
  }

  /** 연결을 끊는다(브라우저 프로세스는 컨테이너가 내려갈 때 같이 간다). */
  async close(): Promise<void> {
    this.guardConnection?.close();
    await this.browser.close().catch(() => {});
  }

  info = async (): Promise<PageInfo> => {
    this.waitingAt = 'title';
    this.leaveIfClosed();
    const page = this.current;
    const title = await within(this.opts.askTimeoutMs, page.title().catch(() => ''));
    // 묻는 사이에 닫혔으면 돌아간 창을 답한다.
    if (page.isClosed() && this.current !== page) return this.info();
    // 내 탭의 주소는 쿼리·조각을 빼고 싣는다.
    return { url: this.opts.bareUrls || this.lent.has(page) ? bare(page.url()) : page.url(), title: title === TIMED_OUT ? '' : title };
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
    // 여는 것은 늘 피클 창이다. 내 탭의 주소는 바꾸지 않는다.
    this.own();
    this.leaveIfClosed();
    this.staleRefs = false;
    this.waitingAt = 'goto';
    const res = await this.page.goto(u.toString(), { waitUntil: 'domcontentloaded', timeout: this.opts.navigationTimeoutMs });
    return { ...(await this.info()), status: res?.status() ?? null };
  }

  /**
   * 접근성 트리(ref 포함)를 읽는다. `scope` 는 이전 읽기에서 얻은 ref — 그 아래만 읽는다.
   * `pendingFrames` 는 한도까지 문서를 다 받지 못한 채 읽은, 보이는 프레임의 수다.
   */
  async read(scope?: unknown): Promise<PageInfo & { snapshot: string; pendingFrames: number; refused: boolean }> {
    if (scope !== undefined && scope !== null && typeof scope !== 'string') throw new BrowserToolError('scope 는 ref 문자열이어야 한다');
    this.assertOpen();
    this.leaveIfClosed();
    this.staleRefs = false;
    // 결제 창 같은 안쪽 프레임은 맨 위 문서보다 늦게 뜬다(#337).
    this.waitingAt = 'frames';
    let deadline = Date.now() + this.opts.frameWaitMs;
    let pendingFrames = await this.awaitFrames(deadline);
    // 읽는 사이에 칸이 비워져도 가릴 수 있게 값을 먼저 기억해 둔다.
    this.waitingAt = 'redact';
    await this.vault.liveValues();
    this.waitingAt = 'snapshot';
    if (this.mine) this.mineReadAt = bare(this.mine.url());
    const target = scope ? await locateRef(this.current, scope) : this.current;
    const full = (): Promise<string> => target.ariaSnapshot({ mode: 'ai' });
    const take = (): Promise<string> => (pendingFrames ? target.ariaSnapshot({ mode: 'ai', timeout: PENDING_SNAPSHOT_MS }).catch(full) : full());
    let snapshot = await take();
    // 기다린 뒤에도 트리의 프레임이 비어 있을 수 있다(#346). 읽은 것을 보고 내용이 생길 때까지 다시 읽는다.
    let empty = await this.emptyFrames(snapshot);
    let remounted = 0;
    for (let round = 0; ; round++) {
      for (let again = false; empty.waiting.length > 0 && Date.now() < deadline; again = true) {
        this.waitingAt = 'frames';
        // 내용이 있다는데 트리가 비면 헛돌지 않게 다음 프레임 소식을 잠깐 기다린다.
        if (again) await this.current.waitForEvent('framenavigated', { timeout: 100 }).catch(() => {});
        await Promise.race(empty.waiting.map((e) => this.awaitContent(e.frame, deadline)));
        this.waitingAt = 'redact';
        await this.vault.liveValues();
        this.waitingAt = 'snapshot';
        snapshot = await take();
        empty = await this.emptyFrames(snapshot);
      }
      // 새 프레임 대상이 붙자마자 떨어지면 그 프레임은 더 기다려도 돌아오지 않는다(#350). Playwright 가 프레임을
      // 아예 잃었거나, 문서 응답은 받았는데 빈 주소 그대로다. 응답이 없는 프레임(안 뜨는 서버)은 해당하지 않는다.
      // iframe 요소를 새로 꽂으면 처음부터 다시 연다.
      const lost = empty.all.filter((e) => !e.frame || (/^(about:blank)?$/.test(e.frame.url()) && this.delivered.has(e.url)));
      if (lost.length === 0 || round >= REMOUNT_MAX || this.actedInFrame) break;
      await Promise.all(lost.map((e) => e.element.evaluate((el) => (el as unknown as { replaceWith(n: unknown): void; cloneNode(): unknown }).replaceWith((el as unknown as { cloneNode(): unknown }).cloneNode())).catch(() => {})));
      remounted += lost.length;
      deadline = Date.now() + this.opts.frameWaitMs;
      this.waitingAt = 'frames';
      pendingFrames = await this.awaitFrames(deadline);
      this.waitingAt = 'snapshot';
      snapshot = await take();
      empty = await this.emptyFrames(snapshot);
    }
    for (const e of empty.waiting) if (e.frame) this.gaveUp.set(e.frame, e.src);
    pendingFrames = Math.max(pendingFrames, empty.count);
    if ((pendingFrames > 0 || remounted > 0) && this.onEmptyFrame) this.onEmptyFrame(await this.diagnose(pendingFrames, remounted));
    if (this.opts.bareUrls) snapshot = snapshot.replace(SNAPSHOT_URL, (_, head: string, url: string) => head + url.replace(/[?#][^"]*/, ''));
    return { ...(await this.info()), snapshot, pendingFrames, refused: this.refused.get(this.current) ?? false };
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
    return settle(this.current.mainFrame());
  }

  private async diagnose(pending: number, remounted: number): Promise<EmptyFrameReport> {
    const children = this.current.frames().filter((f) => f.parentFrame()).slice(0, 10);
    const frames = await Promise.all(
      children.map(async (f) => {
        const url = f.url();
        const kind = !url || url === 'about:blank' ? 'blank' : url.startsWith('chrome-error:') ? 'error' : /^https?:/.test(url) ? 'normal' : 'other';
        const state = await within(PENDING_SNAPSHOT_MS, f.evaluate<string>(`document.readyState + ' ' + (document.body ? document.body.childElementCount : -1)`).catch((e: Error) => withoutUrls(e.message)));
        return { kind, state: state === TIMED_OUT ? 'no_answer' : state } as const;
      }),
    );
    return { pending, remounted, frames, documents: [...this.documents], guard: this.guardConnection?.stats() ?? null };
  }

  /** 트리에서 빈 채인 프레임 가운데 갈 곳(`src`)이 있는 것. `waiting` 은 아직 더 기다려 볼 것. */
  private async emptyFrames(snapshot: string): Promise<{ count: number; all: EmptyFrame[]; waiting: EmptyFrame[] }> {
    const found = await Promise.all(
      [...snapshot.matchAll(EMPTY_IFRAME)].map(async (m) => {
        const ref = /\[ref=(\w+)\]/.exec(m[2]!)?.[1];
        const element = ref ? await this.current.locator(`aria-ref=${ref}`).elementHandle({ timeout: PENDING_SNAPSHOT_MS }).catch(() => null) : null;
        const src = (await element?.getAttribute('src').catch(() => null)) ?? '';
        if (!element || !src || /^(about|data|javascript|blob):/i.test(src)) return null;
        const url = await element.evaluate((el) => (el as unknown as { src: string }).src).catch(() => '');
        return { frame: await element.contentFrame().catch(() => null), src, url, element };
      }),
    );
    const real = found.filter((x) => x !== null);
    return { count: real.length, all: real, waiting: real.filter((x) => !x.frame || this.gaveUp.get(x.frame) !== x.src) };
  }

  /** 그 프레임에 그릴 것이 생기기를 기다린다. 프레임이 아직 붙지 않았으면 붙기를 기다린다. */
  private async awaitContent(frame: Frame | null, deadline: number): Promise<void> {
    const timeout = Math.max(1, deadline - Date.now());
    if (frame) await frame.waitForFunction(HAS_CONTENT, undefined, { timeout }).catch(() => {});
    else await this.current.waitForEvent('frameattached', { timeout }).catch(() => {});
  }

  /** 화면에 보이는 글. 못 읽으면 빈 문자열. */
  async text(): Promise<string> {
    return this.current.locator('body').innerText().catch(() => '');
  }

  /** 프레임 안의 ref 는 `f1e9` 처럼 프레임 번호로 시작한다. */
  private markActed(ref: unknown): void {
    if (typeof ref === 'string' && ref.startsWith('f')) this.actedInFrame = true;
  }

  /** `pressed` 는 누른 버튼·링크를 접근성 줄 꼴로 적은 것이다(버튼·링크가 아니거나 읽지 못하면 빈 글). */
  async click(ref: unknown, gate?: PressGate): Promise<PageInfo & { pressed: string }> {
    this.assertFreshRefs();
    const page = this.current;
    const target = await locateRef(page, ref);
    // 누르면 사라질 수 있어 먼저 읽는다.
    const pressed = await pressedLine(target);
    const href = page === this.mine ? await windowTarget(target) : null;
    // 누르지 않을 것이 분명한 것부터 거른 뒤에 판정한다.
    if (href === '') await this.openInstead(href);
    const undo = await this.pass(gate, page, target, false);
    if (href !== null) return { ...(await this.openInstead(href)), pressed };
    this.markActed(ref);
    await this.unlessClosed(page, () => target.click()).catch(async (e: unknown) => {
      // 누르기 기록이 없으면 누름은 나가지 않았다(가림·비활성 등).
      if (!String((e as Error).message).includes('performing click action')) await undo?.();
      throw e;
    });
    await this.settle();
    return { ...(await this.info()), pressed };
  }

  /** 요소를 찾은 뒤, 누르기 직전의 판정. */
  private async pass(gate: PressGate | undefined, page: Page, target: ElementHandle | Locator, submit: boolean): Promise<(() => Promise<void>) | undefined> {
    if (!gate) return undefined;
    const held = await gate({ ...(await pressTarget(target, submit)), ...(await pressPage(page)) });
    if (typeof held === 'string') throw new BrowserToolError(held);
    return held ?? undefined;
  }

  async type(ref: unknown, text: unknown, submit?: unknown, gate?: PressGate): Promise<PageInfo> {
    if (typeof text !== 'string') throw new BrowserToolError('text 는 문자열이어야 한다');
    this.assertFreshRefs();
    const page = this.current;
    const el = await resolveRef(page, ref);
    await this.vault.assertTypable(el);
    this.markActed(ref);
    let href: string | null = null;
    await this.unlessClosed(page, async () => {
      // `\n` 은 Enter 다. 글을 넣은 화면을 보고, 보내기 직전에 판정한다.
      const enter = !!submit || text.includes('\n');
      await el.fill(text);
      if (enter) await this.pass(gate, page, el, true);
      if (!submit) return;
      // 새 창으로 보내는 양식은 내 탭에서 누르지 않는다.
      if (page === this.mine) href = await windowTarget(el, true);
      if (href === null) await el.press('Enter');
    });
    if (href !== null) return this.openInstead(href);
    if (submit) await this.settle();
    return this.info();
  }

  /** 사용자에게 보내는 화면 사진. 카드 번호·비밀번호·인증번호 칸은 가린다. */
  async maskedScreenshot(): Promise<Uint8Array> {
    this.assertOpen();
    await this.vault.liveValues();
    return maskedScreenshot(this.current, async (text) => (await this.vault.redact(text)) !== text);
  }

  /** 파일을 받을 곳. `host` 는 칸이 있는 문서, `to` 는 양식을 다른 곳으로 보낼 때의 그곳이다. */
  async uploadTarget(ref: unknown): Promise<{ host: string; to: string | null }> {
    this.assertFreshRefs();
    const el = await resolveRef(this.current, ref);
    const url = (await el.ownerFrame())?.url() ?? '';
    const action = await el.evaluate((e) => (e as unknown as { closest(s: string): { action: string } | null }).closest('form')?.action ?? '');
    const host = hostOfDocument(url);
    const to = action ? hostOfDocument(action) : '';
    return { host, to: to && to !== host ? to : null };
  }

  /** 파일 칸이거나, 누르면 파일 고르기가 뜨는 요소에 파일 하나를 넣는다. */
  async upload(ref: unknown, file: { name: string; mime: string; data: Uint8Array }, gate?: PressGate): Promise<PageInfo> {
    this.assertFreshRefs();
    const page = this.current;
    const el = await resolveRef(page, ref);
    const payload = { name: file.name, mimeType: file.mime, buffer: Buffer.from(file.data) };
    const isFileInput = await el.evaluate((e) => (e as unknown as { type?: string }).type === 'file');
    this.markActed(ref);
    if (isFileInput) await el.setInputFiles(payload);
    else {
      await this.pass(gate, page, el, false);
      const chooser = page.waitForEvent('filechooser', { timeout: this.opts.actionTimeoutMs });
      chooser.catch(() => {});
      await el.click();
      await (await chooser.catch(() => Promise.reject(new BrowserToolError('이 요소는 파일을 고르는 칸이 아니다')))).setFiles(payload);
    }
    await this.settle();
    return this.info();
  }

  /** 요소를 눌러 시작한 내려받기 하나. */
  async download(ref: unknown, o: DownloadOptions, gate?: PressGate): Promise<Downloaded> {
    return download(this.browser, o, () => this.click(ref, gate));
  }

  async screenshot(): Promise<Uint8Array> {
    if (this.vault.blocksScreenshot) throw new BrowserToolError('비밀 값을 다룬 작업에서는 화면 사진을 찍지 않는다 — browser_read 로 읽는다');
    this.assertOpen();
    return this.current.screenshot({ type: 'png' });
  }

  /** 내 탭에서 새 창을 열 누르기: 누르지 않고 그 주소를 피클 창에 연다(문에서 판정한다). */
  private async openInstead(href: string): Promise<PageInfo> {
    if (!href) throw new BrowserToolError('새 창으로 보내는 양식은 누르지 않는다');
    const { url, title } = await this.open(href);
    return { url, title };
  }

  /** 동작이 이동을 일으켰으면 문서가 올라올 때까지만 기다린다(고정 대기 없음). */
  private async settle(): Promise<void> {
    await this.current.waitForLoadState('domcontentloaded', { timeout: this.opts.navigationTimeoutMs }).catch(() => {});
  }
}
