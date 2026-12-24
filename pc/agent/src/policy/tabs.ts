// 사용자가 열어 둔 크롬 탭의 판정(명세 08 §6 「내 탭」·§8). 탭의 사실은 중계·확장이 끼워 넣는다.
import type { AskReason, PcTab } from '@pickle/pc-protocol';
import { PC_LIMITS } from '@pickle/pc-protocol';
import type { SiteStore } from '../state/agentState.js';

/** 탭 하나의 지금 사실. 주소 전체는 PC 밖으로 내보내지 않는다. */
export interface TabFacts {
  /** PC 프로그램이 매긴 번호. */
  tab: number;
  title: string;
  url: string;
  /** 화면 안 프레임의 주소. */
  frames: readonly string[];
  /** 피클이 연 탭. */
  pickle: boolean;
  /** 읽기·누르기·입력을 할 수 없는 화면(`chrome:`·`file:`·웹 스토어 등). 닫기·앞으로는 된다. */
  unusable: boolean;
  /** 다룰 수 없는 까닭(없으면 화면 종류 때문). */
  why?: string;
  /** 도구가 도는 동안 이 번호의 내 탭이 연 탭이다. 승인을 물려받는다. */
  from?: number;
}

export interface UserTabs {
  /** 확장 팝업의 「내 탭 다루기」. */
  enabled(): boolean;
  find(tab: number): Promise<TabFacts | null>;
  /** 이 일의 대상이 내 탭이면 그 사실, 그 탭이 닫혔으면 'gone', 대상이 피클 탭이면 null. */
  current(taskId: string): Promise<TabFacts | 'gone' | null>;
}

/** 경로의 긴 무작위 조각: 암호 링크처럼 그것만으로 열 수 있는 값일 수 있다. */
const RANDOM = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{16,}|\d{16,}|(?=[\w.~=-]*\d)(?=[\w.~=-]*[a-z])(?=[\w.~=-]*[A-Z])[\w.~=-]{16,}|(?=[^-_.]*\d)(?=[^-_.]*[a-zA-Z])[^-_.]{20,})$/;

/** 앞에서 `max` 자. 반쪽 글자는 앱이 서명할 글로 바꾸지 못하므로 남기지 않는다. */
const cut = (text: string, max: number): string => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '').replace(/\p{Surrogate}/gu, '�');

/** 목록·카드에 싣는 주소: 출처와 경로. 쿼리·조각·계정은 없고, 파일·`data:` 는 비운다. */
export function tabAddress(url: string): string {
  if (!URL.canParse(url)) return '';
  const { protocol, host, pathname } = new URL(url);
  if (!host) return '';
  const path = pathname.split('/').map((part) => (RANDOM.test(part) ? '…' : part)).join('/');
  return cut(`${protocol}//${host}${path}`, PC_LIMITS.tabUrl);
}

/** 카드에 보이고 서명에 담는 모양. */
export const tabTarget = ({ tab, title, url }: TabFacts): PcTab => ({ tab, title: cut(title, PC_LIMITS.tabTitle), url: tabAddress(url) });

const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : '');

/** 일마다 받은 탭 승인. 탭 번호가 PC 프로그램이 켜진 동안만 뜻이 있어 메모리에 둔다. */
export interface TabApprovals {
  /** 「매번」의 붙기를 이 탭·이 출처에 받았는가. 같은 호스트의 `http`→`https` 는 같은 것이다. */
  attached(taskId: string, tab: number, url: string): boolean;
  /** 집 안 주소를 이 사이트에 받았는가. */
  home(taskId: string, url: string): boolean;
  remember(taskId: string, targets: readonly PcTab[], reasons: readonly AskReason[]): void;
  /** 내 탭이 연 탭은 연 탭의 「매번」 승인을 처음 한 번 그 출처로 물려받는다. */
  inherit(taskId: string, from: number, tab: number, url: string): void;
}

export function createTabApprovals(sites: SiteStore): TabApprovals {
  const attached = new Set<string>();
  const key = (taskId: string, tab: number, origin: string): string => `${taskId} ${tab} ${origin}`;
  const inherited = new Set<string>();
  return {
    inherit: (taskId, from, tab, url) => {
      const child = `${taskId} ${tab}`;
      if (inherited.has(child) || ![...attached].some((k) => k.startsWith(`${taskId} ${from} `))) return;
      inherited.add(child);
      attached.add(key(taskId, tab, originOf(url)));
    },
    attached: (taskId, tab, url) => {
      const origin = originOf(url);
      return attached.has(key(taskId, tab, origin)) || attached.has(key(taskId, tab, origin.replace(/^https:/, 'http:')));
    },
    home: (taskId, url) => sites.has(taskId, originOf(url), 'local_address'),
    remember: (taskId, targets, reasons) => {
      for (const { tab, url } of targets) {
        if (reasons.includes('use_tab')) attached.add(key(taskId, tab, originOf(url)));
        if (reasons.includes('local_address')) sites.allow(taskId, originOf(url), ['local_address']);
      }
    },
  };
}
