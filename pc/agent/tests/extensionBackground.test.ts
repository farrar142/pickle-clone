// 확장의 빌리기·돌려주기를 가짜 `chrome` 위에서 본다. 실제 크롬은 e2e 가 본다.
import { afterEach, describe, expect, it, vi } from 'vitest';

const event = () => {
  const listeners: Array<(...args: never[]) => unknown> = [];
  return { addListener: (f: (...args: never[]) => unknown) => void listeners.push(f), emit: (...args: unknown[]) => listeners.map((f) => f(...(args as never[]))) };
};

const deferred = () => {
  let resolve!: () => void;
  return { promise: new Promise<void>((r) => (resolve = r)), resolve };
};

async function load(o: { session?: Record<string, unknown>; attached?: number[] } = {}) {
  const attached = new Set<number>(o.attached);
  const posted: Array<Record<string, unknown>> = [];
  const gates = { attach: null as ReturnType<typeof deferred> | null, get: null as ReturnType<typeof deferred> | null };
  const reached = { attach: deferred(), get: deferred() };
  const session: Record<string, unknown> = { ...o.session };
  const onMessage = event();
  const popup = event();
  const store = (data: Record<string, unknown>) => ({ get: async () => ({ ...data }), set: async (v: Record<string, unknown>) => void Object.assign(data, v) });
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('chrome', {
    storage: { session: store(session), local: store({ profile: 'p' }) },
    runtime: {
      id: 'self',
      getManifest: () => ({ version: '0' }),
      connectNative: () => ({ postMessage: (m: Record<string, unknown>) => void posted.push(m), onMessage, onDisconnect: event() }),
      sendMessage: async () => {},
      onMessage: popup,
      onStartup: event(),
    },
    debugger: {
      attach: async ({ tabId }: { tabId: number }) => {
        reached.attach.resolve();
        await gates.attach?.promise;
        attached.add(tabId);
      },
      detach: async ({ tabId }: { tabId: number }) => {
        if (!attached.delete(tabId)) throw new Error('not attached');
      },
      sendCommand: async () => ({ targetInfo: { targetId: 't', type: 'page', title: '', url: '' } }),
      onEvent: event(),
      onDetach: event(),
    },
    tabs: {
      get: async (id: number) => {
        reached.get.resolve();
        await gates.get?.promise;
        return { id, url: 'https://a.example.test/', title: 'a', windowId: 1 };
      },
      query: async () => [],
      onRemoved: event(),
    },
    webNavigation: { onCommitted: event(), onCreatedNavigationTarget: event() },
    alarms: { onAlarm: event(), create: () => {}, clear: () => {} },
    declarativeNetRequest: { updateSessionRules: async () => {} },
  });
  vi.resetModules();
  // @ts-expect-error 확장은 형식 없는 JavaScript 다.
  await import('../../extension/background.js');
  await vi.waitFor(() => expect(posted[0]).toMatchObject({ type: 'hello' }));
  let id = 0;
  const op = async (name: string, args: object) => {
    const mine = ++id;
    await Promise.all(onMessage.emit({ id: mine, op: name, ...args }));
    return posted.find((m) => m.id === mine)!;
  };
  const off = () => new Promise((reply) => popup.emit({ userTabs: false }, { id: 'self' }, reply));
  const say = (message: object, sender: object) => new Promise((reply) => popup.emit(message, sender, reply));
  return { say, op, off, attached, posted, gates, reached };
}

afterEach(() => vi.unstubAllGlobals());

describe('확장의 빌린 탭', () => {
  it.each(['attach', 'get'] as const)('붙는 도중(%s)에 「내 탭 다루기」를 끄면 붙은 채 남지 않는다', async (at) => {
    const h = await load();
    h.gates[at] = deferred();
    const borrowing = h.op('borrow', { tabId: 5, task: 't' });
    await h.reached[at].promise;
    await h.off();
    h.gates[at]!.resolve();
    expect(await borrowing).toHaveProperty('error');
    expect([...h.attached]).toEqual([]);
    expect(h.posted.filter((m) => m.type === 'tab')).toEqual([]);
  });

  it('확장이 다시 뜨면 앞에서 빌린 탭을 뗀다', async () => {
    const h = await load({ session: { borrowed: [5] }, attached: [5] });
    await vi.waitFor(() => expect([...h.attached]).toEqual([]));
  });
});

describe('확장의 화면 다루기 명령', () => {
  it('도구 모음의 팝업에서 온 것만 PC 프로그램에 넘긴다', async () => {
    const h = await load();
    const command = { command: 'screen', value: true };
    await h.say(command, { id: 'self', tab: { id: 3 } });
    expect(h.posted.filter((m) => m.type === 'command')).toEqual([]);
    await h.say(command, { id: 'self' });
    expect(h.posted.filter((m) => m.type === 'command')).toMatchObject([command]);
  });
});
