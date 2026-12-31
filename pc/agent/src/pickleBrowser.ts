import { BrowserSession, type BrowserOptions } from '@pickle/computer/browser';
import type { Bridge } from './bridge.js';
import { startRelay, type RelayOptions } from './relay.js';
import { createUserTabs, type ChromeTabs } from './userTabs.js';

/** 크롬을 연 뒤 확장이 붙기를 기다리는 한도. */
export const EXTENSION_WAIT_MS = 20_000;

export interface PickleBrowser {
  session: BrowserSession;
  /** 피클 창을 앞으로 올린다. */
  raise(): Promise<void>;
  /** 새 창의 첫 요청을 모두 막고 문에 묻는다. 끄면 집 안 꼴의 주소만 막는다. */
  holdNewTabs?(all: boolean): Promise<void>;
  /** 내 탭 빌리고 돌려주기(§6). 빌린 탭은 `session` 의 새 화면으로 들어온다. */
  borrow?(tabId: number, task: string): Promise<string>;
  release?(): Promise<void>;
  /** 붙어 있는 탭의 targetId. */
  targetOf?(tabId: number): string | undefined;
  /** 빌린 탭의 문서 요청을 멈춰 보기 시작하고 끝낸다. */
  watch?(tabId: number, on: boolean): Promise<void>;
  /** 도구가 내 탭에서 도는 동안 그 탭이 연 새 탭을 따라간다. */
  acting?(on: boolean): Promise<void>;
  /** 내 탭 목록·앞으로·닫기(§6). */
  tabs?: ChromeTabs;
  close(): Promise<void>;
}

/** 크롬이 켜져 있으면 이 안에 확장이 붙는다. 넘으면 꺼진 것으로 보고 띄운다. */
export const LAUNCH_AFTER_MS = 3_000;

/** 확장이 붙기를 기다려 중계를 열고, 서버 컴퓨터와 같은 `BrowserSession` 을 붙인다. */
export async function connectPickleBrowser(
  bridge: Bridge,
  o: { timeoutMs?: number; launch?: () => void; launchAfterMs?: number; relay?: Omit<RelayOptions, 'userAgent'>; browser?: BrowserOptions; log?: (line: string) => void } = {},
): Promise<PickleBrowser> {
  const timeoutMs = o.timeoutMs ?? EXTENSION_WAIT_MS;
  const afterMs = o.launch ? (o.launchAfterMs ?? LAUNCH_AFTER_MS) : timeoutMs;
  const { userAgent } = await bridge.connected(afterMs).catch((e: unknown) => {
    if (!o.launch) throw e;
    o.log?.('확장이 없어 크롬을 띄운다');
    o.launch();
    return bridge.connected(timeoutMs);
  });
  const tabs = createUserTabs(bridge.link);
  const onDetached = (reason: string, tabId?: number): void => {
    // 확장과 끊기면 크롬이 다시 켜졌을 수 있다.
    if (reason === 'gone') tabs.reset();
    o.relay?.onDetached?.(reason, tabId);
  };
  const relay = await startRelay(bridge.link, { ...o.relay, userAgent, onDetached });
  try {
    o.log?.('중계를 열었다');
    const session = await BrowserSession.connect(relay.url, o.browser);
    o.log?.('브라우저에 붙었다');
    return {
      session,
      async raise() {
        await bridge.link.request('raise', {});
      },
      async holdNewTabs(all) {
        await bridge.link.request('holdAll', { value: all });
      },
      borrow: (tabId, task) => relay.borrow(tabId, task),
      release: () => relay.release(),
      targetOf: (tabId) => relay.targetOf(tabId),
      watch: (tabId, on) => relay.watch(tabId, on),
      async acting(on) {
        await bridge.link.request('acting', { value: on });
      },
      tabs,
      async close() {
        await session.close();
        await relay.close();
      },
    };
  } catch (e) {
    await relay.close();
    throw e;
  }
}
