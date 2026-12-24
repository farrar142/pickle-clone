// 일의 내 탭 대상(명세 08 §6 「내 탭」·「붙고 떼기」): 어느 일이 어느 탭을 보는지, 붙고 떼기, 목록·앞으로·닫기.
import type { PcCall, PcTab } from '@pickle/pc-protocol';
import type { PcExecution } from '@pickle/pc-protocol/agent';
import type { PickleBrowser } from './pickleBrowser.js';
import { tabAddress, type TabFacts, type UserTabs } from './policy/tabs.js';
import type { SiteStore } from './state/agentState.js';
import { STORE, type ChromeTabs, type UserTab } from './userTabs.js';

/** 그 일의 도구가 이만큼 없으면 PC 가 스스로 뗀다. 서버 말에 기대지 않는다. */
export const TAB_IDLE_MS = 2 * 60_000;
/** 누르기·입력 때 문서 요청을 멈춰 보는 것은 길어야 이만큼이다. */
export const WATCH_LIMIT_MS = 10_000;

const OFF = '이 PC 에서 「내 탭 다루기」를 꺼 두었어요.';
const CLOSED = '그 탭이 닫혔어요.';
const OTHER_EXTENSION = '이 탭은 다른 확장 때문에 다룰 수 없어요.';
export const OUTDATED_EXTENSION = '크롬을 완전히 껐다 켜야 내 탭을 다룰 수 있어요.';
const RAISED = '(가려져 있던 탭을 그 창 안에서 올렸다)';

export const TAB_TOOLS: readonly string[] = ['browser_tabs', 'browser_use_tab', 'browser_show_tab', 'browser_close_tabs'];

export interface MyTabsOptions {
  browser: () => Promise<PickleBrowser>;
  /** 확장의 「내 탭 다루기」. */
  enabled?: () => boolean;
  /** 크롬이 옛 확장을 돌리고 있다. */
  outdated?: () => boolean;
  sites?: SiteStore;
  /** `ms` 뒤에 한 번. 돌려주는 것은 취소. */
  timer?: (fn: () => void, ms: number) => () => void;
}

const later = (fn: () => void, ms: number): (() => void) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
};

/** 탭 도구의 결과: 제목·주소만 봤다(새로 읽은 것이 아니다). */
const seen = (text: string, extra: Partial<PcExecution['output']> = {}, ok = true): PcExecution => ({ ok, tainted: true, read: false, output: { text, ...extra } });

const line = (t: UserTab): string => {
  const notes = [t.front ? '앞' : '', t.pickle ? '피클 탭' : '', t.asleep ? '잠든 탭' : '', t.usable ? '' : '다룰 수 없음'].filter(Boolean);
  return `${t.tab}. [창 ${t.window} · ${t.order}번째${notes.length ? ` · ${notes.join(' · ')}` : ''}] ${t.title || '(제목 없음)'}${t.url ? ` — ${t.url}` : ''}`;
};

export function createMyTabs(o: MyTabsOptions) {
  const enabled = o.enabled ?? (() => true);
  const timer = o.timer ?? later;
  /** 일마다의 내 탭 대상(PC 가 매긴 번호). 없으면 대상은 피클 탭이다. */
  const target = new Map<string, number>();
  /** 내 탭 → 그 탭을 연 내 탭. */
  const openedBy = new Map<number, number>();
  /** 일이 처음 붙은 탭(`일 번호`). */
  const attached = new Set<string>();
  /** 다른 확장 때문에 크롬이 떼어 낸 탭. */
  const broken = new Set<number>();
  /** 지금 내 탭에 붙어 있는 일. */
  let holder: string | null = null;
  let idle: (() => void) | null = null;
  let chrome: PickleBrowser | null = null;

  const connected = async (): Promise<{ browser: PickleBrowser; tabs: ChromeTabs }> => {
    if (o.outdated?.()) throw new Error(OUTDATED_EXTENSION);
    const browser = await o.browser();
    // 다시 붙었으면 앞의 연결에서 빌린 것은 없다.
    if (chrome !== browser) [chrome, holder] = [browser, null];
    return { browser, tabs: browser.tabs! };
  };

  const release = async (): Promise<void> => {
    idle?.();
    idle = null;
    if (holder === null) return;
    holder = null;
    await chrome?.release?.().catch(() => {});
  };

  const find = async (tab: number): Promise<TabFacts | null> => {
    const info = await (await connected()).tabs.info(tab);
    if (!info) return null;
    const from = openedBy.get(tab);
    return {
      tab,
      title: info.title,
      url: info.url,
      frames: info.frames,
      pickle: info.pickle,
      unusable: broken.has(tab) || !/^https?:/i.test(info.url) || STORE.test(info.url),
      ...(broken.has(tab) ? { why: OTHER_EXTENSION } : {}),
      ...(from === undefined ? {} : { from }),
    };
  };

  /** 그 일의 대상인 내 탭에 붙어 있게 한다. */
  const attach = async (taskId: string, tab: number): Promise<{ note: string }> => {
    const { browser, tabs } = await connected();
    if (holder !== null && holder !== taskId) await release();
    const facts = await tabs.info(tab);
    if (!facts) throw new Error(CLOSED);
    // 잠든 탭은 그 창 안에서 올려야 다시 불린다.
    const note = facts.discarded && (await tabs.surface(tab)) ? RAISED : '';
    holder = taskId;
    await browser.session.lend(() => browser.borrow!(tabs.tabIdOf(tab), taskId));
    // 처음 붙을 때 열려 있는 화면과 그 프레임의 사이트만 이 일의 새 사이트가 아니다. 내 탭이 연 탭은 치지 않는다.
    if (openedBy.has(tab) || attached.has(`${taskId} ${tab}`)) return { note };
    attached.add(`${taskId} ${tab}`);
    for (const url of [facts.url, ...facts.frames]) if (/^https?:/i.test(url)) o.sites?.allow(taskId, new URL(url).origin, []);
    return { note };
  };

  const policy: UserTabs = {
    enabled,
    find,
    async current(taskId) {
      const tab = target.get(taskId);
      if (tab === undefined) return null;
      // 꺼져 있으면 묻지 않는다. 판정은 `enabled` 를 보고 거절한다.
      if (!enabled()) return 'gone';
      return (await find(tab)) ?? 'gone';
    },
  };

  /** 목록·붙기·앞으로·닫기. `approved` 는 폰이 서명한 탭. */
  async function run(call: PcCall, approved: readonly PcTab[]): Promise<PcExecution> {
    if (!enabled()) return seen(OFF, {}, false);
    const { browser, tabs } = await connected();
    const input = call.input as { query?: string; tab?: number; tabs?: { tab: number }[] };

    if (call.tool === 'browser_tabs') {
      const { tabs: found, more } = await tabs.list(input.query);
      const body = found.length ? found.map(line).join('\n') : '찾는 탭이 없어요.';
      return seen(more ? `${body}\n…그 밖에 ${more}개. query 로 좁혀 다시 찾는다.` : body, { label: '열어 둔 탭 목록을 봤어요' });
    }

    if (call.tool === 'browser_close_tabs') {
      const asked = [...new Set(input.tabs!.map((t) => t.tab))];
      const closing: number[] = [];
      const moved: number[] = [];
      const gone: number[] = [];
      for (const tab of asked) {
        const facts = await find(tab);
        const signed = approved.find((t) => t.tab === tab);
        if (!facts) gone.push(tab);
        // 승인한 뒤 다른 곳으로 간 탭은 닫지 않는다(쿼리·조각은 보지 않는다).
        else if (signed ? signed.url === tabAddress(facts.url) : facts.pickle) closing.push(tab);
        else moved.push(tab);
      }
      const { closed, gone: missed } = closing.length ? await tabs.close(closing) : { closed: [], gone: [] };
      for (const tab of closed) if (target.get(call.taskId) === tab) target.delete(call.taskId);
      const lost = [...gone, ...missed];
      const notes = [
        `탭 ${closed.length}개를 닫았어요.`,
        moved.length ? `다른 곳으로 가서 닫지 않은 탭: ${moved.join(', ')}` : '',
        lost.length ? `이미 없는 탭: ${lost.join(', ')}` : '',
      ];
      return seen(notes.filter(Boolean).join('\n'), { closed: closed.length, label: `탭 ${closed.length}개를 닫았어요` });
    }

    const tab = Number(input.tab);
    if (call.tool === 'browser_show_tab') {
      await tabs.show(tab);
      return seen('그 탭을 앞으로 가져왔어요.', { label: '탭을 앞으로 가져왔어요' });
    }

    const facts = await find(tab);
    if (!facts) return seen(CLOSED, {}, false);
    if (facts.unusable) return seen(facts.why ?? '이 화면은 읽거나 누를 수 없어요.', {}, false);
    let note = '';
    if (facts.pickle) {
      target.delete(call.taskId);
      await browser.session.select(browser.targetOf!(tabs.tabIdOf(tab))!);
    } else {
      ({ note } = await attach(call.taskId, tab));
      target.set(call.taskId, tab);
    }
    const url = tabAddress(facts.url);
    return seen(`이 탭을 읽고 누를 대상으로 삼았다: ${facts.title || '(제목 없음)'} — ${url}${note ? `\n${note}` : ''}`, { label: '열어 둔 탭에 붙었어요', pageUrl: url });
  }

  return {
    policy,
    run,
    release,
    target: (taskId: string) => target.get(taskId),
    /** 대상을 피클 탭으로 되돌린다. */
    drop: (taskId: string) => void target.delete(taskId),
    holder: () => holder,

    /**
     * 내 탭이 대상인 일의 읽기·누르기·입력·찍기를 감싼다. 떨어졌으면 다시 붙고, 가려진 탭은 올린다.
     * 누르기·입력이 도는 동안만 문서 요청을 멈춰 본다.
     */
    async around<T>(call: PcCall, tab: number, act: (note: string) => Promise<T>): Promise<T> {
      if (!enabled()) throw new Error(OFF);
      let { note } = await attach(call.taskId, tab);
      const { browser, tabs } = await connected();
      const input = call.tool === 'browser_click' || call.tool === 'browser_type';
      if ((input || call.tool === 'browser_screenshot') && (await tabs.surface(tab))) note = RAISED;
      if (!input) return act(note);
      const tabId = tabs.tabIdOf(tab);
      let watching = true;
      const stop = async (): Promise<void> => {
        if (!watching) return;
        watching = false;
        await browser.watch?.(tabId, false).catch(() => {});
      };
      await browser.watch?.(tabId, true);
      const limit = timer(() => void stop(), WATCH_LIMIT_MS);
      try {
        await browser.acting?.(true);
        return await act(note);
      } finally {
        limit();
        await browser.acting?.(false).catch(() => {});
        await stop();
      }
    },

    /** 그 일의 도구가 시작하거나 끝났다. */
    touch(taskId: string, running: boolean): void {
      if (holder !== taskId) return;
      idle?.();
      idle = running ? null : timer(() => void release(), TAB_IDLE_MS);
    },

    /** 서버가 그 일을 풀어 주라고 했다. */
    async end(taskId: string): Promise<void> {
      if (holder === taskId) await release();
    },

    detached(reason: string, tabId?: number): void {
      if (reason === 'other_extension' && tabId !== undefined && chrome?.tabs) broken.add(chrome.tabs.number(tabId));
    },
    opened(tabId: number, openerTabId: number): void {
      if (!chrome?.tabs || holder === null) return;
      const tab = chrome.tabs.number(tabId);
      openedBy.set(tab, chrome.tabs.number(openerTabId));
      target.set(holder, tab);
    },
    /** 연결을 닫았다: 붙어 있는 것이 없다. */
    forget(): void {
      idle?.();
      idle = null;
      holder = null;
      chrome = null;
    },
  };
}
