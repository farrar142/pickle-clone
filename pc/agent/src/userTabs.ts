// 내 탭의 목록·앞으로·닫기(명세 08 §6). 붙지 않고 `chrome.tabs` 만 쓴다. 크롬의 tabId 는 밖으로 내보내지 않는다.
import type { ExtensionLink } from './relay.js';

/** 확장이 알려 주는 탭 하나. */
export interface ChromeTab {
  tabId: number;
  windowId: number;
  index: number;
  active: boolean;
  discarded: boolean;
  /** 피클이 연 탭. */
  pickle: boolean;
  title: string;
  url: string;
}

export interface TabInfo {
  title: string;
  url: string;
  frames: string[];
  pickle: boolean;
  discarded: boolean;
}

export interface UserTab {
  /** PC 프로그램이 매긴 번호. */
  tab: number;
  window: number;
  /** 창 안 순서(1부터). */
  order: number;
  front: boolean;
  pickle: boolean;
  /** 메모리 절약으로 잠든 탭. */
  asleep: boolean;
  /** 읽기·누르기·입력을 할 수 있다. */
  usable: boolean;
  title: string;
  /** 출처와 경로. 웹 주소가 아니면 없다. */
  url?: string;
}

export const LIST_LIMIT = 200;
export const CLOSE_LIMIT = 100;
const TITLE_CHARS = 80;
const URL_CHARS = 200;
const HIDDEN = '…';

const cut = (text: string, max: number): string => {
  const chars = [...text.replace(/[\s\p{Cc}]+/gu, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};

/** 열쇠·세션 값처럼 생긴 경로 조각. 낱말을 이은 주소 이름은 남긴다. */
const looksRandom = (segment: string): boolean =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(segment) ||
  segment.split(/[-_.~=+:]/).some((part) => /^[A-Za-z0-9]{32,}$/.test(part) || /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9]{16,}$/.test(part)) ||
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z0-9_\-.~=+]{24,}$/.test(segment);

const decoded = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/** 쿼리·조각·계정을 뺀 출처와 경로. 웹 주소가 아니면 없다(`file:` 의 경로를 싣지 않는다). */
export function shownUrl(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const { protocol, origin, pathname } = new URL(url);
  if (protocol !== 'http:' && protocol !== 'https:') return undefined;
  const path = pathname.split('/').map((s) => (looksRandom(decoded(s)) ? HIDDEN : decoded(s))).join('/');
  return cut(`${origin}${path}`, URL_CHARS);
}

const unescaped = (text: string): string => text.replace(/(%[0-9a-f]{2})+/gi, decoded);

/** 제목 없는 화면은 크롬이 주소를 제목으로 준다. 그때는 주소처럼 가린다. */
function shownTitle(title: string, url: string): string {
  if (!URL.canParse(url)) return title;
  const { pathname, search, hash } = new URL(url);
  const text = unescaped(title);
  const hidden = pathname.split('/').some((s) => looksRandom(decoded(s))) ? [pathname] : [];
  const isAddress = [search, hash, ...hidden].some((part) => part.length > 1 && text.includes(unescaped(part)));
  return isAddress ? (shownUrl(url) ?? '') : title;
}

/** 다시 붙어도 앞의 번호가 다른 탭을 가리키지 않게 프로그램에 하나다. */
let next = 0;

/** 크롬이 디버거를 붙이지 않는 웹 화면(웹 스토어). */
export const STORE = /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)([/?#]|$)/;

export function createUserTabs(link: Pick<ExtensionLink, 'request'>) {
  const numbers = new Map<number, number>();
  const tabIds = new Map<number, number>();

  const number = (tabId: number): number => {
    let n = numbers.get(tabId);
    if (n === undefined) {
      numbers.set(tabId, (n = ++next));
      tabIds.set(n, tabId);
    }
    return n;
  };
  const tabIdOf = (tab: number): number => {
    const tabId = tabIds.get(tab);
    if (tabId === undefined) throw new Error('그 탭이 닫혔어요');
    return tabId;
  };

  return {
    /** 크롬이 다시 켜지면 tabId 가 다시 쓰인다. 번호는 다시 쓰지 않는다. */
    reset(): void {
      numbers.clear();
      tabIds.clear();
    },
    tabIdOf,
    number,
    /** 탭 하나의 지금 사실. 닫혔으면 null. */
    async info(tab: number): Promise<TabInfo | null> {
      const tabId = tabIds.get(tab);
      if (tabId === undefined) return null;
      const found = ((await link.request('tabInfo', { tabId })) as { tab: TabInfo | null }).tab;
      return found && { ...found, title: shownTitle(found.title, found.url) };
    },
    /** 누르기·찍기 전에 가려진 탭을 그 창 안에서 올린다. 올렸으면 true. */
    async surface(tab: number): Promise<boolean> {
      return ((await link.request('surfaceTab', { tabId: tabIdOf(tab) })) as { raised: boolean }).raised;
    },
    async list(query?: string): Promise<{ tabs: UserTab[]; more: number }> {
      const { tabs } = (await link.request('listTabs', {})) as { tabs: ChromeTab[] };
      const windows = [...new Set(tabs.map((t) => t.windowId))];
      const needle = query?.trim().toLowerCase();
      const found = tabs
        .map((t) => {
          const url = shownUrl(t.url);
          return { t, url, title: cut(shownTitle(t.title, t.url), TITLE_CHARS) };
        })
        // 보여 주는 것에서만 찾는다. 가린 것을 찾기로 알아낼 수 없게.
        .filter(({ url, title }) => !needle || title.toLowerCase().includes(needle) || url?.toLowerCase().includes(needle));
      return {
        tabs: found.slice(0, LIST_LIMIT).map(({ t, url, title }) => ({
          tab: number(t.tabId),
          window: windows.indexOf(t.windowId) + 1,
          order: t.index + 1,
          front: t.active,
          pickle: t.pickle,
          asleep: t.discarded,
          usable: url !== undefined && !STORE.test(t.url),
          title,
          ...(url === undefined ? {} : { url }),
        })),
        more: Math.max(0, found.length - LIST_LIMIT),
      };
    },
    async show(tab: number): Promise<void> {
      await link.request('showTab', { tabId: tabIdOf(tab) });
    },
    /** 닫은 번호와 이미 없는 번호를 나눠 돌려준다. */
    async close(tabs: number[]): Promise<{ closed: number[]; gone: number[] }> {
      if (tabs.length > CLOSE_LIMIT) throw new Error(`한 번에 ${CLOSE_LIMIT}개까지 닫아요`);
      const asked = [...new Set(tabs)];
      const known = asked.filter((n) => tabIds.has(n));
      const { closed } = (await link.request('closeTabs', { tabIds: known.map(tabIdOf) })) as { closed: number[] };
      const done = known.filter((n) => closed.includes(tabIds.get(n)!));
      return { closed: done, gone: asked.filter((n) => !done.includes(n)) };
    },
  };
}

export type ChromeTabs = ReturnType<typeof createUserTabs>;
