// `PcRuntime` 의 실행 가운데 `browser_*`. 서버 컴퓨터와 같은 도구를 사용자 크롬의 피클 탭에 쓴다.
import type { ComputerFs } from '@pickle/computer';
import { ComputerTools } from '@pickle/computer/tools';
import type { Execute, PcExecution } from '@pickle/pc-protocol/agent';
import { homeArrival, homeGate, type HomeGateOptions } from './homeGate.js';
import { createMyTabs, TAB_TOOLS, type MyTabsOptions } from './myTabs.js';
import type { PickleBrowser } from './pickleBrowser.js';
import type { RelayOptions } from './relay.js';
import type { UserTabs } from './policy/tabs.js';
import type { SiteStore } from './state/agentState.js';

export const STOPPED_ON_PC = 'PC 에서 멈췄어요';
const OPENED_HERE = '새 창으로 여는 것이라 내 탭에서 누르지 않고 그 주소를 피클 창에 열었다.';
const REOPENED = '승인을 받아 그 주소를 새로 열었다. 누르거나 보내던 것은 전해지지 않았을 수 있으니 화면을 읽고 필요하면 다시 한다.';

export interface BrowserExecutor {
  execute: Execute;
  /** 판정이 보는 내 탭의 사실. */
  tabs: UserTabs;
  /** 그 일의 도구(파일·명령 포함)가 시작하거나 끝났다. */
  touch(taskId: string, running: boolean): void;
  /** 내 탭에서 뗀다. 일을 주면 그 일이 붙어 있을 때만. */
  release(taskId?: string): Promise<void>;
  close(): Promise<void>;
}

const NO_FILES: ComputerFs = { exec: async () => ({ exitCode: 1, stdout: '', stderr: '' }), writeFile: async () => {}, readFile: async () => new Uint8Array() };

export function createBrowserExecutor(o: {
  connect: (relay: Pick<RelayOptions, 'gate' | 'arrived' | 'onDetached' | 'onOpened'>) => Promise<PickleBrowser>;
  /** 내 탭 스위치·확장 판·시계. */
  myTabs?: Pick<MyTabsOptions, 'enabled' | 'outdated' | 'timer'>;
  /** 내 탭에 붙어 있는 일을 사용자가 멈췄다. 도구 사이에도 온다. */
  onStopped?: (taskId: string) => void;
  home?: Omit<HomeGateOptions, 'onHeld'>;
  /** 일마다 승인받은 사이트. */
  sites?: SiteStore;
  /** 사용자가 알림 띠에서 「취소」했다. */
  onCanceled?: () => void;
}): BrowserExecutor {
  let browser: Promise<PickleBrowser> | null = null;
  let tools: { taskId: string; tools: ComputerTools } | null = null;
  let held: { url: string; reason: 'local_address' | 'new_site' } | null = null;
  /** 지금 도는 일이 웹도 PC 파일도 읽었다: 허락받지 않은 사이트는 열기 전에 묻는다. */
  let strict = false;
  /** 확장에 새 창의 첫 요청을 모두 막게 했는가. */
  let holdingAll = false;
  /** 사용자가 직접 하는 중이면 주소를 묻지 않는다. 다음 도구가 오면 끝난다. */
  let handsOn = false;
  let pageUrl: string | undefined;
  let stopRunning: (() => void) | null = null;

  const close = async (): Promise<void> => {
    const open = browser;
    browser = null;
    tools = null;
    holdingAll = false;
    mine.forget();
    await (await open?.catch(() => null))?.close();
  };

  const approvedSite = (url: string, reason: 'local_address' | 'new_site'): boolean => !!tools && !!o.sites?.has(tools.taskId, new URL(url).origin, reason);
  // 안쪽 프레임은 말없이 막는다. 물어서 열면 주 화면이 그 주소로 바뀐다.
  const hold = (url: string, reason: 'local_address' | 'new_site', frame: boolean): void => {
    if (!frame) held = { url, reason };
  };
  const guard: HomeGateOptions = {
    ...o.home,
    allowed: (url) => handsOn || !!o.home?.allowed?.(url) || approvedSite(url, 'local_address'),
    onHeld: (url, _reason, frame) => hold(url, 'local_address', frame),
  };
  const home = homeGate(guard);
  const gate = async (request: { url: string; frame?: boolean }): Promise<boolean> => {
    if (!(await home(request))) return false;
    if (!strict || handsOn || !/^https?:/i.test(request.url) || approvedSite(request.url, 'new_site')) return true;
    hold(request.url, 'new_site', !!request.frame);
    return false;
  };
  const arrived = homeArrival(guard);
  const connect = (): Promise<PickleBrowser> =>
    (browser ??= o.connect({ gate, arrived, onDetached, onOpened: (tab, opener) => mine.opened(tab, opener) }).catch((e: unknown) => {
      browser = null;
      throw e;
    }));
  const mine = createMyTabs({ ...o.myTabs, ...(o.sites ? { sites: o.sites } : {}), browser: connect });
  const onDetached = (reason: string, tabId?: number): void => {
    mine.detached(reason, tabId);
    // 확장과 끊겼다. 다음 도구가 새로 붙어야 꺼진 크롬을 띄운다.
    if (reason === 'gone') return void close().catch(() => {});
    if (reason !== 'canceled_by_user') return;
    const held = mine.holder();
    if (held !== null) o.onStopped?.(held);
    stopRunning?.();
    o.onCanceled?.();
  };

  const stopped = (): PcExecution => ({ ok: false, output: { text: STOPPED_ON_PC }, tainted: true });

  return {
    tabs: mine.policy,
    touch: (taskId, running) => mine.touch(taskId, running),
    release: (taskId) => (taskId === undefined ? mine.release() : mine.end(taskId)),
    async execute(call, { signal, approved, approvedFor = [], approvedTargets = [], tainted, pcRead, tabRead }) {
      const stop = new Promise<PcExecution>((resolve) => {
        // 도는 도구를 끊는다. 다음 호출이 다시 붙는다.
        stopRunning = () => {
          resolve(stopped());
          void close().catch(() => {});
        };
      });
      const abort = (): void => stopRunning?.();
      signal.addEventListener('abort', abort, { once: true });
      const run = async (): Promise<PcExecution> => {
        const { session, raise, holdNewTabs } = await connect();
        strict = tainted && !!(pcRead || tabRead);
        if (strict !== holdingAll) {
          await holdNewTabs?.(strict);
          holdingAll = strict;
        }
        handsOn = call.tool === 'browser_takeover';
        if (handsOn) {
          await raise();
          return { ok: true, tainted: true, output: { text: '', ...(pageUrl ? { pageUrl } : {}) } };
        }
        if (tools?.taskId !== call.taskId) tools = { taskId: call.taskId, tools: new ComputerTools({ taskId: call.taskId, browser: session, fs: NO_FILES, outputs: { put: async () => '' } }) };
        held = null;
        // 탭 도구의 승인은 `folder` 가 비어 온다. 다시 열 주소가 아니다.
        const reopen = approved || undefined;
        if (reopen) o.sites?.allow(call.taskId, new URL(reopen).origin, approvedFor);
        if (!reopen && TAB_TOOLS.includes(call.tool)) return mine.run(call, approvedTargets);
        const tool = reopen ? 'browser_open' : call.tool;
        const input = reopen ? { url: reopen } : call.input;
        // 여는 것은 늘 피클 탭이다.
        if (tool === 'browser_open') mine.drop(call.taskId);
        const tab = mine.target(call.taskId);
        // 앞의 일이 보던 내 탭이 이 일의 대상이 되지 않게 한다.
        if (tab === undefined && session.onMine) session.own();
        const bound = tools;
        const act = (): ReturnType<ComputerTools['execute']> => bound.tools.execute(tool, input, { seq: call.seq });
        let note = '';
        const r = tab === undefined ? await act() : await mine.around(call, tab, (raised) => ((note = raised), act()));
        // 내 탭에서 새 창을 여는 것은 피클 탭에 열렸다.
        if (tab !== undefined && !session.onMine && mine.target(call.taskId) === tab) {
          mine.drop(call.taskId);
          note = OPENED_HERE;
        }
        const sawMine = tab !== undefined && r.ok && (tool === 'browser_read' || tool === 'browser_screenshot') && session.onMine;
        // `run` 안에서 바뀐 값이라 좁혀진 타입을 되돌린다.
        const stoppedAt = held as { url: string; reason: 'local_address' | 'new_site' } | null;
        if (stoppedAt) return { ok: false, output: { text: `${stoppedAt.reason === 'new_site' ? '새 사이트' : '집 안 주소'}는 물어야 열 수 있어요: ${stoppedAt.url}` }, tainted: true, held: { folder: stoppedAt.url, reasons: [stoppedAt.reason] } };
        if (r.pageUrl) pageUrl = r.pageUrl;
        return {
          ok: r.ok,
          tainted: true,
          ...(sawMine ? { tabRead: true } : {}),
          output: {
            text: [reopen && call.tool !== 'browser_open' ? REOPENED : '', note, r.text].filter(Boolean).join('\n'),
            label: r.label,
            ...(r.image ? { image: { mime: r.image.mime, data: Buffer.from(r.image.data).toString('base64') } } : {}),
            ...(r.pageUrl ? { pageUrl: r.pageUrl } : {}),
            ...(r.receipts ? { receipts: r.receipts } : {}),
          },
        };
      };
      try {
        if (signal.aborted) return stopped();
        const running = run();
        running.catch(() => {});
        return await Promise.race([running, stop]);
      } finally {
        signal.removeEventListener('abort', abort);
        stopRunning = null;
      }
    },
    close,
  };
}
