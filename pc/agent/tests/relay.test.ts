import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startRelay, type ExtensionEvent, type ExtensionLink, type Relay, type RelayOptions } from '../src/relay.js';

function fakeExtension() {
  const sent: Array<{ op: string; args: Record<string, unknown> }> = [];
  let emit: (e: ExtensionEvent) => void = () => {};
  const tab = (tabId: number, openerTabId?: number): void => emit({ type: 'tab', tabId, openerTabId, targetInfo: { targetId: `T${tabId}`, type: 'page', title: '', url: 'about:blank' } });
  const link: ExtensionLink = {
    async request(op, args) {
      // 중계가 열릴 때마다 가는 것은 세지 않는다.
      if (op === 'resume') return {};
      sent.push({ op, args });
      if (op !== 'createTab') return {};
      tab(2);
      return { tabId: 2 };
    },
    onEvent: (l) => (emit = l),
  };
  return { link, sent, tab, emit: (e: ExtensionEvent) => emit(e) };
}

/** 중계에 붙은 CDP 손님 하나. */
function client(url: string, headers: Record<string, string> = {}) {
  const ws = new WebSocket(url, { headers });
  const events: Array<{ method: string; sessionId?: string; params: Record<string, unknown> }> = [];
  const replies = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  let seq = 0;
  ws.on('message', (data) => {
    const m = JSON.parse(String(data));
    if (m.id) replies.get(m.id)?.(m);
    else events.push(m);
  });
  const open = new Promise<boolean>((resolve) => {
    ws.on('open', () => resolve(true));
    ws.on('error', () => resolve(false));
  });
  const send = <T = Record<string, unknown>>(method: string, params: object = {}, sessionId?: string): Promise<T> =>
    new Promise((resolve, reject) => {
      replies.set(++seq, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result as T)));
      ws.send(JSON.stringify({ id: seq, method, params, sessionId }));
    });
  return { ws, events, open, send };
}

describe('CDP 중계', () => {
  let relay: Relay | undefined;
  const clients: WebSocket[] = [];
  afterEach(async () => {
    for (const ws of clients.splice(0)) ws.terminate();
    await relay?.close();
  });

  const setup = async (o: Partial<RelayOptions> = {}) => {
    const ext = fakeExtension();
    const rejected: string[] = [];
    relay = await startRelay(ext.link, { userAgent: 'Mozilla/5.0 Chrome/140', onRejected: (m) => rejected.push(m), ...o });
    const c = client(relay.url);
    clients.push(c.ws);
    expect(await c.open).toBe(true);
    return { ext, c, rejected };
  };
  /** 피클 탭 하나에 붙은 세션. */
  const attached = async (o: Partial<RelayOptions> = {}) => {
    const s = await setup(o);
    s.ext.tab(1);
    await s.c.send('Target.setAutoAttach', { autoAttach: true, flatten: true });
    const sessionId = s.c.events.find((e) => e.method === 'Target.attachedToTarget')!.params.sessionId as string;
    return { ...s, sessionId };
  };

  describe('빌린 내 탭', () => {
    const info = { targetId: 'T7', type: 'page', title: '', url: 'https://a.example.test/' };
    const borrowed = async () => {
      const s = await setup();
      s.ext.emit({ type: 'tab', tabId: 7, targetInfo: info, borrowed: true });
      await s.c.send('Target.setAutoAttach', { autoAttach: true, flatten: true });
      const sessionId = s.c.events.find((e) => e.method === 'Target.attachedToTarget')!.params.sessionId as string;
      return { ...s, sessionId };
    };
    const methods = (sent: Array<{ args: Record<string, unknown> }>) => sent.map((x) => x.args.method).filter(Boolean);

    it('문서 요청을 늘 멈춰 보지 않고, 화면을 바꾸는 명령은 크롬에 넘기지 않고 된 것으로 답한다', async () => {
      const { ext, c, sessionId } = await borrowed();
      for (const method of ['Emulation.setEmulatedMedia', 'Page.setInterceptFileChooserDialog', 'Network.setCacheDisabled', 'Page.setFontFamilies', 'Page.bringToFront']) {
        expect(await c.send(method, {}, sessionId)).toEqual({});
      }
      await c.send('Page.enable', {}, sessionId);
      expect(methods(ext.sent)).toEqual(['Page.enable']);
    });

    it('사용자가 띄운 확인 창은 알리지 않고, 입력 중에 뜬 것은 알린다', async () => {
      const { ext, c, sessionId } = await borrowed();
      const dialog = () => ext.emit({ type: 'event', tabId: 7, method: 'Page.javascriptDialogOpening', params: {} });
      const seen = () => c.events.filter((e) => e.method === 'Page.javascriptDialogOpening').length;
      dialog();
      await c.send('Page.enable', {}, sessionId);
      expect(seen()).toBe(0);
      const request = ext.link.request;
      ext.link.request = async (op, args) => {
        if (args.method === 'Input.dispatchMouseEvent') dialog();
        return request(op, args);
      };
      await c.send('Input.dispatchMouseEvent', {}, sessionId);
      expect(seen()).toBe(1);
    });

    it('중계의 말로 닫지 않고, 돌려주면 확장에 떼라고 한다', async () => {
      const { ext } = await borrowed();
      await relay!.release();
      expect(ext.sent.map((x) => x.op)).toEqual(['release']);
    });
  });

  it('127.0.0.1 에만 열고, 토큰이 없거나 틀리거나 Origin 이 있으면 받지 않는다', async () => {
    relay = await startRelay(fakeExtension().link, { userAgent: '' });
    const url = new URL(relay.url);
    expect(url.hostname).toBe('127.0.0.1');
    const tries = [client(`ws://${url.host}/`), client(`ws://${url.host}/wrong-token`), client(relay.url, { origin: 'http://example.test' }), client(relay.url, { origin: 'null' })];
    clients.push(...tries.map((t) => t.ws));
    expect(await Promise.all(tries.map((t) => t.open))).toEqual([false, false, false, false]);
  });

  it('손님은 하나다', async () => {
    await setup();
    const second = client(relay!.url);
    clients.push(second.ws);
    expect(await new Promise((resolve) => second.ws.on('close', resolve))).toBe(1013);
  });

  it('쿠키·저장소·권한·파일 올리기 명령은 확장에 가지 않는다', async () => {
    const { ext, c, sessionId, rejected } = await attached();
    const methods = [
      'Network.getCookies',
      'Network.getAllCookies',
      'Network.setCookie',
      'Network.clearBrowserCookies',
      'Page.getCookies',
      'Storage.getCookies',
      'Storage.clearDataForOrigin',
      'DOMStorage.getDOMStorageItems',
      'IndexedDB.requestData',
      'Browser.grantPermissions',
      'DOM.setFileInputFiles',
      'Target.getTargets',
      'Target.createTarget',
      'Target.attachToTarget',
    ];
    for (const method of methods) await expect(c.send(method, {}, sessionId), method).rejects.toThrow('거절');
    for (const method of ['Storage.getCookies', 'Browser.grantPermissions']) await expect(c.send(method), method).rejects.toThrow('거절');
    expect(ext.sent).toEqual([]);
    expect(rejected).toContain('Network.getCookies');
  });

  it('피클 탭이 아닌 대상에는 붙지도 닫지도 못한다', async () => {
    const { ext, c, sessionId } = await attached();
    const { sessionId: browser } = await c.send<{ sessionId: string }>('Target.attachToBrowserTarget');
    for (const method of ['Target.attachToTarget', 'Target.closeTarget', 'Target.getTargetInfo']) {
      await expect(c.send(method, { targetId: 'USER-TAB' }, browser), method).rejects.toThrow('피클 탭이 아니다');
    }
    await expect(c.send('Target.getTargetInfo', { targetId: 'USER-TAB' }, sessionId)).rejects.toThrow('거절');
    expect(ext.sent).toEqual([]);

    const own = await c.send<{ sessionId: string }>('Target.attachToTarget', { targetId: 'T1' }, browser);
    expect(await c.send('Target.getTargetInfo', {}, own.sessionId)).toMatchObject({ targetInfo: { targetId: 'T1' } });
    await expect(c.send('Network.getCookies', {}, own.sessionId)).rejects.toThrow('거절');
  });

  it('http·https 가 아닌 주소는 열지 않는다', async () => {
    const { ext, c, sessionId } = await attached();
    for (const url of ['file:///etc/hosts', 'chrome://settings', 'chrome-extension://abc/x.html', 'data:text/html,x', 'javascript:1']) {
      await expect(c.send('Page.navigate', { url }, sessionId), url).rejects.toThrow('http');
      await expect(c.send('Target.createTarget', { url }), url).rejects.toThrow('http');
    }
    expect(ext.sent).toEqual([]);
  });

  it('새 탭을 만들면 붙었다는 알림이 답보다 먼저 온다. 팝업에는 연 탭이 실린다', async () => {
    const { ext, c } = await attached();
    expect(await c.send('Target.createTarget', { url: 'about:blank' })).toEqual({ targetId: 'T2' });
    ext.tab(3, 1);
    await c.send('Browser.getVersion');
    const infos = c.events.filter((e) => e.method === 'Target.attachedToTarget').map((e) => e.params.targetInfo);
    expect(infos).toMatchObject([{ targetId: 'T1' }, { targetId: 'T2' }, { targetId: 'T3', openerId: 'T1' }]);
  });

  it('크롬이 떼었다 다시 붙으면 상태 명령을 되풀이하고 그동안의 명령은 기다린다', async () => {
    const { ext, c, sessionId } = await attached();
    await c.send('Page.enable', {}, sessionId);
    await c.send('Runtime.evaluate', { expression: '1' }, sessionId);
    await c.send('Target.setAutoAttach', { autoAttach: true }, sessionId);
    ext.emit({ type: 'event', tabId: 1, method: 'Target.attachedToTarget', params: { sessionId: 'FRAME', targetInfo: { type: 'iframe' } } });
    ext.sent.length = 0;

    ext.emit({ type: 'reattaching', tabId: 1 });
    const held = c.send('DOM.getDocument', {}, sessionId);
    await c.send('Browser.getVersion');
    expect(ext.sent).toEqual([]);
    ext.emit({ type: 'reattached', tabId: 1 });
    await held;

    expect(ext.sent.map((s) => s.args.method)).toEqual(['Page.enable', 'Target.setAutoAttach', 'DOM.getDocument']);
    expect(c.events.map((e) => e.method)).toEqual(expect.arrayContaining(['Target.detachedFromTarget', 'Runtime.executionContextsCleared']));
    await expect(c.send('DOM.getDocument', {}, 'FRAME')).rejects.toThrow('없는 세션');
  });

  it('확장이 떨어졌다고 하면 탭을 지우고 까닭을 알린다', async () => {
    const reasons: string[] = [];
    const { ext, c } = await attached({ onDetached: (r) => reasons.push(r) });
    ext.emit({ type: 'detached', tabId: 1, reason: 'canceled_by_user' });
    await c.send('Browser.getVersion');
    expect(c.events.at(-1)).toMatchObject({ method: 'Target.detachedFromTarget', params: { targetId: 'T1' } });
    expect(reasons).toEqual(['canceled_by_user']);
  });

  const paused = (url: string, requestId: string): ExtensionEvent => ({ type: 'event', tabId: 1, method: 'Fetch.requestPaused', params: { requestId, request: { url, method: 'GET' } } });

  it('문이 있으면 탭·프레임의 문서 요청을 멈춰 보고, 거절한 것은 보내지 않는다', async () => {
    const { ext, c, sessionId } = await attached({ gate: ({ url }) => url.endsWith('/yes') });
    expect(ext.sent.filter((s) => s.args.method === 'Fetch.enable')).toHaveLength(1);
    ext.emit({ type: 'event', tabId: 1, method: 'Target.attachedToTarget', params: { sessionId: 'FRAME', targetInfo: { type: 'iframe' } } });
    ext.emit(paused('http://a.example.test/yes', 'r1'));
    ext.emit(paused('http://a.example.test/no', 'r2'));
    await c.send('DOM.getDocument', {}, sessionId);
    expect(ext.sent.filter((s) => s.args.method === 'Fetch.enable').map((s) => s.args.sessionId)).toEqual([undefined, 'FRAME']);
    const answers = ext.sent.filter((s) => /^Fetch\.(continue|fail)/.test(String(s.args.method))).map((s) => [s.args.method, (s.args.params as { requestId: string }).requestId]);
    expect(answers).toEqual([['Fetch.continueRequest', 'r1'], ['Fetch.failRequest', 'r2']]);
    // 손님은 멈춘 요청을 보지 못한다.
    expect(c.events.map((e) => e.method)).not.toContain('Fetch.requestPaused');
  });

  it('막아 둔 새 창은 문이 된다고 하면 열고 아니면 닫는다', async () => {
    const { ext, c } = await attached({ gate: ({ url }) => url.endsWith('/yes') });
    ext.sent.length = 0;
    ext.emit({ type: 'popupHeld', tabId: 1, url: 'http://router/yes' });
    ext.emit({ type: 'popupHeld', tabId: 1, url: 'http://router/no' });
    await c.send('Browser.getVersion');
    expect(ext.sent.map((s) => s.args.method ?? s.op)).toEqual(['Page.navigate', 'closeTab']);
  });
});
