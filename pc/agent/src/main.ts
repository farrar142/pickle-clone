// PC 프로그램의 시작점. `run`: 백그라운드, `guide`: 설치 창, `register`: 다시 등록, `setup`: 설치 때 크롬에 알리기.
import { appendFileSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { claimSingle, followConfig, onUninstallRequest, serve } from './app/agent.js';
import { forgetConfig, loadConfig, loadLowered, loadServer, saveConfig, saveLowered, saveServer, type Config } from './app/config.js';
import { CONNECTED, extensionStep, SEEN } from './app/guide.js';
import { register } from './app/register.js';
import { newBridgeConfig, startBridge, type Bridge } from './bridge.js';
import { createBrowserExecutor, type BrowserExecutor } from './browserExecutor.js';
import { findInstalledChrome, launchChrome } from './chromeLaunch.js';
import { loadPlaces } from './files/lookup.js';
import { createWindowsAgent } from './files/windows.js';
import type { PolicyPlaces } from './policy/rules.js';
import type { UserTabs } from './policy/tabs.js';
import { extensionIdOf, registerWindowsHost, writeHostFiles } from './nativeHost.js';
import { connectPickleBrowser } from './pickleBrowser.js';
import { bindPopup } from './popup.js';

const LOG_LIMIT = 1024 * 1024;
const DRAG_DIR = '크롬에 넣을 것';

// 설치 폴더의 모양: `<root>\app\main.js`(묶은 것), `<root>\extension`.
const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const extension = join(root, 'extension');
const version = (JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8')) as { version: string }).version;
const localAppData = process.env.LOCALAPPDATA ?? join(os.homedir(), 'AppData', 'Local');
const dir = join(localAppData, 'Pickle');

function log(line: string): void {
  const path = join(dir, 'agent.log');
  try {
    if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) > LOG_LIMIT) writeFileSync(path, '');
    appendFileSync(path, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // 기록을 못 남겨도 돈다.
  }
}

/** 크롬에 알릴 host 파일. 파이프 이름과 토큰은 돌 때마다 새로 만든다. */
const hostFiles = (config = newBridgeConfig()) => ({ config, ...writeHostFiles({ dir: join(dir, 'bridge'), extensionId: extensionIdOf(extension), config }) });

/** 등록 하나로 일한다. 확장 팝업에 상태를 보이고 거기서 누른 것을 따른다. */
async function work(config: Config, places: PolicyPlaces, bridge: Bridge, signal: AbortSignal): Promise<void> {
  let online = false;
  let outdated = false;
  let running = false;
  let update = (): void => {};
  let pages: BrowserExecutor | undefined;
  const chrome = findInstalledChrome();
  /** 내 탭의 사실은 실행이 쥔 브라우저 연결에서 온다. */
  const tabs: UserTabs = { enabled: () => pages!.tabs.enabled(), find: (tab) => pages!.tabs.find(tab), current: (taskId) => pages!.tabs.current(taskId) };
  const { runtime, screen, stopScreen, screenPopup } = createWindowsAgent({
    pcId: config.pcId,
    userId: config.userId,
    phonePublicKey: config.phonePublicKey,
    places,
    stateDir: join(dir, 'state'),
    tabs,
    onTool: (taskId, on) => pages?.touch(taskId, on),
    onRelease: (taskId) => void pages?.release(taskId),
    browser: (sites) => {
      pages = createBrowserExecutor({
        sites,
        onCanceled: () => runtime.cancelAll(),
        onStopped: (taskId) => runtime.halt(taskId),
        myTabs: {
          enabled: () => bridge.userTabs(),
          outdated: () => (bridge.extensionVersion() ?? version) !== version,
        },
        connect: (relay) => connectPickleBrowser(bridge, { relay, log, ...(chrome ? { launch: () => void launchChrome(chrome) } : {}) }),
      });
      return pages.execute;
    },
    onRunning: (value) => {
      running = value;
      update();
    },
  });
  runtime.fixed = loadLowered(dir);
  // 서버가 상한을 보내면 팝업에도 바로 보인다.
  const accept = runtime.acceptCap.bind(runtime);
  runtime.acceptCap = (cap) => {
    const accepted = accept(cap);
    update();
    return accepted;
  };
  update = bindPopup(bridge, runtime, {
    status: () => {
      const shown = screenPopup.popup();
      return { pcName: config.name, displayName: config.displayName, online, outdated, running, userTabs: true, version, ...(shown ? { screen: shown } : {}) };
    },
    saveFixed: (level) => saveLowered(dir, level),
    disconnect: () => forgetConfig(dir),
    stopScreen,
    screen: screenPopup,
  });
  screenPopup.onChange(() => update());
  await serve({
    dir,
    config,
    runtime,
    screen,
    version,
    signal,
    onOnline: (value, old = false) => {
      online = value;
      outdated = old;
      // 서버와 끊기면 내 탭에 붙어 있지 않는다.
      if (!value) void pages?.release();
      update();
    },
  });
  await pages?.close();
}

async function run(): Promise<void> {
  const places = await loadPlaces({ home: os.homedir(), localAppData });
  const pipe = `\\\\.\\pipe\\pickle-agent-${createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0, 16)}`;
  if (!(await claimSingle(pipe))) return;
  const { config: bridgeConfig } = hostFiles();
  const bridge = await startBridge(bridgeConfig, log);
  const connected = join(dir, CONNECTED);
  rmSync(connected, { force: true });
  bridge.onConnection((v) => {
    if (v === null) return rmSync(connected, { force: true });
    writeFileSync(connected, v);
    writeFileSync(join(dir, SEEN), '');
  });
  onUninstallRequest(dir, bridge);
  log(`시작 ${version}`);
  // 물려받은 환경 탓에 다른 프로그램이 뜨는 일을 가릴 수 있게 남긴다.
  log(`PATH ${process.env.PATH}`);
  await followConfig(dir, new AbortController().signal, (config, signal) => work(config, places, bridge, signal));
}

/** 설치 창: 확장 → 등록. `again` 이면 등록이 있어도 다시 할지 묻는다(시작 메뉴). */
async function setupWindow(again: boolean): Promise<void> {
  await loadPlaces({ home: os.homedir(), localAppData });
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  const terminal = {
    print: (line: string) => void process.stdout.write(`${line}\n`),
    ask: (question: string, signal?: AbortSignal) => lines.question(question, signal ? { signal } : {}),
  };
  try {
    terminal.print('[1/3] 설치 — 됨');
    const chrome = findInstalledChrome();
    await extensionStep(terminal, {
      dir,
      // 끌어다 놓을 폴더 하나만 든 곳. 설치가 `install.ps1` 에서 만든다.
      open: () => {
        execFileSync('clip.exe', { input: 'chrome://extensions' });
        const script = join(root, 'arrange.ps1');
        const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Folder', join(root, DRAG_DIR), ...(chrome ? ['-Chrome', chrome] : [])];
        spawn('powershell.exe', args, { stdio: 'ignore' }).on('error', () => {});
      },
    });
    const old = loadConfig(dir);
    if (old && (!again || (await terminal.ask(`${old.baseUrl} 에 「${old.name}」(으)로 등록돼 있어요. 다시 등록할까요? (y/n) `)).trim().toLowerCase() !== 'y')) {
      terminal.print(`[3/3] 등록 — ${old.name}`);
      return;
    }
    terminal.print('[3/3] 등록');
    const server = process.argv[3] ?? loadServer(dir) ?? old?.baseUrl;
    const config = await register(terminal, { version, ...(server ? { server } : {}), remember: (url) => saveServer(dir, url) });
    saveConfig(dir, config);
    terminal.print(`연결됨: ${config.name} — ${config.displayName}`);
  } catch (e) {
    terminal.print((e as Error).message);
    process.exitCode = 1;
  } finally {
    await terminal.ask('Enter 를 누르면 창을 닫아요. ').catch(() => '');
    lines.close();
  }
}

const command = process.argv[2];
if (command === 'register' || command === 'guide') await setupWindow(command === 'register');
else if (command === 'setup') {
  await loadPlaces({ home: os.homedir(), localAppData });
  registerWindowsHost(hostFiles().manifestPath);
} else if (command === 'run') {
  process.on('uncaughtException', (e) => {
    log(`멈춤 ${e.stack ?? e.message}`);
    process.exit(1);
  });
  await run();
} else {
  process.stderr.write('run | guide | register | setup\n');
  process.exitCode = 2;
}
