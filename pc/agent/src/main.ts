// PC 프로그램의 시작점. `run`: 백그라운드, `register`: 등록 창, `setup`: 설치 때 크롬에 알리기.
import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { claimSingle, followConfig, onUninstallRequest, serve } from './app/agent.js';
import { extensionOutdated } from './app/compat.js';
import { forgetConfig, loadConfig, loadLowered, saveConfig, saveLowered, type Config } from './app/config.js';
import { register } from './app/register.js';
import { newBridgeConfig, startBridge, type Bridge } from './bridge.js';
import { createBrowserExecutor, type BrowserExecutor } from './browserExecutor.js';
import { findInstalledChrome, launchChrome } from './chromeLaunch.js';
import { loadPlaces } from './files/lookup.js';
import { createWindowsRuntime } from './files/windows.js';
import type { PolicyPlaces } from './policy/rules.js';
import type { UserTabs } from './policy/tabs.js';
import { extensionIdOf, registerWindowsHost, writeHostFiles } from './nativeHost.js';
import { connectPickleBrowser } from './pickleBrowser.js';
import { bindPopup } from './popup.js';

const LOG_LIMIT = 1024 * 1024;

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
  let running = false;
  let update = (): void => {};
  let pages: BrowserExecutor | undefined;
  const chrome = findInstalledChrome();
  /** 내 탭의 사실은 실행이 쥔 브라우저 연결에서 온다. */
  const tabs: UserTabs = { enabled: () => pages!.tabs.enabled(), find: (tab) => pages!.tabs.find(tab), current: (taskId) => pages!.tabs.current(taskId) };
  const runtime = createWindowsRuntime({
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
          outdated: () => extensionOutdated(bridge.extensionVersion() ?? version),
        },
        connect: (relay) => connectPickleBrowser(bridge, { relay, ...(chrome ? { launch: () => void launchChrome(chrome) } : {}) }),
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
    status: () => ({ pcName: config.name, displayName: config.displayName, online, running, userTabs: true, version }),
    saveFixed: (level) => saveLowered(dir, level),
    disconnect: () => forgetConfig(dir),
  });
  await serve({
    dir,
    config,
    runtime,
    version,
    signal,
    onOnline: (value) => {
      online = value;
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
  const bridge = await startBridge(bridgeConfig);
  onUninstallRequest(dir, bridge);
  log(`시작 ${version}`);
  await followConfig(dir, new AbortController().signal, (config, signal) => work(config, places, bridge, signal));
}

async function registerHere(): Promise<void> {
  await loadPlaces({ home: os.homedir(), localAppData });
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  const terminal = { print: (line: string) => void process.stdout.write(`${line}\n`), ask: (question: string) => lines.question(question) };
  try {
    const old = loadConfig(dir);
    if (old && (await terminal.ask(`${old.baseUrl} 에 「${old.name}」(으)로 등록돼 있어요. 다시 등록할까요? (y/n) `)).trim().toLowerCase() !== 'y') return;
    const config = await register(terminal, { version, ...(process.argv[3] ? { server: process.argv[3] } : {}) });
    saveConfig(dir, config);
    terminal.print(`등록했어요: ${config.name} — ${config.displayName}`);
  } catch (e) {
    terminal.print((e as Error).message);
    process.exitCode = 1;
  } finally {
    await terminal.ask('Enter 를 누르면 창을 닫아요. ').catch(() => '');
    lines.close();
  }
}

const command = process.argv[2];
if (command === 'register') await registerHere();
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
  process.stderr.write('run | register | setup\n');
  process.exitCode = 2;
}
