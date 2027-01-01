// 실제 크롬 + 압축해제 확장 + native messaging + 중계 + 서버 컴퓨터와 같은 브라우저 도구.
import { ComputerTools, type ComputerFs, type OutputStore } from '@pickle/computer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extensionIdOf } from '../src/nativeHost.js';
import { findChrome } from './chrome.js';
import { mkdirSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import type { PcLevel } from '@pickle/pc-protocol';
import { createBrowserExecutor } from '../src/browserExecutor.js';
import { newBridgeConfig, startBridge } from '../src/bridge.js';
import { launchChrome as launchInstalled } from '../src/chromeLaunch.js';
import { writeHostFiles } from '../src/nativeHost.js';
import { bindPopup } from '../src/popup.js';
import { fileURLToPath } from 'node:url';
import { EXTENSION_DIR, OTHER_EXTENSION_DIR, registerHost, startPickle } from './harness.js';
import { startSite } from './site.js';

const chrome = findChrome();
/** 창을 내리는 것은 화면이 있어야 뜻이 있다. 윈도우 러너에서만 띄운다. */
const headless = process.platform !== 'win32' && !process.env.HEADED;

it.runIf(process.env.CI)('CI 에는 시험용 Chrome 이 있다', () => {
  expect(chrome).toBeTruthy();
});

const refOf = (text: string, role: string, name: string): string => {
  const ref = new RegExp(`${role} "${name}"[^\\n]*\\[ref=(\\w+)\\]`).exec(text)?.[1];
  expect(ref, `${role} "${name}" 이 없다:\n${text}`).toBeTruthy();
  return ref!;
};

// 크롬을 띄우는 흐름은 pc-windows 검사와 손으로 돌릴 때만. 다른 PR 의 서버 검사를 늘리지 않는다.
describe.skipIf(!chrome || !process.env.PC_E2E)(`확장 중계(${chrome?.mode === 'pipe' ? '정식 Chrome' : 'Chrome for Testing'}, ${headless ? 'headless' : '창'})`, { timeout: 15_000 }, () => {
  let pickle: Awaited<ReturnType<typeof startPickle>>;
  let site: Awaited<ReturnType<typeof startSite>>;
  let tools: ComputerTools;
  const images: Uint8Array[] = [];
  const outputs: OutputStore = {
    async put(o) {
      if (o.kind === 'screenshot') images.push(o.data);
      return `${o.seq}.${o.kind}`;
    },
  };
  const fs: ComputerFs = { exec: async () => ({ exitCode: 1, stdout: '', stderr: '' }), writeFile: async () => {}, readFile: async () => new Uint8Array() };
  let seq = 0;

  const run = async (tool: string, input: object = {}): Promise<string> => {
    const started = Date.now();
    const r = await tools.execute(tool, input, { seq: ++seq });
    // 러너에서 어느 도구가 느린지 남긴다.
    process.stdout.write(`  ${tool} ${Date.now() - started}ms\n`);
    expect(r.ok, `${tool}: ${r.text}`).toBe(true);
    return r.text;
  };
  const screenshot = async (name: string): Promise<void> => {
    await run('browser_screenshot');
    const png = images.at(-1)!;
    expect([...png.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    // 러너가 남기는 화면.
    if (process.env.PC_E2E_OUT) await writeArtifact(`${name}.png`, png);
  };
  const writeArtifact = async (name: string, data: Uint8Array | string): Promise<void> => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    await mkdir(process.env.PC_E2E_OUT!, { recursive: true });
    await writeFile(`${process.env.PC_E2E_OUT}/${name}`, data);
  };
  /** 입력 → 누르기 → 읽어서 확인. */
  const typeAndClick = async (value: string): Promise<void> => {
    const read = await run('browser_read');
    await run('browser_type', { ref: refOf(read, 'textbox', '찾는 말'), text: value });
    await run('browser_click', { ref: refOf(read, 'button', '찾기') });
    expect(await run('browser_read')).toContain(`찾음: ${value}`);
  };
  const pages = async (): Promise<Array<{ targetId: string; url: string; attached: boolean }>> =>
    (await pickle.chrome.cdp<{ targetInfos: Array<{ targetId: string; type: string; url: string; attached: boolean }> }>('Target.getTargets')).targetInfos.filter((t) => t.type === 'page');

  beforeAll(async () => {
    site = await startSite();
    pickle = await startPickle(chrome!, { headless, extensions: [OTHER_EXTENSION_DIR] });
    tools = new ComputerTools({ taskId: 'task-1', browser: pickle.session, fs, outputs });
  }, 60_000);
  afterAll(async () => {
    await pickle?.stop();
    await site?.stop();
  });

  it('직접 만든 열쇠로 고정한 ID 로 뜬다', async () => {
    const id = extensionIdOf(EXTENSION_DIR);
    if (chrome!.mode === 'pipe') expect(pickle.chrome.loaded[0]).toBe(id);
    const { targetInfos } = await pickle.chrome.cdp<{ targetInfos: Array<{ url: string }> }>('Target.getTargets');
    expect(targetInfos.map((t) => t.url)).toContain(`chrome-extension://${id}/background.js`);
  });

  it('열기 → 읽기 → 입력 → 누르기 → 화면 찍기', async () => {
    expect(await run('browser_open', { url: `${site.origin}/` })).toContain('가게');
    if (process.env.PC_E2E_OUT) await writeArtifact('read.txt', await run('browser_read'));
    await typeAndClick('사과');
    await screenshot('front');
  });

  it('다른 출처 프레임 안을 읽고 누르고 적는다', async () => {
    const read = await run('browser_read');
    await run('browser_type', { ref: refOf(read, 'textbox', '프레임 칸'), text: '안쪽' });
    await run('browser_click', { ref: refOf(read, 'button', '프레임 단추') });
    const after = await run('browser_read');
    expect(after).toContain('프레임에서 눌림');
    expect(after).toContain('안쪽');
  });

  it('사용자가 연 탭에는 붙지 않는다', async () => {
    await pickle.chrome.cdp('Target.createTarget', { url: `${site.origin}/popup?user=1`, newWindow: true });
    const all = await pages();
    expect(all.find((t) => t.url.includes('user=1'))).toMatchObject({ attached: false });
    expect(all.find((t) => t.url === `${site.origin}/`)).toMatchObject({ attached: true });
    await expect(pickle.bridge.link.request('send', { tabId: 1, method: 'Runtime.evaluate', params: { expression: '1' } })).rejects.toThrow('피클 탭이 아니다');
  });

  /** 확장의 service worker 에서 돌린다(사용자가 하는 일을 흉내). */
  const inWorker = async <T>(expression: string): Promise<T> => {
    const { targetInfos } = await pickle.chrome.cdp<{ targetInfos: Array<{ targetId: string; url: string }> }>('Target.getTargets');
    const worker = targetInfos.find((t) => t.url.endsWith(`${extensionIdOf(EXTENSION_DIR)}/background.js`))!;
    const { sessionId } = await pickle.chrome.cdp<{ sessionId: string }>('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
    const { result } = await pickle.chrome.cdp<{ result: { value: T } }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    await pickle.chrome.cdp('Target.detachFromTarget', { sessionId });
    return result.value;
  };
  const focusedWindow = (): Promise<number | null> => inWorker('chrome.windows.getAll().then((all) => all.find((w) => w.focused)?.id ?? null)');

  const window = async (url: string): Promise<{ targetId: string; windowId: number }> => {
    const { targetId } = (await pages()).find((t) => t.url === url)!;
    const { windowId } = await pickle.chrome.cdp<{ windowId: number }>('Browser.getWindowForTarget', { targetId });
    return { targetId, windowId };
  };

  it('피클 창 안에서 가려진 탭을 올려 읽고 누르고 찍는다', async () => {
    const own = await window(`${site.origin}/`);
    // 사용자가 피클 창에 새 탭을 연다.
    const expression = `chrome.storage.session.get('window').then(({ window }) => chrome.tabs.create({ windowId: window, url: '${site.origin}/popup?user=2', active: true })).then((t) => t.windowId)`;
    expect(await inWorker(expression)).toBeTypeOf('number');
    expect((await window(`${site.origin}/`)).windowId).toBe(own.windowId);
    await typeAndClick('가려짐');
    await screenshot('hidden');
  });

  it('사용자 창이 위를 덮어도 읽고 누르고 찍는다', async () => {
    const user = await window(`${site.origin}/popup?user=1`);
    expect(user.windowId).not.toBe((await window(`${site.origin}/`)).windowId);
    await pickle.chrome.cdp('Browser.setWindowBounds', { windowId: user.windowId, bounds: { windowState: 'maximized' } });
    await pickle.chrome.cdp('Target.activateTarget', { targetId: user.targetId });
    await typeAndClick('덮임');
    await screenshot('covered');
  });

  it('최소화한 피클 창은 되살려 읽고 누르고 찍는다', async () => {
    const { windowId } = await window(`${site.origin}/`);
    await pickle.chrome.cdp('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    await pickle.chrome.cdp('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
    const { bounds } = await pickle.chrome.cdp<{ bounds: { windowState: string } }>('Browser.getWindowBounds', { windowId });
    expect(bounds.windowState).toBe('minimized');
    // 사용자는 자기 창을 쓰는 중이다.
    const user = await window(`${site.origin}/popup?user=1`);
    await inWorker(`chrome.windows.update(${user.windowId}, { focused: true }).then(() => true)`);
    const before = await focusedWindow();
    await run('browser_open', { url: `${site.origin}/?min=1` });
    await typeAndClick('최소화');
    await screenshot('minimized');
    expect(await focusedWindow()).toBe(before);
    await pickle.chrome.cdp('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
  });

  it('새 탭을 따라가고 닫히면 돌아온다', async () => {
    await run('browser_open', { url: `${site.origin}/` });
    await run('browser_click', { ref: refOf(await run('browser_read'), 'link', '새 탭') });
    await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe(`${site.origin}/popup`);
    const read = await run('browser_read');
    expect(read).toContain('새 창 내용');
    await run('browser_click', { ref: refOf(read, 'button', '마치기') });
    await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe(`${site.origin}/`);
  });

  it('팝업 창을 따라가고 opener 가 있다', async () => {
    await run('browser_click', { ref: refOf(await run('browser_read'), 'button', '팝업') });
    await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe(`${site.origin}/popup`);
    const read = await run('browser_read');
    expect(read).toContain('opener=true');
    await run('browser_click', { ref: refOf(read, 'button', '마치기') });
    await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe(`${site.origin}/`);
  });

  for (const [mode, name] of [['1', '다른 확장의 프레임'], ['shadow', '닫힌 shadow root 안 다른 확장의 프레임']] as const) {
    it(`${name}이 있는 페이지에서도 읽고 누르고 찍는다`, async () => {
      await run('browser_open', { url: `${site.origin}/?other=${mode}` });
      await typeAndClick(`다른 확장 ${mode}`);
      // 떼였다 다시 붙은 뒤에도 다른 출처 프레임이 읽힌다. 다른 확장의 것은 떼어 냈다.
      const read = await run('browser_read');
      expect(read).toContain('프레임 단추');
      expect(read).not.toContain('other extension frame');
      await screenshot(`other-${mode}`);
    });
  }

  it('거절한 명령 없이 끝난다', () => {
    expect(pickle.rejected).toEqual([]);
  });
});

/** 받은 요청을 세는 사이트. `localhost` 쪽은 다른 출처 프레임. */
async function startCountingSite() {
  const hits: string[] = [];
  const servers: Server[] = [];
  const listen = async (label: string): Promise<number> => {
    const server = createServer((req, res) => {
      hits.push(`${req.method} ${label}${req.url}`);
      if (req.url === '/redirect') return res.writeHead(302, { location: '/x-redirected' }).end();
      res.setHeader('content-type', 'text/html; charset=utf-8');
      if (req.url !== '/') return res.end(`<!doctype html><title>${req.url}</title><p>도착 ${req.url}</p>`);
      res.end(`<!doctype html><meta charset="utf-8"><title>문</title>
<a href="/x-link">링크</a>
<button onclick="location.href = '/x-script'">스크립트</button>
<form method="post" action="/x-form"><button>보내기</button></form>
<a href="/redirect">넘기기</a>
<a href="/x-tab" target="_blank">새 탭</a>
<button onclick="window.open('/x-window', 'w', 'popup,width=300,height=200')">팝업</button>
<a href="/open-tab" target="_blank">된 새 탭</a>
<a href="/arrived">도착</a>
<button onclick="frames[0].location = '/x-frame'">같은 프레임</button>
<button onclick="frames[1].location = other + '/x-oopif'">다른 프레임</button>
<iframe src="/frame" title="a"></iframe><iframe id="o" title="b"></iframe>
<script>const other = location.origin.replace('127.0.0.1', 'localhost').replace(location.port, ${otherPort}); o.src = other + '/frame';</script>`);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
  };
  const otherPort = await listen('other');
  const port = await listen('');
  return {
    hits,
    origin: `http://127.0.0.1:${port}`,
    stop: () => Promise.all(servers.map((s) => new Promise((resolve) => (s.closeAllConnections(), s.close(resolve))))),
  };
}

describe.skipIf(!chrome || !process.env.PC_E2E)('문서 요청을 보내기 전에 멈춘다', { timeout: 15_000 }, () => {
  let pickle: Awaited<ReturnType<typeof startPickle>>;
  let site: Awaited<ReturnType<typeof startCountingSite>>;
  let tools: ComputerTools;
  let seq = 0;
  const asked: string[] = [];
  const run = async (tool: string, input: object = {}): Promise<string> => (await tools.execute(tool, input, { seq: ++seq })).text;
  const click = async (role: string, name: string): Promise<void> => void (await run('browser_click', { ref: refOf(await run('browser_read'), role, name) }));

  beforeAll(async () => {
    site = await startCountingSite();
    pickle = await startPickle(chrome!, {
      headless,
      gate: ({ url }) => {
        const path = new URL(url).pathname;
        asked.push(path);
        return !path.startsWith('/x-');
      },
      arrived: ({ url }) => !url.endsWith('/arrived'),
    });
    tools = new ComputerTools({ taskId: 'task-2', browser: pickle.session, fs: { exec: async () => ({ exitCode: 1, stdout: '', stderr: '' }), writeFile: async () => {}, readFile: async () => new Uint8Array() }, outputs: { put: async () => '' } });
    await run('browser_open', { url: `${site.origin}/` });
  }, 60_000);
  afterAll(async () => {
    await pickle?.stop();
    await site?.stop();
  });

  for (const [name, role, label, path] of [
    ['링크', 'link', '링크', '/x-link'],
    ['스크립트 이동', 'button', '스크립트', '/x-script'],
    ['양식 보내기', 'button', '보내기', '/x-form'],
    ['리다이렉트의 다음 단계', 'link', '넘기기', '/x-redirected'],
    ['같은 프로세스 프레임', 'button', '같은 프레임', '/x-frame'],
    ['다른 출처 프레임', 'button', '다른 프레임', '/x-oopif'],
    ['새 탭', 'link', '새 탭', '/x-tab'],
    ['팝업 창', 'button', '팝업', '/x-window'],
  ] as const) {
    it(`${name}: 거절하면 서버에 닿지 않는다`, async () => {
      await click(role, label);
      await expect.poll(() => asked, { timeout: 5000 }).toContain(path);
      // 막힌 뒤에도 원래 화면에서 일한다.
      await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe(`${site.origin}/`);
      expect(await run('browser_read')).toContain('스크립트');
      expect(site.hits.filter((h) => h.endsWith(path))).toEqual([]);
    });
  }

  it('답이 온 뒤 거절하면 화면을 비운다', async () => {
    await click('link', '도착');
    await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe('about:blank');
    await run('browser_open', { url: `${site.origin}/` });
  });

  it('된다고 한 새 탭은 열린다', async () => {
    await click('link', '된 새 탭');
    await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe(`${site.origin}/open-tab`);
    expect(await run('browser_read')).toContain('도착 /open-tab');
  });

  it('확장 팝업에 상태가 보이고, 상한은 낮추기만 되고, 멈추기·끊기가 PC 에 닿는다', async () => {
    const done: string[] = [];
    const runtime = { cap: { level: 'ask_when_needed', issuedAt: Date.now() } as Parameters<typeof bindPopup>[1]['cap'], fixed: null as PcLevel | null, cancelAll: () => done.push('stop'), stopAll: () => done.push('stop') };
    bindPopup(pickle.bridge, runtime, {
      status: () => ({ pcName: '시험 PC', displayName: '시험 사람', online: true, running: true }),
      saveFixed: (level) => done.push(level),
      disconnect: () => done.push('disconnect'),
    });
    const { targetId } = await pickle.chrome.cdp<{ targetId: string }>('Target.createTarget', { url: `chrome-extension://${extensionIdOf(EXTENSION_DIR)}/popup.html` });
    const { sessionId } = await pickle.chrome.cdp<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const evaluate = async (expression: string): Promise<unknown> => (await pickle.chrome.cdp<{ result: { value: unknown } }>('Runtime.evaluate', { expression, returnByValue: true }, sessionId)).result.value;

    await expect.poll(() => evaluate('document.body?.innerText'), { timeout: 5000 }).toContain('시험 사람');
    await evaluate(`level.value = 'ask_irreversible'; level.dispatchEvent(new Event('change'))`);
    await expect.poll(() => done, { timeout: 5000 }).toEqual(['ask_irreversible']);
    await expect.poll(() => evaluate(`[...level.options].filter((o) => o.disabled).map((o) => o.value).join()`), { timeout: 5000 }).toBe('ask_when_needed');
    await evaluate(`document.getElementById('stop').click(); disconnect.click()`);
    await expect.poll(() => done, { timeout: 5000 }).toEqual(['ask_irreversible', 'stop']);
    await evaluate('disconnect.click()');
    await expect.poll(() => done, { timeout: 5000 }).toEqual(['ask_irreversible', 'stop', 'stop', 'disconnect']);
  });
});

describe.skipIf(!chrome || !process.env.PC_E2E)('새 사이트는 열기 전에 묻는다', { timeout: 30_000 }, () => {
  let pickle: Awaited<ReturnType<typeof startPickle>>;
  let site: Awaited<ReturnType<typeof startCountingSite>>;
  const allowed = new Set<string>();
  let executor: ReturnType<typeof createBrowserExecutor>;
  let seq = 0;
  const run = (tool: string, input: object = {}, approved?: string) =>
    executor.execute({ seq: ++seq, taskId: 'task-3', tool, input } as never, { signal: new AbortController().signal, tainted: true, pcRead: true, ...(approved ? { approved } : {}) });

  beforeAll(async () => {
    site = await startCountingSite();
    executor = createBrowserExecutor({
      connect: async (relay) => (pickle = await startPickle(chrome!, { headless, gate: relay.gate, arrived: relay.arrived })),
      home: { allowed: () => true },
      sites: { has: (task, origin) => allowed.has(`${task} ${origin}`), allow: (task, origin) => void allowed.add(`${task} ${origin}`) },
    });
  }, 60_000);
  afterAll(async () => {
    await executor?.close();
    await site?.stop();
  });

  it('승인 전에는 서버에 닿지 않고, 승인한 사이트만 열린다', async () => {
    const url = `${site.origin}/`;
    expect((await run('browser_open', { url })).held).toEqual({ folder: url, reasons: ['new_site'] });
    expect(site.hits).toEqual([]);

    expect((await run('browser_open', { url }, url)).ok).toBe(true);
    const page = (await run('browser_read')).output.text!;
    // 허락받은 사이트의 새 탭은 모두 막아 둔 첫 요청을 풀어 연다.
    await run('browser_click', { ref: refOf(page, 'link', '된 새 탭') });
    await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe(`${site.origin}/open-tab`);
    // 다른 출처 프레임(`localhost`)은 허락받지 않았다.
    expect(site.hits.filter((h) => h.includes(' other/'))).toEqual([]);
  });
});

// 정식 크롬은 명령줄로 압축해제 확장을 올리지 못한다.
describe.skipIf(chrome?.mode !== 'flag' || !process.env.PC_E2E)('꺼진 크롬 띄우기', { timeout: 30_000 }, () => {
  it('PC 프로그램이 띄운 크롬에 확장이 붙는다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pickle-off-'));
    const config = newBridgeConfig(dir);
    const bridge = await startBridge(config);
    const hostScript = fileURLToPath(new URL('../dist/host.js', import.meta.url));
    const { manifestPath } = writeHostFiles({ dir, extensionId: extensionIdOf(EXTENSION_DIR), config, hostScript });
    const profile = join(dir, 'profile');
    mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true });
    copyFileSync(manifestPath, join(profile, 'NativeMessagingHosts', 'com.pickle.pc.json'));
    const unregister = registerHost(manifestPath);
    const child = launchInstalled(chrome!.exe, [
      `--user-data-dir=${profile}`,
      `--load-extension=${EXTENSION_DIR}`,
      '--no-first-run',
      '--password-store=basic',
      '--use-mock-keychain',
      ...(headless ? ['--headless=new'] : []),
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ]);
    const exited = new Promise((resolve) => child.once('exit', resolve));
    try {
      const hello = await bridge.connected(20_000).catch((e: Error) => {
        throw new Error(`${e.message} (크롬 종료 코드: ${child.exitCode})`);
      });
      expect(hello.userAgent).toContain('Chrome');
    } finally {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else process.kill(-child.pid!, 'SIGKILL');
      await exited;
      await bridge.close();
      unregister();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
