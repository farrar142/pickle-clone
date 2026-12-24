import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newBridgeConfig, startBridge } from '../src/bridge.js';
import { extensionIdOf, registerWindowsHost, unregisterWindowsHost, writeHostFiles } from '../src/nativeHost.js';
import { connectPickleBrowser } from '../src/pickleBrowser.js';
import type { RelayOptions } from '../src/relay.js';
import { launchChrome, type LoadMode } from './chrome.js';

export const EXTENSION_DIR = fileURLToPath(new URL('../../extension', import.meta.url));
export const OTHER_EXTENSION_DIR = fileURLToPath(new URL('./fixtures/other-extension', import.meta.url));
/** native host 는 크롬이 node 로 띄우므로 지은 것을 쓴다. */
const HOST_SCRIPT = resolve(fileURLToPath(new URL('../dist/host.js', import.meta.url)));
const TESTING_KEY = 'HKCU\\Software\\Google\\Chrome for Testing\\NativeMessagingHosts\\com.pickle.pc';

/** 윈도우는 레지스트리에 host 를 적는다. 시험용 크롬이 어느 열쇠를 보는지는 둘 다 적어 덮는다. 지우는 함수를 돌려준다. */
export function registerHost(manifestPath: string): () => void {
  if (process.platform !== 'win32') return () => {};
  const keys = [undefined, TESTING_KEY];
  for (const key of keys) registerWindowsHost(manifestPath, key);
  return () => {
    for (const key of keys) unregisterWindowsHost(key);
  };
}

export async function startPickle(chrome: { exe: string; mode: LoadMode }, o: { headless: boolean; extensions?: string[]; gate?: RelayOptions["gate"]; arrived?: RelayOptions["arrived"]; onOpened?: RelayOptions["onOpened"]; onDetached?: RelayOptions["onDetached"] }) {
  const dir = mkdtempSync(join(tmpdir(), 'pickle-pc-'));
  const config = newBridgeConfig(dir);
  const bridge = await startBridge(config);
  const { manifestPath } = writeHostFiles({ dir, extensionId: extensionIdOf(EXTENSION_DIR), config, hostScript: HOST_SCRIPT });
  const unregister = registerHost(manifestPath);
  const running = await launchChrome({ ...chrome, extensions: [EXTENSION_DIR, ...(o.extensions ?? [])], headless: o.headless, hostManifest: manifestPath });
  const rejected: string[] = [];
  const detached: string[] = [];
  const stop = async (): Promise<void> => {
    await running.stop();
    await bridge.close();
    unregister();
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const browser = await connectPickleBrowser(bridge, { relay: { gate: o.gate, arrived: o.arrived, onRejected: (m) => rejected.push(m), onOpened: o.onOpened, onDetached: (r, tabId) => (detached.push(r), o.onDetached?.(r, tabId)) } });
    return {
      ...browser,
      chrome: running,
      bridge,
      rejected,
      detached,
      async stop() {
        await browser.close();
        await stop();
      },
    };
  } catch (e) {
    await stop();
    throw e;
  }
}
