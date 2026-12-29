// 직접 조작 동안의 브라우저 쪽 일(04 §7): 카드 칸 비우기, 화면의 출처, 입력한 값 모으기.
import type { BrowserContext, CDPSession, Frame, Page } from 'playwright-core';
import { LIVE_UNKNOWN_HOST } from '@pickle/protocol/live';
import { PageStalledError } from './errors.js';
import { registrableDomain } from './site.js';
import { TIMED_OUT, within } from './within.js';

/** 작업 컴퓨터의 화면을 사용자에게 넘기는 쪽. 가짜는 `testing.ts` 의 `FakeTakeoverScreen`. */
export interface TakeoverScreen {
  /** 앞에 있는 창의 커밋된 문서의 호스트(punycode). http(s) 가 아니거나 알 수 없으면 `''`. */
  frontHost(): string;
  /** 카드 번호·CVC 칸을 비우고 입력값을 모으기 시작한다. 비우지 못하면 던진다(넘기지 않는다). */
  start(o: { onHost(host: string): void }): Promise<TakeoverRun>;
}

export interface TakeoverRun {
  /**
   * 모은 값을 가리기에 더하고 화면 사진을 막고 앞의 창 하나만 남긴다.
   * 값을 읽지 못하면 던진다: 부르는 쪽은 그 화면에서 이어 가지 않는다.
   */
  finish(): Promise<void>;
}

export interface TakeoverScreenOptions {
  context: BrowserContext;
  page: () => Page;
  askTimeoutMs: number;
  vault: {
    clearCardFields(): Promise<void>;
    addTyped(value: string, domains: string[]): void;
    blockScreenshot(): void;
  };
}

export function hostOfPage(url: string): string {
  if (!/^https?:/.test(url) || !URL.canParse(url)) return LIVE_UNKNOWN_HOST;
  return new URL(url).host;
}

const BINDING = '__pickleTyped';
const WORLD = 'pickle_takeover';
const FLUSH = 'pickle-takeover-flush';

/** 칸의 값을 읽는 함수. 격리된 실행 환경에서 돈다. */
const READ = `const read = (el) => {
  if (el instanceof HTMLInputElement) return ['button','submit','reset','checkbox','radio','image','range','color','file','hidden'].includes(el.type) ? '' : el.value;
  if (el instanceof HTMLTextAreaElement) return el.value;
  return el && el.isContentEditable ? el.innerText.trim() : '';
};`;

/**
 * 사용자가 친 값을 보낸다. 글자마다가 아니라 칸을 떠나거나 제출·누르기·Enter·문서를 떠날 때 지금 값을 보낸다:
 * 치는 중의 앞 토막까지 가리면 글이 통째로 가려진다. `isTrusted` 만 받아 페이지가 지어낸 사건은 버린다.
 */
const WATCHER = `(() => {
  ${READ}
  const pending = new Map();
  const flush = () => {
    const values = [];
    for (const [el, typed] of pending) values.push(typed, read(el));
    pending.clear();
    const sent = values.filter(Boolean);
    if (sent.length) self.${BINDING}?.(JSON.stringify(sent));
  };
  addEventListener('input', (e) => {
    if (!e.isTrusted) return;
    const el = e.composedPath()[0];
    const value = read(el);
    if (value) pending.set(el, value);
  }, true);
  for (const type of ['change', 'blur', 'submit', 'pointerdown', 'pagehide']) addEventListener(type, flush, true);
  addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Tab') flush(); }, true);
  addEventListener('${FLUSH}', flush, true);
})()`;

/** 문서의 모든 칸(열린 shadow root 안까지)의 값과, 서버가 채워 둔 그대로인지. 그 전에 아직 안 보낸 값을 보내게 한다. */
const SWEEP = `(() => {
  ${READ}
  dispatchEvent(new Event('${FLUSH}'));
  const out = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if (!el.matches('input, textarea, [contenteditable]')) continue;
      const value = read(el);
      if (value) out.push({ value, preset: value === el.defaultValue });
    }
  };
  walk(document);
  return { values: out, host: location.hostname };
})()`;

/**
 * 읽는 사이에 그 문서가 바뀌었거나 프레임이 다른 프로세스로 옮겨 갔다는 거절. 페이지가 멈춘 것이 아니다.
 * 없어진 문서에는 읽을 것이 없고(친 값은 칸을 떠날 때 왔다), 옮겨 간 프레임은 따로 붙는다.
 */
const DOCUMENT_GONE = /No frame for given id|Cannot find context with specified id|Execution context was destroyed|Inspected target navigated or closed/;

interface Swept {
  values: Array<{ value: string; preset: boolean }>;
  host: string;
}

export class BrowserTakeover implements TakeoverScreen {
  constructor(private readonly o: TakeoverScreenOptions) {}

  frontHost(): string {
    return hostOfPage(this.o.page().url());
  }

  /** 열리는 중인 창은 `context.pages()` 에 아직 없다. */
  private async closeOpening(front: Page): Promise<void> {
    const cdp = await this.o.context.newCDPSession(front);
    try {
      const done = await within(
        this.o.askTimeoutMs,
        (async () => {
          const mine = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
          const { targetInfos } = await cdp.send('Target.getTargets');
          const rest = targetInfos.filter((t) => t.type === 'page' && t.targetId !== mine);
          // 그 사이에 스스로 닫힌 창은 없어도 된다.
          await Promise.all(rest.map(({ targetId }) => cdp.send('Target.closeTarget', { targetId }).catch(() => {})));
        })(),
      );
      if (done === TIMED_OUT) throw new PageStalledError('takeover_values');
    } finally {
      await cdp.detach().catch(() => {});
    }
  }

  async start({ onHost }: { onHost(host: string): void }): Promise<TakeoverRun> {
    await this.o.vault.clearCardFields();
    const { context } = this.o;
    /** 값 → 그 값을 본 문서들의 등록 도메인. */
    const typed = new Map<string, Set<string>>();
    /** 거쳐 간 맨 위 문서의 등록 도메인. 제출한 짧은 값이 다음 화면에 다시 보일 수 있다. */
    const tops = new Set<string>();
    const sessions = new Map<Page | Frame, CDPSession>();
    const attaching = new Set<Promise<void>>();
    const baseline = new Set<string>();

    const domainOf = (host: string): string[] => (host ? [registrableDomain(host)] : []);
    const remember = (value: string, host: string): void => {
      if (baseline.has(value)) return;
      const domains = typed.get(value) ?? new Set<string>();
      for (const d of [...domainOf(host), ...tops]) domains.add(d);
      typed.set(value, domains);
      // 끝맺지 못해도 가려지게 받는 대로 더한다.
      this.o.vault.addTyped(value, [...domains]);
    };

    let last = this.frontHost();
    const visited = (): void => {
      const url = this.o.page().url();
      for (const d of domainOf(/^https?:/.test(url) ? new URL(url).hostname : '')) tops.add(d);
      const host = hostOfPage(url);
      if (host !== last) onHost((last = host));
    };

    /** 문서를 가진 대상(탭, 다른 프로세스의 프레임)마다 붙는다. 같은 프로세스의 프레임은 탭이 맡는다. */
    const attach = (target: Page | Frame): Promise<void> => {
      if (sessions.has(target)) return Promise.resolve();
      const job = (async () => {
        const cdp = await context.newCDPSession(target).catch(() => null);
        if (!cdp) return;
        sessions.set(target, cdp);
        // 프레임이 같은 프로세스로 돌아오면 세션만 닫힌다. 지워야 다시 옮겨 갈 때 새로 붙는다.
        cdp.on('close', () => {
          if (sessions.get(target) === cdp) sessions.delete(target);
        });
        cdp.on('Runtime.bindingCalled', (e: { name: string; payload: string }) => {
          if (e.name !== BINDING) return;
          const host = 'url' in target && URL.canParse(target.url()) ? new URL(target.url()).hostname : '';
          for (const value of JSON.parse(e.payload) as string[]) remember(value, host);
        });
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Runtime.addBinding', { name: BINDING, executionContextName: WORLD });
        await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCHER, worldName: WORLD, runImmediately: true });
      })().catch(() => {});
      attaching.add(job);
      return job.finally(() => attaching.delete(job));
    };

    /** 붙은 대상들의 모든 문서를 읽는다. 읽지 못하면 던진다. */
    const sweep = async (take: (v: { value: string; preset: boolean }, host: string) => void): Promise<void> => {
      await Promise.all(
        [...sessions].map(async ([target, cdp]) => {
          const read = async (): Promise<void> => {
            const { frameTree } = await cdp.send('Page.getFrameTree');
            const walk = async (node: typeof frameTree): Promise<void> => {
              try {
                const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: node.frame.id, worldName: 'pickle_sweep' });
                const { result } = await cdp.send('Runtime.evaluate', { expression: SWEEP, contextId: executionContextId, returnByValue: true });
                const swept = result.value as Swept;
                for (const v of swept.values) take(v, swept.host);
              } catch (e) {
                if (!DOCUMENT_GONE.test(String(e))) throw e;
                return;
              }
              for (const child of node.childFrames ?? []) await walk(child);
            };
            await walk(frameTree);
          };
          // 그 사이에 닫힌 탭·사라진 프레임·닫힌 세션에는 읽을 것이 없다.
          const gone = (): boolean => sessions.get(target) !== cdp || ('isClosed' in target ? target.isClosed() : target.isDetached());
          const done = await within(
            this.o.askTimeoutMs,
            read().then(
              () => true,
              () => gone(),
            ),
          );
          if (done === TIMED_OUT || (!done && !gone())) throw new PageStalledError('takeover_values');
        }),
      );
    };

    const watched = new Map<Page, () => void>();
    const watch = (page: Page): Promise<unknown> => {
      const onFrame = (frame: Frame): void => {
        if (frame !== page.mainFrame()) void attach(frame);
        visited();
      };
      page.on('framenavigated', onFrame);
      page.on('close', visited);
      watched.set(page, () => {
        page.off('framenavigated', onFrame);
        page.off('close', visited);
      });
      return Promise.all([attach(page), ...page.frames().filter((f) => f !== page.mainFrame()).map(attach)]);
    };
    const onPage = (page: Page): void => {
      void watch(page);
      visited();
    };
    const release = async (): Promise<void> => {
      context.off('page', onPage);
      for (const off of watched.values()) off();
      await Promise.all([...sessions.values()].map((s) => s.detach().catch(() => {})));
    };

    context.on('page', onPage);
    try {
      await Promise.all(context.pages().map(watch));
      visited();
      // 넘기기 전부터 있던 값은 모델이 이미 아는 것이라 가리지 않는다.
      await sweep((v) => baseline.add(v.value));
    } catch (e) {
      await release();
      throw e;
    }

    return {
      finish: async () => {
        this.o.vault.blockScreenshot();
        try {
          await Promise.all(attaching);
          await sweep((v, host) => {
            if (!v.preset) remember(v.value, host);
          });
          // 문서를 떠나며 보낸 값이 아직 오는 중일 수 있다: 같은 연결의 왕복 하나가 그 뒤에 온다.
          await Promise.all([...sessions.values()].map((s) => within(this.o.askTimeoutMs, s.send('Runtime.evaluate', { expression: '0' }).catch(() => {}))));
          for (const [value, domains] of typed) this.o.vault.addTyped(value, [...domains, ...tops]);
          const front = this.o.page();
          await Promise.all(context.pages().filter((p) => p !== front).map((p) => p.close()));
          await this.closeOpening(front);
          await front.bringToFront();
        } finally {
          await release();
        }
      },
    };
  }
}
