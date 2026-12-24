import { describe, expect, it } from 'vitest';
import { CLOSE_LIMIT, createUserTabs, LIST_LIMIT, shownUrl, type ChromeTab } from '../src/userTabs.js';

const tab = (tabId: number, o: Partial<ChromeTab> = {}): ChromeTab => ({
  tabId, windowId: 10, index: 0, active: false, discarded: false, pickle: false, title: `글 ${tabId}`, url: `https://a.example.test/${tabId}`, ...o,
});

const chromeWith = (tabs: ChromeTab[]) => {
  const asked: Array<[string, unknown]> = [];
  return {
    asked,
    link: {
      async request(op: string, args: Record<string, unknown>) {
        asked.push([op, args]);
        if (op === 'listTabs') return { tabs };
        if (op === 'closeTabs') return { closed: args.tabIds };
        return {};
      },
    },
  };
};

describe('내 탭 목록', () => {
  it.each([
    ['https://user:pw@a.example.test/search?q=secret#frag', 'https://a.example.test/search'],
    ['https://a.example.test/reset/3f9c2a7b1d8e4f60a5c2/step', 'https://a.example.test/reset/…/step'],
    ['https://a.example.test/d/00000000-0000-0000-0000-000000000000', 'https://a.example.test/d/…'],
    ['https://a.example.test/s/FAKEfakeFAKE-fake_0000FAKEfake', 'https://a.example.test/s/…'],
    ['https://a.example.test/blog/how-to-cook-kimchi-stew-2026', 'https://a.example.test/blog/how-to-cook-kimchi-stew-2026'],
    [`https://a.example.test/${encodeURIComponent('김치찌개 끓이기')}`, 'https://a.example.test/김치찌개 끓이기'],
    ['file:///home/someone/secret.txt', undefined],
    ['chrome://settings/', undefined],
    ['data:text/html,hello', undefined],
  ])('%s', (url, shown) => {
    expect(shownUrl(url)).toBe(shown);
  });

  it('tabId 를 내보내지 않고 번호를 매기며, 제목을 자르고, 다룰 수 없는 화면을 가른다', async () => {
    const { link } = chromeWith([
      tab(901, { title: '가'.repeat(100), active: true }),
      tab(902, { windowId: 11, index: 2, url: 'chrome://settings/', pickle: true }),
      tab(903, { url: 'https://chromewebstore.google.com/detail/x', discarded: true }),
    ]);
    const { tabs, more } = await createUserTabs(link).list();
    expect(more).toBe(0);
    expect(tabs.map((t) => [t.tab, t.window, t.order, t.front, t.usable])).toEqual([[1, 1, 1, true, true], [2, 2, 3, false, false], [3, 1, 1, false, false]]);
    expect(tabs[0]!.title).toHaveLength(80);
    expect(tabs[1]).not.toHaveProperty('url');
    expect(tabs.some((t) => 'tabId' in t)).toBe(false);
  });

  it('보여 주는 글에서만 찾고, 한도를 넘는 것은 수만 알린다', async () => {
    const tabs = createUserTabs(chromeWith([tab(1, { url: 'https://a.example.test/?token=needle' }), tab(2, { title: 'Needle 모음' })]).link);
    expect((await tabs.list('needle')).tabs.map((t) => t.title)).toEqual(['Needle 모음']);
    const many = createUserTabs(chromeWith(Array.from({ length: LIST_LIMIT + 3 }, (_, i) => tab(i))).link);
    expect(await many.list()).toMatchObject({ more: 3 });
  });

  it('번호로만 닫고, 모르는 번호는 없는 탭으로 돌려준다. 다시 켜지면 번호는 무효다', async () => {
    const chrome = chromeWith([tab(901), tab(902)]);
    const tabs = createUserTabs(chrome.link);
    await tabs.list();
    expect(await tabs.close([2, 2, 99])).toEqual({ closed: [2], gone: [99] });
    expect(chrome.asked.at(-1)).toEqual(['closeTabs', { tabIds: [902] }]);
    await expect(tabs.close(Array.from({ length: CLOSE_LIMIT + 1 }, (_, i) => i))).rejects.toThrow('까지');
    tabs.reset();
    await expect(tabs.show(1)).rejects.toThrow('닫혔어요');
    expect((await tabs.list()).tabs.map((t) => t.tab)).toEqual([3, 4]);
  });
});
