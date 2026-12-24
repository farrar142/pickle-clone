// 확장(chrome.debugger) 위에 브라우저 CDP 끝점을 흉내 낸다. Playwright 의 connectOverCDP 가 여기에 붙는다.
// chrome.debugger 에는 브라우저 대상이 없어 Target·Browser 몇 가지는 여기서 답하고, 탭 명령은 허용 목록만 넘긴다.
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Arrival } from './homeGate.js';

export interface TargetInfo {
  targetId: string;
  type: string;
  title: string;
  url: string;
}

export type ExtensionEvent =
  /** `borrowed`: 사용자가 연 탭을 빌렸다. */
  | { type: 'tab'; tabId: number; openerTabId?: number; targetInfo: TargetInfo; borrowed?: boolean }
  | { type: 'detached'; tabId: number; reason: string }
  /** 크롬이 떼어 냈고 확장이 다시 붙는 중 / 다시 붙었다. */
  | { type: 'reattaching'; tabId: number }
  | { type: 'reattached'; tabId: number }
  | { type: 'event'; tabId: number; sessionId?: string; method: string; params: Record<string, unknown> }
  /** 새 탭이 집 안 꼴의 주소를 열려 해 크롬이 막아 뒀다. */
  | { type: 'popupHeld'; tabId: number; url: string }
  | { type: 'log'; text: string }
  | { type: 'gone' };

export interface ExtensionLink {
  request(op: 'createTab' | 'closeTab' | 'borrow' | 'release' | 'listTabs' | 'tabInfo' | 'showTab' | 'closeTabs' | 'surfaceTab' | 'acting' | 'send' | 'resume' | 'status' | 'raise' | 'holdAll' | 'uninstall', args: Record<string, unknown>): Promise<unknown>;
  onEvent(listener: (e: ExtensionEvent) => void): void;
}

/**
 * 탭에 보낼 수 있는 CDP 명령. 여기 없으면 거절한다: 쿠키·저장소·권한(`Network.getCookies`, `Page.getCookies`,
 * `Storage.*`, `Browser.grantPermissions` …), 파일 올리기(`DOM.setFileInputFiles`), 다른 대상을 다루는 `Target.*`.
 */
const TAB_METHODS = new Set(
  [
    'Accessibility.getFullAXTree',
    'DOM.describeNode DOM.enable DOM.focus DOM.getBoxModel DOM.getContentQuads DOM.getDocument DOM.getFrameOwner DOM.resolveNode DOM.scrollIntoViewIfNeeded',
    'Emulation.clearDeviceMetricsOverride Emulation.setDefaultBackgroundColorOverride Emulation.setDeviceMetricsOverride Emulation.setEmulatedMedia Emulation.setFocusEmulationEnabled Emulation.setScrollbarsHidden',
    'Input.dispatchDragEvent Input.dispatchKeyEvent Input.dispatchMouseEvent Input.dispatchTouchEvent Input.insertText',
    'Log.enable Network.enable Network.setCacheDisabled',
    'Page.addScriptToEvaluateOnNewDocument Page.bringToFront Page.captureScreenshot Page.createIsolatedWorld Page.enable Page.getFrameTree Page.getLayoutMetrics Page.getNavigationHistory Page.handleJavaScriptDialog Page.navigate Page.navigateToHistoryEntry Page.reload Page.removeScriptToEvaluateOnNewDocument Page.setFontFamilies Page.setInterceptFileChooserDialog Page.setLifecycleEventsEnabled Page.stopLoading',
    'Runtime.addBinding Runtime.callFunctionOn Runtime.enable Runtime.evaluate Runtime.getProperties Runtime.releaseObject Runtime.releaseObjectGroup Runtime.removeBinding Runtime.runIfWaitingForDebugger',
    'Target.setAutoAttach',
  ].flatMap((line) => line.split(' ')),
);

/** 다시 붙은 디버거에 그대로 되풀이해 상태를 되살리는 명령. */
const SETUP_METHODS = new Set(
  'DOM.enable Emulation.setDefaultBackgroundColorOverride Emulation.setDeviceMetricsOverride Emulation.setEmulatedMedia Emulation.setFocusEmulationEnabled Emulation.setScrollbarsHidden Log.enable Network.enable Network.setCacheDisabled Page.addScriptToEvaluateOnNewDocument Page.createIsolatedWorld Page.enable Page.setFontFamilies Page.setInterceptFileChooserDialog Page.setLifecycleEventsEnabled Runtime.addBinding Runtime.enable Target.setAutoAttach'.split(' '),
);

/**
 * 빌린 탭에는 크롬에 넘기지 않고 된 것으로 답하는 명령(명세 08 §6 「망가뜨리지 않는 것」): 화면 크기·모양, 파일 고르기 가로채기,
 * 캐시 끄기, 글꼴, 앞으로 올리기. 거절하면 Playwright 가 그 탭에 붙지 못한다.
 */
const NOT_ON_BORROWED = /^(Emulation\.|Page\.setInterceptFileChooserDialog$|Page\.setFontFamilies$|Page\.bringToFront$|Network\.setCacheDisabled$)/;

/** 열 수 있는 주소. `file:`·`chrome:`·확장 화면은 거절한다. */
const openable = (url: unknown): boolean => typeof url === 'string' && /^(https?:|about:blank$)/i.test(url);

class Rejected extends Error {}

interface Tab {
  tabId: number;
  sessionId: string;
  info: TargetInfo;
  openerId?: string;
  setup: Array<{ method: string; params: Record<string, unknown> }>;
  /** 문서 요청을 멈춰 보게 만든 뒤에 풀린다. */
  ready: Promise<unknown>;
  announced?: boolean;
  /** 빌린 내 탭: 문서 요청을 늘 멈춰 보지 않고, 화면을 비우거나 닫지 않는다. */
  borrowed?: boolean;
  /** 지금 도는 입력 명령의 수. 그동안 뜬 페이지의 창만 Playwright 에 알린다. */
  acting: number;
  /** 다시 붙는 동안 새 명령은 여기서 기다린다. */
  restored?: { done: Promise<void>; resolve(): void };
}

interface Command {
  id: number;
  sessionId?: string;
  method: string;
  params?: Record<string, unknown>;
}

/** 탭 하나의 CDP 세션이 가리키는 곳. `child` 는 다른 출처 프레임·worker 의 세션이다. */
type Route = { kind: 'browser' } | { kind: 'tab'; tab: Tab; child?: string };

const CONTEXT_ID = 'pickle-context';

export interface Relay {
  /** `connectOverCDP` 에 넘기는 주소. 경로의 토큰이 열쇠다. */
  url: string;
  /** 사용자가 연 탭을 빌려 붙는다. 그 탭의 targetId 를 돌려준다. `task` 는 사용자가 멈춘 일을 가르는 데 쓴다. */
  borrow(tabId: number, task: string): Promise<string>;
  /** 빌린 탭을 모두 뗀다. */
  release(): Promise<void>;
  /** 붙어 있는 탭(피클 탭·빌린 탭)의 targetId. */
  targetOf(tabId: number): string | undefined;
  /** 빌린 탭의 문서 요청을 멈춰 보기 시작하고 끝낸다. 내 탭은 누르기·입력이 도는 동안만 본다. */
  watch(tabId: number, on: boolean): Promise<void>;
  close(): Promise<void>;
}

export interface RelayOptions {
  userAgent: string;
  /** 거절한 명령 이름(값은 싣지 않는다). */
  onRejected?: (method: string) => void;
  /**
   * 문서 요청(주 화면·프레임, 리다이렉트마다)을 보내기 직전. false 나 오류면 보내지 않는다.
   * 새 탭·팝업의 첫 요청은 붙기 전에 나간다: 집 안 꼴의 주소만(`holdAll` 이면 모두) 확장이 막아 두고 여기에 묻는다(이름을 풀어야 아는 것은 지나간다).
   */
  gate?: (request: { url: string; method: string; tabId: number; frame?: boolean }) => boolean | Promise<boolean>;
  /** 문서의 답이 온 뒤. false 면 그 화면(프레임)을 비운다. */
  arrived?: (arrival: Arrival) => boolean;
  /** 확장이 탭에서 떨어졌다. 사용자가 알림 띠에서 「취소」하면 `canceled_by_user`. */
  onDetached?: (reason: string, tabId?: number) => void;
  /** 빌린 탭이 새 탭을 열었다. 그것도 빌린 탭이다. */
  onOpened?: (tabId: number, openerTabId: number) => void;
}

export async function startRelay(link: ExtensionLink, o: RelayOptions): Promise<Relay> {
  const token = randomBytes(32).toString('base64url');
  const tabs = new Map<number, Tab>();
  const sessions = new Map<string, Route>();
  let client: WebSocket | null = null;
  let autoAttach = false;
  let seq = 0;

  const send = (message: object): void => client?.send(JSON.stringify(message));

  const targetInfo = (tab: Tab): object => ({ ...tab.info, type: 'page', attached: true, canAccessOpener: false, browserContextId: CONTEXT_ID, ...(tab.openerId ? { openerId: tab.openerId } : {}) });

  // 문서만 멈춘다. 이미지·스크립트·`fetch` 는 보지 않는다.
  const guard = async (tabId: number, sessionId?: string): Promise<unknown> =>
    o.gate && link.request('send', { tabId, sessionId, method: 'Fetch.enable', params: { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] } });

  const allowed = async (request: { url: string; method: string; tabId: number; frame?: boolean }): Promise<boolean> => {
    try {
      return await o.gate!(request);
    } catch (e) {
      console.error((e as Error).message);
      return false;
    }
  };

  const popupHeld = async (tabId: number, url: string): Promise<void> => {
    await tabs.get(tabId)?.ready;
    if (o.gate && (await allowed({ url, method: 'GET', tabId }))) await link.request('send', { tabId, method: 'Page.navigate', params: { url } });
    else await link.request('closeTab', { tabId });
  };

  const paused = async (tabId: number, sessionId: string | undefined, params: Record<string, unknown>): Promise<void> => {
    const { requestId, request, frameId } = params as { requestId: string; request: { url: string; method: string }; frameId?: string };
    const go = await allowed({ url: request.url, method: request.method, tabId, frame: frameId !== tabs.get(tabId)?.info.targetId });
    // 'Aborted' 는 오류 화면 없이 있던 화면에 남긴다.
    const [method, extra] = go ? ['Fetch.continueRequest', {}] : ['Fetch.failRequest', { errorReason: 'Aborted' }];
    await link.request('send', { tabId, sessionId, method, params: { requestId, ...extra } }).catch(() => {});
  };

  const release = async (): Promise<void> => {
    if ([...tabs.values()].some((t) => t.borrowed)) await link.request('release', {});
  };

  const inspect = (tab: Tab, sessionId: string | undefined, params: Record<string, unknown>): void => {
    const { type, frameId, response } = params as { type?: string; frameId?: string; response?: { url: string; remoteIPAddress?: string; remotePort?: number } };
    if (!o.arrived || type !== 'Document' || !response) return;
    const frame = frameId !== tab.info.targetId;
    if (o.arrived({ url: response.url, address: response.remoteIPAddress, port: response.remotePort, frame })) return;
    // 내 탭은 비우거나 닫지 않고 뗀다.
    if (tab.borrowed) return void release().catch(() => {});
    void link.request('send', { tabId: tab.tabId, sessionId, method: 'Page.navigate', params: { url: 'about:blank', ...(frame ? { frameId } : {}) } }).catch(() => {});
  };

  const announce = (tab: Tab): void => {
    if (tab.announced) return;
    tab.announced = true;
    send({ method: 'Target.attachedToTarget', params: { sessionId: tab.sessionId, targetInfo: targetInfo(tab), waitingForDebugger: false } });
  };

  const forget = (tabId: number): void => {
    const tab = tabs.get(tabId);
    if (!tab) return;
    tabs.delete(tabId);
    tab.restored?.resolve();
    for (const [id, route] of sessions) if (route.kind === 'tab' && route.tab === tab) sessions.delete(id);
    send({ method: 'Target.detachedFromTarget', params: { sessionId: tab.sessionId, targetId: tab.info.targetId } });
  };

  const restore = async (tab: Tab): Promise<void> => {
    // 다른 프로세스의 프레임 세션과 실행 문맥은 떨어질 때 사라졌다.
    for (const [id, route] of sessions) {
      if (route.kind !== 'tab' || route.tab !== tab || !route.child) continue;
      sessions.delete(id);
      send({ sessionId: tab.sessionId, method: 'Target.detachedFromTarget', params: { sessionId: id } });
    }
    send({ sessionId: tab.sessionId, method: 'Runtime.executionContextsCleared', params: {} });
    // 문서 요청을 다시 멈춰 보지 못하면 이 탭에는 명령을 보내지 않는다.
    await guard(tab.tabId).catch(() => tab.setup.splice(0) && link.request('closeTab', { tabId: tab.tabId }));
    for (const { method, params } of tab.setup) await link.request('send', { tabId: tab.tabId, method, params }).catch(() => {});
    tab.restored?.resolve();
    tab.restored = undefined;
  };

  link.onEvent((e) => {
    if (e.type === 'tab') {
      if (tabs.has(e.tabId)) return;
      const tab: Tab = { tabId: e.tabId, sessionId: `pickle-tab-${++seq}`, info: e.targetInfo, setup: [], acting: 0, borrowed: e.borrowed, ready: Promise.resolve(), openerId: e.openerTabId === undefined ? undefined : tabs.get(e.openerTabId)?.info.targetId };
      tabs.set(e.tabId, tab);
      sessions.set(tab.sessionId, { kind: 'tab', tab });
      // 멈춰 보지 못하는 탭은 쓰지 않는다.
      if (e.borrowed && e.openerTabId !== undefined && tabs.get(e.openerTabId)?.borrowed) o.onOpened?.(e.tabId, e.openerTabId);
      tab.ready = (tab.borrowed ? Promise.resolve() : guard(e.tabId)).then(
        () => autoAttach && tabs.get(e.tabId) === tab && announce(tab),
        () => link.request('closeTab', { tabId: e.tabId }).catch(() => {}),
      );
    } else if (e.type === 'detached') {
      forget(e.tabId);
      o.onDetached?.(e.reason, e.tabId);
    } else if (e.type === 'popupHeld') {
      void popupHeld(e.tabId, e.url).catch(() => {});
    } else if (e.type === 'log') {
      console.error(e.text);
    } else if (e.type === 'reattaching') {
      const tab = tabs.get(e.tabId);
      if (!tab || tab.restored) return;
      let resolve!: () => void;
      tab.restored = { done: new Promise<void>((r) => (resolve = r)), resolve };
      o.onDetached?.('reattaching');
    } else if (e.type === 'reattached') {
      const tab = tabs.get(e.tabId);
      if (tab) void restore(tab);
    } else if (e.type === 'gone') {
      for (const tabId of [...tabs.keys()]) forget(tabId);
      o.onDetached?.('gone');
    } else if (e.type === 'event') {
      const tab = tabs.get(e.tabId);
      if (!tab) return;
      if (e.method === 'Fetch.requestPaused') return void paused(tab.tabId, e.sessionId, e.params);
      // 사용자가 띄운 확인·입력 창은 알리지 않는다. 알리면 Playwright 가 닫는다.
      if (tab.borrowed && e.method === 'Page.javascriptDialogOpening' && !tab.acting) return;
      if (e.method === 'Network.responseReceived') inspect(tab, e.sessionId, e.params);
      const forward = () => send({ sessionId: e.sessionId ?? tab.sessionId, method: e.method, params: e.params });
      const child = e.params.sessionId;
      if (e.method === 'Target.detachedFromTarget' && typeof child === 'string') sessions.delete(child);
      if (e.method !== 'Target.attachedToTarget' || typeof child !== 'string') return forward();
      sessions.set(child, { kind: 'tab', tab, child });
      if (tab.borrowed) return forward();
      // 다른 프로세스의 프레임은 Playwright 가 풀어 주기 전에(멈춰 있는 동안) 켠다. worker 에는 `Fetch` 가 없다.
      void guard(tab.tabId, child).catch(() => {}).then(forward);
    }
  });

  const tabOf = (targetId: unknown): Tab => {
    const tab = [...tabs.values()].find((t) => t.info.targetId === targetId);
    if (!tab) throw new Rejected('피클 탭이 아니다');
    return tab;
  };

  const closeTarget = async (targetId: unknown): Promise<object> => {
    await link.request('closeTab', { tabId: tabOf(targetId).tabId });
    return { success: true };
  };

  const browserCommand = async (c: Command): Promise<object> => {
    const p = c.params ?? {};
    switch (c.method) {
      case 'Browser.getVersion':
        return { protocolVersion: '1.3', product: /(?:Headless)?Chrome\/[\d.]+/.exec(o.userAgent)?.[0] ?? 'Chrome/0', userAgent: o.userAgent, revision: '', jsVersion: '' };
      // 내려받는 곳은 바꾸지 않는다.
      case 'Browser.setDownloadBehavior':
        return {};
      case 'Target.setAutoAttach':
        if (!c.sessionId && !autoAttach) {
          // 이미 있는 탭은 답보다 먼저 알려야 Playwright 가 화면으로 센다.
          await Promise.all([...tabs.values()].map((t) => t.ready));
          autoAttach = true;
          for (const tab of tabs.values()) announce(tab);
        }
        return {};
      case 'Target.getTargetInfo':
        if (p.targetId !== undefined) return { targetInfo: targetInfo(tabOf(p.targetId)) };
        return { targetInfo: { targetId: 'pickle-browser', type: 'browser', title: '', url: '', attached: true, canAccessOpener: false } };
      case 'Target.createTarget': {
        if (!openable(p.url)) throw new Rejected('http·https 주소만 열 수 있다');
        const { tabId } = (await link.request('createTab', {})) as { tabId: number };
        const tab = tabs.get(tabId);
        if (!tab) throw new Error('연 탭에 붙지 못했다');
        await tab.ready;
        if (!tabs.has(tabId)) throw new Error('연 탭에 붙지 못했다');
        if (p.url !== 'about:blank') await link.request('send', { tabId, method: 'Page.navigate', params: { url: p.url } });
        return { targetId: tab.info.targetId };
      }
      case 'Target.closeTarget':
        return closeTarget(p.targetId);
      case 'Target.attachToBrowserTarget': {
        const sessionId = `pickle-browser-${++seq}`;
        sessions.set(sessionId, { kind: 'browser' });
        return { sessionId };
      }
      case 'Target.attachToTarget': {
        const tab = tabOf(p.targetId);
        // 같은 탭의 둘째 세션. 이벤트는 첫 세션에만 간다.
        const sessionId = `pickle-alias-${++seq}`;
        sessions.set(sessionId, { kind: 'tab', tab });
        return { sessionId };
      }
      case 'Target.detachFromTarget':
        sessions.delete(String(p.sessionId));
        return {};
      default:
        throw new Rejected(`거절한 명령: ${c.method}`);
    }
  };

  const tabCommand = async (c: Command, route: Extract<Route, { kind: 'tab' }>): Promise<unknown> => {
    const { tab, child } = route;
    const p = c.params ?? {};
    if (c.method === 'Target.getTargetInfo' && !child && (p.targetId === undefined || p.targetId === tab.info.targetId)) return { targetInfo: targetInfo(tab) };
    if (c.method === 'Target.closeTarget') return closeTarget(p.targetId);
    if (c.method === 'Target.detachFromTarget' && sessions.has(String(p.sessionId)) && c.sessionId !== p.sessionId && String(p.sessionId).startsWith('pickle-alias-')) {
      sessions.delete(String(p.sessionId));
      return {};
    }
    if (!TAB_METHODS.has(c.method)) throw new Rejected(`거절한 명령: ${c.method}`);
    if (c.method === 'Page.navigate' && !openable(p.url)) throw new Rejected('http·https 주소만 열 수 있다');
    await tab.restored?.done;
    if (tab.borrowed && NOT_ON_BORROWED.test(c.method)) return {};
    if (!child && SETUP_METHODS.has(c.method)) tab.setup.push({ method: c.method, params: p });
    const request = () => link.request('send', { tabId: tab.tabId, sessionId: child, method: c.method, params: p });
    if (!c.method.startsWith('Input.')) return request();
    tab.acting++;
    try {
      return await request();
    } finally {
      tab.acting--;
    }
  };

  const handle = async (c: Command): Promise<void> => {
    try {
      const route = c.sessionId ? sessions.get(c.sessionId) : ({ kind: 'browser' } as const);
      // 떨어진 프레임의 세션으로 늦게 온 명령은 거절 목록에 넣지 않는다.
      if (!route) throw new Error('없는 세션');
      const result = route.kind === 'browser' ? await browserCommand(c) : await tabCommand(c, route);
      send({ id: c.id, sessionId: c.sessionId, result });
    } catch (e) {
      if (e instanceof Rejected) o.onRejected?.(c.method);
      send({ id: c.id, sessionId: c.sessionId, error: { code: -32000, message: (e as Error).message } });
    }
  };

  const server = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    maxPayload: 16 * 1024 * 1024,
    // 브라우저 안의 웹페이지는 Origin 을 늘 붙인다. 토큰이 있어도 받지 않는다.
    verifyClient: ({ req }, done) => done(req.url === `/${token}` && req.headers.origin === undefined, 403),
  });
  server.on('connection', (ws) => {
    if (client) return ws.close(1013);
    client = ws;
    ws.on('message', (data) => void handle(JSON.parse(String(data)) as Command));
    ws.on('close', () => {
      client = null;
      autoAttach = false;
      for (const tab of tabs.values()) tab.announced = false;
      for (const [id, route] of sessions) if (route.kind === 'browser' || id.startsWith('pickle-alias-')) sessions.delete(id);
    });
  });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  // 확장이 앞서 쓰던 탭을 알려 온다. 새 창 막기는 요청을 멈춰 볼 때만.
  await link.request('resume', { hold: !!o.gate });

  return {
    async borrow(tabId, task) {
      await link.request('borrow', { tabId, task });
      const tab = tabs.get(tabId);
      if (!tab) throw new Error('그 탭에 붙지 못했다');
      await tab.ready;
      return tab.info.targetId;
    },
    release,
    targetOf: (tabId) => tabs.get(tabId)?.info.targetId,
    async watch(tabId, on) {
      if (!tabs.get(tabId)?.borrowed) return;
      if (on) await guard(tabId);
      else await link.request('send', { tabId, method: 'Fetch.disable', params: {} });
    },
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/${token}`,
    async close() {
      // 중계가 닫히면 내 탭에 붙어 있지 않는다. 확장과 끊겼으면 확장이 스스로 뗀다.
      await release().catch(() => {});
      for (const ws of server.clients) ws.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
