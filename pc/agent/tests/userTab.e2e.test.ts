// 내 탭(명세 08 §6 「내 탭을 망가뜨리지 않는 것」): 실제 크롬에서 사용자가 연 탭에 붙었다 뗀다.
import { ComputerTools, type ComputerFs, type OutputStore } from '@pickle/computer';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMyTabs } from '../src/myTabs.js';
import { extensionIdOf } from '../src/nativeHost.js';
import { findChrome } from './chrome.js';
import { EXTENSION_DIR, startPickle } from './harness.js';

const chrome = findChrome();
const headless = process.platform !== 'win32' && !process.env.HEADED;

const PAGE = `<!doctype html><title>내가 보던 글</title>
<body style="height:4000px">
<input id="draft" aria-label="초안" style="margin-top:600px">
<canvas width="64" height="64"></canvas><video muted></video>
<script>
window.seen = { resize: 0, blur: 0, focus: 0, visibilitychange: 0, scroll: 0 };
for (const name of ['resize', 'blur', 'focus', 'scroll']) addEventListener(name, () => seen[name]++);
document.addEventListener('visibilitychange', () => seen.visibilitychange++);
const c = document.querySelector('canvas').getContext('2d');
let n = 0;
setInterval(() => { c.fillStyle = 'hsl(' + (n++ % 360) + ',80%,50%)'; c.fillRect(0, 0, 64, 64); }, 40);
const v = document.querySelector('video');
v.srcObject = document.querySelector('canvas').captureStream(25);
v.play();
</script>`;

const FORM = `<!doctype html><title>보내는 화면</title>
<input id="name" aria-label="이름">
<button onclick="history.pushState(null, '', '/form/next')">넘기기</button>
<button onclick="document.title = document.getElementById('name').value">저장</button>
<a href="/popup?k=v" target="_blank">새 창 링크</a>`;

/** 붙었다 떼도 그대로여야 하는 것. */
const STATE = `JSON.stringify({
  draft: draft.value, selection: [draft.selectionStart, draft.selectionEnd], focused: document.activeElement === draft,
  scroll: scrollY, paused: document.querySelector('video').paused,
  inner: [innerWidth, innerHeight], outer: [outerWidth, outerHeight], screen: [screenX, screenY], ratio: devicePixelRatio,
  dark: matchMedia('(prefers-color-scheme: dark)').matches, hasFocus: document.hasFocus(), visibility: document.visibilityState,
  loaded: performance.timeOrigin, seen,
})`;

describe.skipIf(!chrome || !process.env.PC_E2E)('내 탭 붙고 떼기', { timeout: 30_000 }, () => {
  let pickle: Awaited<ReturnType<typeof startPickle>>;
  let server: Server;
  let origin: string;
  let tools: ComputerTools;
  let seq = 0;
  const outputs: OutputStore = { async put(o) { return `${o.seq}.${o.kind}`; } };
  const fs: ComputerFs = { exec: async () => ({ exitCode: 1, stdout: '', stderr: '' }), writeFile: async () => {}, readFile: async () => new Uint8Array() };

  let mine: ReturnType<typeof createMyTabs>;

  beforeAll(async () => {
    server = createServer((req, res) => res.setHeader('content-type', 'text/html; charset=utf-8').end(req.url?.startsWith('/form') ? FORM : PAGE));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pickle = await startPickle(chrome!, { headless, onOpened: (tab, opener) => mine.opened(tab, opener), onDetached: (reason, tabId) => mine.detached(reason, tabId) });
    mine = createMyTabs({ browser: async () => pickle });
    tools = new ComputerTools({ taskId: 'task', fs, outputs, browser: pickle.session });
  }, 60_000);
  afterAll(async () => {
    await pickle?.stop();
    server?.close();
  });

  const targets = async () =>
    (await pickle.chrome.cdp<{ targetInfos: Array<{ targetId: string; url: string }> }>('Target.getTargets')).targetInfos;
  const sessionFor = async (url: string): Promise<string> => {
    const { targetId } = (await targets()).find((t) => t.url === url)!;
    return (await pickle.chrome.cdp<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  };
  const evaluate = async <T>(sessionId: string, expression: string): Promise<T> => {
    const r = await pickle.chrome.cdp<{ result: { value: T } }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
    return r.result.value;
  };
  const worker = async <T>(expression: string): Promise<T> =>
    evaluate<T>(await sessionFor(`chrome-extension://${extensionIdOf(EXTENSION_DIR)}/background.js`), expression);

  /** 사용자가 탭을 연다. */
  const userOpens = async (path: string): Promise<{ page: string; tabId: number }> => {
    const url = `${origin}${path}`;
    await pickle.chrome.cdp('Target.createTarget', { url, newWindow: true });
    const page = await sessionFor(url);
    await expect.poll(() => evaluate(page, `document.readyState === 'complete' && !document.querySelector('video')?.paused`)).toBe(true);
    // 문서가 다 읽힌 뒤에도 `chrome.tabs` 의 주소는 늦게 바뀔 수 있다.
    let tabId!: number;
    await expect.poll(async () => (tabId = await worker<number>(`chrome.tabs.query({}).then((all) => all.find((t) => t.url === '${url}')?.id)`))).toBeTypeOf('number');
    return { page, tabId };
  };
  const frames = (page: string) => evaluate<number>(page, `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames))))`);

  it('붙었다 떼도 입력 중인 글·스크롤·재생·창 크기·페이지 동작이 그대로다', async () => {
    const { page, tabId } = await userOpens('/?draft');
    // 디버깅 띠는 화면 있는 크롬의 안쪽 높이를 줄인다(명세 §6 이 인정한다). 새 창에는 늦게 붙기도 하므로 한 번 붙었다 떼어 띠가 뜬 뒤를 잰다.
    // 피클 탭이 붙어 있는 동안에는 띠가 남는다.
    await pickle.borrow!(tabId, 'warm');
    await pickle.release!();
    await frames(page);
    await evaluate(page, `draft.value = '쓰다 만 글'; draft.focus(); draft.setSelectionRange(1, 3); scrollTo(0, 400)`);
    await frames(page);
    await evaluate(page, `for (const k in seen) seen[k] = 0`);
    const before = JSON.parse(await evaluate<string>(page, STATE));

    await pickle.borrow!(tabId, 'task');
    const read = await tools.execute('browser_read', {}, { seq: ++seq });
    expect(read.text).toContain('초안');
    const played = await frames(page);
    const attached = JSON.parse(await evaluate<string>(page, STATE));

    await pickle.release!();
    // 확장은 붙어 있지 않은 탭에 명령을 보내지 못한다.
    expect(await worker(`chrome.debugger.sendCommand({ tabId: ${tabId} }, 'Page.getFrameTree').then(() => '붙어 있다', () => '떨어졌다')`)).toBe('떨어졌다');
    await expect.poll(() => frames(page)).toBeGreaterThan(played);
    const after = JSON.parse(await evaluate<string>(page, STATE));
    process.stdout.write(`  전 ${JSON.stringify(before)}\n  중 ${JSON.stringify(attached)}\n  후 ${JSON.stringify(after)}\n`);
    expect(attached).toEqual(before);
    expect(after).toEqual(before);
  });

  it('사용자가 띄운 확인 창은 붙어 있어도 닫지 않고, 떼도 남는다', async () => {
    const { page, tabId } = await userOpens('/?dialog');
    await pickle.borrow!(tabId, 'task');
    await evaluate(page, `window.answer = 'open'; setTimeout(() => { answer = confirm('보낼까요?') }, 0)`);
    const blocked = () => Promise.race([evaluate(page, 'String(answer)'), new Promise((r) => setTimeout(() => r('창이 떠 있다'), 1_000))]);
    expect(await blocked()).toBe('창이 떠 있다');
    await pickle.release!();
    expect(await blocked()).toBe('창이 떠 있다');
  });

  it('확인 창이 이미 떠 있는 탭에 붙어도 멈추지 않는다', async () => {
    const { page, tabId } = await userOpens('/?already');
    await evaluate(page, `setTimeout(() => confirm('보낼까요?'), 0)`);
    const result = await Promise.race([
      pickle.borrow!(tabId, 'task').then(() => '붙었다', (e: Error) => e.message),
      new Promise((r) => setTimeout(() => r('10초 안에 끝나지 않았다'), 10_000)),
    ]);
    process.stdout.write(`  ${result}\n`);
    await pickle.release!();
    expect(result).not.toBe('10초 안에 끝나지 않았다');
  });
  it('팝업의 「지금 멈추기」는 그 일에서 다시 붙지 않게 하고, 스위치를 끄면 붙지 않는다', async () => {
    const { tabId } = await userOpens('/?stop');
    const url = `chrome-extension://${extensionIdOf(EXTENSION_DIR)}/popup.html`;
    await pickle.chrome.cdp('Target.createTarget', { url, newWindow: true });
    const popup = await sessionFor(url);
    await expect.poll(() => evaluate(popup, `location.protocol === 'chrome-extension:' && document.readyState`)).toBe('complete');
    const press = (message: string) => evaluate(popup, `chrome.runtime.sendMessage(${message}).then((v) => v.borrowed)`);

    await pickle.borrow!(tabId, '멈출 일');
    expect(await press('{}')).toEqual(['내가 보던 글']);
    expect(await press(`{ command: 'stop' }`)).toEqual([]);
    await expect.poll(() => pickle.detached).toContain('canceled_by_user');
    await expect(pickle.borrow!(tabId, '멈출 일')).rejects.toThrow('멈췄어요');
    await pickle.borrow!(tabId, '다음 일');

    expect(await press('{ userTabs: false }')).toEqual([]);
    await expect(pickle.borrow!(tabId, '다음 일')).rejects.toThrow('꺼져');
    await press('{ userTabs: true }');
    await pickle.borrow!(tabId, '다음 일');
    // 사용자가 탭을 닫으면 뗀 것이 된다.
    await worker(`chrome.tabs.remove(${tabId})`);
    await expect.poll(() => press('{}')).toEqual([]);
    await expect.poll(() => pickle.detached).toContain('target_closed');
  });

  it('일이 내 탭을 대상으로 삼아 읽고 쓰고 누르며, 새 창은 피클 창에 열고 바뀐 주소에서는 다시 읽게 한다', async () => {
    const { page } = await userOpens('/form');
    const { tabs } = await pickle.tabs!.list('/form');
    const tab = tabs[0]!.tab;
    const call = (tool: string) => ({ taskId: 'mine', seq: ++seq, tool, input: { tab } }) as never;
    expect((await mine.run(call('browser_use_tab'), [])).ok).toBe(true);
    expect(pickle.session.onMine).toBe(true);
    const run = (tool: string, input: object) => mine.around(call(tool), mine.target('mine')!, () => tools.execute(tool, input, { seq: ++seq }));
    await expect(run('browser_click', { ref: 'e1' })).resolves.toMatchObject({ ok: false });
    const ref = (text: string, name: string) => new RegExp(`${name}[^\n]*\\[ref=(\\w+)\\]`).exec(text)![1]!;
    let read = (await run('browser_read', {})).text;
    await run('browser_type', { ref: ref(read, '이름'), text: '적은 값' });
    await run('browser_click', { ref: ref(read, '저장') });
    expect(await evaluate(page, 'document.title')).toBe('적은 값');

    await run('browser_click', { ref: ref(read, '넘기기') });
    const stale = await run('browser_click', { ref: ref(read, '저장') });
    expect(stale).toMatchObject({ ok: false, text: expect.stringContaining('다시 읽') });

    read = (await run('browser_read', {})).text;
    await run('browser_click', { ref: ref(read, '새 창 링크') });
    expect(pickle.session.onMine).toBe(false);
    expect((await targets()).filter((t) => t.url === `${origin}/popup?k=v`)).toHaveLength(1);
    await mine.end('mine');
    expect(await evaluate(page, 'location.pathname')).toBe('/form/next');
    pickle.session.own();
  });

  it('붙지 않고 목록을 보고, 번호로 앞에 가져오고 닫는다', async () => {
    const { page } = await userOpens('/list?secret=1');
    // 화면이 다 불려도 크롬의 탭 제목은 늦게 올 수 있다.
    await expect.poll(async () => (await pickle.tabs!.list('/list')).tabs[0]?.title).toBe('내가 보던 글');
    const found = (await pickle.tabs!.list('/list')).tabs;
    expect(found).toMatchObject([{ title: '내가 보던 글', url: `${origin}/list`, usable: true, pickle: false }]);
    const { tab } = found[0]!;
    await pickle.tabs!.show(tab);
    expect((await pickle.tabs!.list('/list')).tabs[0]!.front).toBe(true);
    expect(await evaluate(page, 'document.visibilityState')).toBe('visible');
    expect(await pickle.tabs!.close([tab])).toEqual({ closed: [tab], gone: [] });
    expect((await pickle.tabs!.list('/list')).tabs).toEqual([]);
  });

});
