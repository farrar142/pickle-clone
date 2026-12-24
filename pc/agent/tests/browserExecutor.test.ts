import type { AskReason, PcCall } from '@pickle/pc-protocol';
import { describe, expect, it } from 'vitest';
import { createBrowserExecutor, STOPPED_ON_PC } from '../src/browserExecutor.js';
import type { PickleBrowser } from '../src/pickleBrowser.js';
import type { RelayOptions } from '../src/relay.js';

/** 답하지 않는 브라우저: 멈추기 전까지 도는 도구. */
function hanging() {
  let relay!: Pick<RelayOptions, 'gate' | 'onDetached'>;
  let closed = 0;
  let canceled = 0;
  const session = new Proxy({}, { get: (_, key) => (key === 'then' ? undefined : () => new Promise(() => {})) }) as PickleBrowser['session'];
  const executor = createBrowserExecutor({
    connect: async (o) => {
      relay = o;
      return { session, raise: async () => {}, close: async () => void closed++ };
    },
    onCanceled: () => canceled++,
  });
  const call = { taskId: 't', seq: 1, tool: 'browser_read', input: {} } as unknown as PcCall;
  return { executor, call, detach: (reason: string) => relay.onDetached!(reason), counts: () => ({ closed, canceled }) };
}

describe('브라우저 실행', () => {
  it('크롬이 꺼지면 다음 도구는 다시 붙는다(꺼진 크롬은 그때 띄운다)', async () => {
    let connects = 0;
    let relay!: Pick<RelayOptions, 'onDetached'>;
    const session = { takeTabMoved: () => false, vault: { redact: async (s: string) => s }, text: async () => '', open: async () => ({ url: 'https://example.com/', title: '', status: 200 }) } as unknown as PickleBrowser['session'];
    const executor = createBrowserExecutor({
      connect: async (o) => {
        relay = o;
        connects++;
        return { session, raise: async () => {}, close: async () => {} };
      },
    });
    const open = () => executor.execute({ taskId: 't', seq: 1, tool: 'browser_open', input: { url: 'https://example.com/' } } as unknown as PcCall, { signal: new AbortController().signal, tainted: false });
    await open();
    await open();
    relay.onDetached!('gone');
    await open();
    expect(connects).toBe(2);
  });

  it('알림 띠에서 「취소」하면 도는 도구가 「PC 에서 멈췄어요」로 끝난다', async () => {
    const h = hanging();
    const result = h.executor.execute(h.call, { signal: new AbortController().signal, tainted: false });
    await new Promise((resolve) => setImmediate(resolve));
    h.detach('canceled_by_user');
    expect(await result).toMatchObject({ ok: false, output: { text: STOPPED_ON_PC } });
    expect(h.counts()).toEqual({ closed: 1, canceled: 1 });
  });

  it('멈추기 신호로도 끝난다', async () => {
    const h = hanging();
    const abort = new AbortController();
    const result = h.executor.execute(h.call, { signal: abort.signal, tainted: false });
    abort.abort();
    expect(await result).toMatchObject({ ok: false, output: { text: STOPPED_ON_PC } });
  });
});

/** `browser_open`·`browser_click` 이 문에 걸리는 브라우저. */
function gated() {
  let relay!: Pick<RelayOptions, 'gate' | 'arrived' | 'onDetached'>;
  const opened: string[] = [];
  const allowed = new Set<string>();
  let raised = 0;
  let addresses: string[] = [];
  const go = async (url: string) => {
    if (await relay.gate!({ url, method: 'GET', tabId: 1 })) opened.push(url);
    return { url, title: '', status: 200 };
  };
  const session = { open: go, click: async () => go('http://localhost/pay'), takeTabMoved: () => false, vault: { redact: async (s: string) => s }, text: async () => '' } as unknown as PickleBrowser['session'];
  const executor = createBrowserExecutor({
    connect: async (o) => {
      relay = o;
      return { session, raise: async () => void raised++, close: async () => {} };
    },
    home: { resolve: async () => addresses },
    sites: {
      has: (task, origin, reason) => allowed.has(`${task} ${origin} ${reason}`),
      allow: (task, origin, reasons) => [...reasons, 'new_site'].forEach((r) => allowed.add(`${task} ${origin} ${r}`)),
    },
  });
  const run = (tool: string, input: object, approved?: string, marks = { tainted: false, pcRead: false }, approvedFor: AskReason[] = ['local_address']) =>
    executor.execute({ taskId: 't', seq: 1, tool, input } as unknown as PcCall, { signal: new AbortController().signal, ...marks, ...(approved ? { approved, approvedFor } : {}) });
  return { run, opened, resolveTo: (...a: string[]) => void (addresses = a), gate: (url: string) => relay.gate!({ url, method: 'GET', tabId: 1 }), raised: () => raised };
}

describe('집 안 주소', () => {
  it('누르다 막히면 그 주소를 묻고, 승인받으면 새로 열고 그 일에 남긴다', async () => {
    const h = gated();
    await h.run('browser_open', { url: 'https://example.com/' });
    expect(await h.run('browser_click', { ref: 'e1' })).toMatchObject({ ok: false, held: { folder: 'http://localhost/pay', reasons: ['local_address'] } });
    expect(await h.run('browser_click', { ref: 'e1' }, 'http://localhost/pay')).toMatchObject({ ok: true });
    expect(h.opened).toEqual(['https://example.com/', 'http://localhost/pay']);
    expect(await h.gate('http://localhost/next')).toBe(true);
  });

  it('직접 하는 동안에는 묻지 않고 다음 도구부터 다시 묻는다', async () => {
    const h = gated();
    await h.run('browser_open', { url: 'https://example.com/' });
    expect(await h.run('browser_takeover', {})).toMatchObject({ ok: true, output: { pageUrl: 'https://example.com/' } });
    expect(h.raised()).toBe(1);
    expect(await h.gate('http://localhost/')).toBe(true);
    await h.run('browser_open', { url: 'https://example.com/' });
    expect(await h.gate('http://localhost/')).toBe(false);
  });
});

describe('새 사이트', () => {
  const BOTH = { tainted: true, pcRead: true };

  it('둘 다 켜진 일은 누르거나 열다 나온 새 사이트를 묻고, 승인한 사이트는 다시 묻지 않는다', async () => {
    const h = gated();
    const held = { ok: false, held: { folder: 'https://example.com/', reasons: ['new_site'] } };
    expect(await h.run('browser_open', { url: 'https://example.com/' }, undefined, BOTH)).toMatchObject(held);
    expect(await h.run('browser_open', { url: 'https://example.com/' }, 'https://example.com/', BOTH)).toMatchObject({ ok: true });
    expect(await h.gate('https://example.com/next')).toBe(true);
    expect(await h.gate('https://other.example/')).toBe(false);
    expect(h.opened).toEqual(['https://example.com/']);
  });

  it('새 사이트로 승인한 주소가 나중에 집 안으로 풀리면 집 안 주소로 묻는다', async () => {
    const h = gated();
    await h.run('browser_open', { url: 'https://example.com/' }, 'https://example.com/', BOTH, ['new_site']);
    h.resolveTo('127.0.0.1');
    expect(await h.run('browser_open', { url: 'https://example.com/' }, undefined, BOTH)).toMatchObject({ held: { reasons: ['local_address'] } });
    expect(await h.run('browser_open', { url: 'https://example.com/' }, 'https://example.com/', BOTH, ['local_address'])).toMatchObject({ ok: true });
    expect(await h.gate('https://example.com/next')).toBe(true);
  });

  it('하나만 켜진 일은 바로 연다', async () => {
    const h = gated();
    for (const marks of [{ tainted: true, pcRead: false }, { tainted: false, pcRead: true }]) expect(await h.run('browser_open', { url: 'https://example.com/' }, undefined, marks)).toMatchObject({ ok: true });
    expect(h.opened).toHaveLength(2);
  });
});

describe('내 탭과 실행', () => {
  const call = (tool: string, input: object = {}) => ({ taskId: 't', seq: 1, tool, input }) as unknown as PcCall;
  const signal = () => new AbortController().signal;
  function borrowing() {
    let relay!: Pick<RelayOptions, 'onDetached'>;
    const log: string[] = [];
    const stopped: string[] = [];
    let onMine = false;
    const session = {
      get onMine() {
        return onMine;
      },
      lend: async () => void (onMine = true),
      own: () => void (onMine = false),
      open: async (url: string) => (log.push(`open ${url}`), (onMine = false), { url, title: '', status: 200 }),
      takeTabMoved: () => false,
      vault: { redact: async (s: string) => s },
      text: async () => '',
      screenshot: async () => new Uint8Array(),
    } as unknown as PickleBrowser['session'];
    const tabs = { info: async () => ({ title: '내 탭', url: 'https://mine.example.com/', frames: [], pickle: false, discarded: false }), surface: async () => false, tabIdOf: (n: number) => n } as unknown as NonNullable<PickleBrowser['tabs']>;
    const executor = createBrowserExecutor({
      connect: async (o) => {
        relay = o;
        return { session, tabs, borrow: async () => 'id', release: async () => {}, raise: async () => {}, close: async () => {} };
      },
      onStopped: (taskId) => stopped.push(taskId),
    });
    return { executor, log, stopped, detach: (reason: string) => relay.onDetached!(reason) };
  }

  it('탭 도구의 승인(빈 주소)은 새로 열지 않고 붙는다', async () => {
    const h = borrowing();
    const r = await h.executor.execute(call('browser_use_tab', { tab: 1 }), { signal: signal(), tainted: false, approved: '' });
    expect(r).toMatchObject({ ok: true, read: false });
    expect(h.log).toEqual([]);
  });

  it('내 탭을 읽으면 「내 탭 읽음」을 남기고, 여는 것은 피클 탭이라 남기지 않는다', async () => {
    const h = borrowing();
    await h.executor.execute(call('browser_use_tab', { tab: 1 }), { signal: signal(), tainted: false });
    expect(await h.executor.execute(call('browser_screenshot'), { signal: signal(), tainted: false })).toMatchObject({ ok: true, tabRead: true });
    const opened = await h.executor.execute(call('browser_open', { url: 'https://example.com/' }), { signal: signal(), tainted: false });
    expect(opened.tabRead).toBeUndefined();
  });

  it('도구 사이에 「취소」해도 붙어 있던 일을 멈춘다', async () => {
    const h = borrowing();
    await h.executor.execute(call('browser_use_tab', { tab: 1 }), { signal: signal(), tainted: false });
    h.detach('canceled_by_user');
    expect(h.stopped).toEqual(['t']);
  });
});
