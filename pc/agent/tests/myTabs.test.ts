import type { PcCall } from '@pickle/pc-protocol';
import { describe, expect, it } from 'vitest';
import { createMyTabs, OUTDATED_EXTENSION, TAB_IDLE_MS, WATCH_LIMIT_MS, type MyTabsOptions } from '../src/myTabs.js';
import type { PickleBrowser } from '../src/pickleBrowser.js';
import type { TabInfo, UserTab } from '../src/userTabs.js';

/** 번호 = 크롬 탭 id - 100. */
function setup(extra: Partial<MyTabsOptions> = {}) {
  const log: string[] = [];
  const allowed: string[] = [];
  const timers = new Set<{ fn: () => void; ms: number }>();
  const info = new Map<number, TabInfo>(
    [1, 2].map((n) => [n, { title: `탭 ${n}`, url: `https://site${n}.example.com/inbox?key=v`, frames: ['https://frame.example.com/x', 'about:blank'], pickle: false, discarded: false }]),
  );
  info.set(3, { title: '피클', url: 'https://ours.example.com/', frames: [], pickle: true, discarded: false });
  const browser = {
    session: {
      lend: async (attach: () => Promise<string>) => void (await attach()),
      select: async (id: string) => void log.push(`select ${id}`),
    },
    borrow: async (tabId: number, taskId: string) => (log.push(`borrow ${tabId} ${taskId}`), `target-${tabId}`),
    release: async () => void log.push('release'),
    targetOf: (tabId: number) => `target-${tabId}`,
    watch: async (_: number, on: boolean) => void log.push(`watch ${on}`),
    acting: async (on: boolean) => void log.push(`acting ${on}`),
    tabs: {
      info: async (tab: number) => info.get(tab) ?? null,
      surface: async () => false,
      tabIdOf: (tab: number) => tab + 100,
      number: (tabId: number) => tabId - 100,
      list: async () => ({ tabs: [{ tab: 1, window: 1, order: 1, title: '탭 1', url: 'https://site1.example.com/inbox', front: true, asleep: false, usable: true, pickle: false }] as UserTab[], more: 2 }),
      show: async (tab: number) => void log.push(`show ${tab}`),
      close: async (tabs: number[]) => (log.push(`close ${tabs.join(',')}`), { closed: tabs, gone: [] }),
    },
  } as unknown as PickleBrowser;
  const mine = createMyTabs({
    browser: async () => browser,
    sites: { has: () => false, allow: (task, origin) => void allowed.push(`${task} ${origin}`) },
    timer: (fn, ms) => {
      const t = { fn, ms };
      timers.add(t);
      return () => void timers.delete(t);
    },
    ...extra,
  });
  const run = (tool: string, input: object = {}, approved: Parameters<typeof mine.run>[1] = [], taskId = 't') => mine.run({ taskId, seq: 1, tool, input } as unknown as PcCall, approved);
  const fire = (ms: number) => {
    for (const t of [...timers]) {
      if (t.ms !== ms) continue;
      timers.delete(t);
      t.fn();
    }
  };
  return { mine, run, log, allowed, info, timers, fire };
}

const use = (taskId = 't', tool = 'browser_read') => ({ taskId, seq: 2, tool, input: {} }) as unknown as PcCall;

describe('일의 내 탭 대상', () => {
  it('붙은 뒤에 옮겨 간 사이트와 내 탭이 연 탭의 사이트는 허락받은 것이 되지 않는다', async () => {
    const h = setup();
    await h.run('browser_use_tab', { tab: 1 });
    const first = [...h.allowed];
    h.info.set(1, { ...h.info.get(1)!, url: 'https://elsewhere.example.net/', frames: ['https://late.example.net/'] });
    await h.mine.around(use(), 1, async () => {});
    await h.mine.release();
    await h.mine.around(use(), 1, async () => {});
    h.mine.opened(102, 101);
    await h.mine.around(use(), 2, async () => {});
    expect(h.allowed).toEqual(first);
  });

  it('붙으면 대상이 되고, 지금 화면과 프레임의 사이트는 그 일의 새 사이트가 아니다', async () => {
    const h = setup();
    const r = await h.run('browser_use_tab', { tab: 1 });
    expect(r).toMatchObject({ ok: true, tainted: true, read: false, output: { pageUrl: 'https://site1.example.com/inbox' } });
    expect(r.output.text).not.toContain('key=v');
    expect(h.mine.target('t')).toBe(1);
    expect(h.log).toEqual(['borrow 101 t']);
    expect(h.allowed).toEqual(['t https://site1.example.com', 't https://frame.example.com']);
  });

  it('피클 탭을 고르면 빌리지 않고 그 화면을 본다', async () => {
    const h = setup();
    await h.run('browser_use_tab', { tab: 3 });
    expect(h.mine.target('t')).toBeUndefined();
    expect(h.log).toEqual(['select target-103']);
  });

  it('그 일의 도구가 2분 없으면 뗀다. 도는 동안과 남의 일의 도구는 시간을 세지 않는다', async () => {
    const h = setup();
    await h.run('browser_use_tab', { tab: 1 });
    h.mine.touch('t', false);
    h.mine.touch('t', true);
    expect(h.timers.size).toBe(0);
    h.mine.touch('other', false);
    expect(h.timers.size).toBe(0);
    h.mine.touch('t', false);
    h.fire(TAB_IDLE_MS);
    await Promise.resolve();
    expect(h.log.at(-1)).toBe('release');
    expect(h.mine.holder()).toBeNull();
    // 대상은 남아 다음 읽기에서 다시 붙는다.
    await h.mine.around(use(), 1, async () => {});
    expect(h.log.at(-1)).toBe('borrow 101 t');
  });

  it('풀어 주라는 말은 붙어 있는 일의 것만 듣고, 다른 일이 붙으면 앞의 것을 뗀다', async () => {
    const h = setup();
    await h.run('browser_use_tab', { tab: 1 });
    await h.mine.end('other');
    expect(h.log).toEqual(['borrow 101 t']);
    await h.run('browser_use_tab', { tab: 2 }, [], 'u');
    expect(h.log).toEqual(['borrow 101 t', 'release', 'borrow 102 u']);
    await h.mine.end('u');
    expect(h.log.at(-1)).toBe('release');
  });

  it('닫기는 서명한 주소 그대로인 내 탭과 피클 탭만 닫고 수를 남긴다', async () => {
    const h = setup();
    const signed = [
      { tab: 1, title: '탭 1', url: 'https://site1.example.com/inbox' },
      { tab: 2, title: '탭 2', url: 'https://elsewhere.example.com/' },
    ];
    const r = await h.run('browser_close_tabs', { tabs: [{ tab: 1 }, { tab: 2 }, { tab: 3 }, { tab: 9 }] }, signed);
    expect(h.log).toEqual(['close 1,3']);
    expect(r.output).toMatchObject({ closed: 2 });
    expect(r.output.text).toContain('닫지 않은 탭: 2');
    expect(r.output.text).toContain('이미 없는 탭: 9');
  });

  it('목록은 남은 수를 알리고 붙지 않는다', async () => {
    const h = setup();
    const r = await h.run('browser_tabs');
    expect(r.output.text).toContain('1. [창 1 · 1번째 · 앞] 탭 1');
    expect(r.output.text).toContain('그 밖에 2개');
    expect(h.log).toEqual([]);
  });

  it('누르기가 도는 동안만 문서 요청을 멈춰 보고, 길어도 10초면 그친다', async () => {
    const h = setup();
    await h.mine.around(use('t', 'browser_click'), 1, async () => {
      h.fire(WATCH_LIMIT_MS);
      h.log.push('누름');
    });
    expect(h.log).toEqual(['borrow 101 t', 'watch true', 'acting true', 'watch false', '누름', 'acting false']);
    h.log.length = 0;
    await h.mine.around(use(), 1, async () => void h.log.push('읽음'));
    expect(h.log).toEqual(['borrow 101 t', '읽음']);
    expect(h.timers.size).toBe(0);
  });

  it('도는 동안 빌린 탭이 연 탭이 대상이 된다', async () => {
    const h = setup();
    await h.run('browser_use_tab', { tab: 1 });
    h.mine.opened(102, 101);
    expect(h.mine.target('t')).toBe(2);
    expect(await h.mine.policy.find(2)).toMatchObject({ from: 1 });
  });

  it('다른 확장이 떼어 낸 탭은 다룰 수 없고, 닫힌 대상은 gone 이다', async () => {
    const h = setup();
    await h.run('browser_use_tab', { tab: 1 });
    h.mine.detached('other_extension', 101);
    expect(await h.mine.policy.find(1)).toMatchObject({ unusable: true });
    expect((await h.run('browser_use_tab', { tab: 1 })).output.text).toContain('다른 확장');
    h.info.delete(1);
    expect(await h.mine.policy.current('t')).toBe('gone');
  });

  it('스위치를 끄면 붙지 않고, 옛 확장이면 크롬을 다시 켜라고 한다', async () => {
    const off = setup({ enabled: () => false });
    expect(await off.run('browser_tabs')).toMatchObject({ ok: false });
    await expect(off.mine.around(use(), 1, async () => {})).rejects.toThrow('꺼');
    expect(off.log).toEqual([]);
    const old = setup({ outdated: () => true });
    await expect(old.run('browser_tabs')).rejects.toThrow(OUTDATED_EXTENSION);
  });
});
