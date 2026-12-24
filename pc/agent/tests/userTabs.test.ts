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
    ['file:///tmp/secret.txt', undefined],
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
    const first = tabs[0]!.tab;
    expect(tabs.map((t) => [t.tab - first, t.window, t.order, t.front, t.usable])).toEqual([[0, 1, 1, true, true], [1, 2, 3, false, false], [2, 1, 1, false, false]]);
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
    const [first, second] = (await tabs.list()).tabs.map((t) => t.tab);
    expect(await tabs.close([second!, second!, 0])).toEqual({ closed: [second], gone: [0] });
    expect(chrome.asked.at(-1)).toEqual(['closeTabs', { tabIds: [902] }]);
    await expect(tabs.close(Array.from({ length: CLOSE_LIMIT + 1 }, (_, i) => i))).rejects.toThrow('까지');
    tabs.reset();
    await expect(tabs.show(first!)).rejects.toThrow('닫혔어요');
    const [again] = (await tabs.list()).tabs;
    expect(again!.tab).toBeGreaterThan(second!);
  });

  it('다시 붙어 새로 만든 목록도 앞의 번호를 다시 쓰지 않는다', async () => {
    const before = await createUserTabs(chromeWith([tab(901), tab(902)]).link).list();
    const again = createUserTabs(chromeWith([tab(903)]).link);
    const after = await again.list();
    expect(before.tabs.map((t) => t.tab)).not.toContain(after.tabs[0]!.tab);
    expect(await again.info(before.tabs[0]!.tab)).toBeNull();
  });

  it.each([
    ['a.example.test/reset?token=hunter2', 'https://a.example.test/reset?token=hunter2'],
    ['https://a.example.test/reset?token=hunter2', 'https://a.example.test/reset?token=hunter2'],
    ['a.example.test/cb#access_token=hunter2', 'https://www.a.example.test/cb#access_token=hunter2'],
    ['한글.example/x?token=hunter2', 'https://xn--bj0bj06e.example/x?token=hunter2'],
  ])('제목 없는 화면의 제목(주소)에 쿼리·조각을 싣지 않는다: %s', async (title, url) => {
    const link = {
      async request(op: string) {
        return op === 'listTabs' ? { tabs: [tab(1, { title, url })] } : { tab: { title, url, frames: [], pickle: false, discarded: false } };
      },
    };
    const tabs = createUserTabs(link);
    const [listed] = (await tabs.list()).tabs;
    expect(listed!.title).not.toContain('hunter2');
    expect((await tabs.info(listed!.tab))!.title).not.toContain('hunter2');
  });
});

