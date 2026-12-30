// 백그라운드로 도는 PC 프로그램: 서버 접속과 확장 연결.
import { existsSync, rmSync, watch } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { connectPc, type PcRuntime, type PcScreenHost } from '@pickle/pc-protocol/agent';
import { CLOSE } from '@pickle/pc-protocol';
import type { Bridge } from '../bridge.js';
import { configText, forgetConfig, loadConfig, type Config } from './config.js';

/** 지우기 스크립트가 만드는 파일. */
export const UNINSTALL_REQUEST = 'uninstall-request';
export const MAX_RETRY_MS = 60_000;

/** 한 사용자에 하나만 돈다. 이미 돌고 있으면 false. */
export function claimSingle(pipe: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const server = createServer((s) => s.destroy());
    server.once('error', (e: NodeJS.ErrnoException) => (e.code === 'EADDRINUSE' ? resolve(false) : reject(e)));
    server.listen(pipe, () => {
      server.unref();
      resolve(true);
    });
  });
}

export interface ServeOptions {
  dir: string;
  config: Config;
  runtime: PcRuntime;
  screen?: PcScreenHost;
  version: string;
  signal: AbortSignal;
  /** 서버에 붙거나 끊기면. `outdated` 는 낮은 버전이라 끊겼을 때다. */
  onOnline?: (online: boolean, outdated?: boolean) => void;
  connect?: typeof connectPc;
  wait?: (ms: number, signal: AbortSignal) => Promise<unknown>;
}

const delay = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });

/** 끊기면 다시 붙는다. 앱에서 끊은 등록이면 열쇠를 지우고 끝낸다. */
export async function serve({ dir, config, runtime, screen, version, signal, onOnline, connect = connectPc, wait = delay }: ServeOptions): Promise<void> {
  let retry = 1000;
  runtime.acceptCap(config.cap);
  // 이 등록을 놓으면(끊기·다시 등록) 접속이 없는 동안이어도 돌던 일을 멈춘다. 통신이 끊긴 것만으로는 멈추지 않는다(§13).
  signal.addEventListener('abort', () => runtime.cancelAll());
  while (!signal.aborted) {
    const link = connect(config, runtime, version, screen);
    const stop = (): void => link.close();
    signal.addEventListener('abort', stop);
    if (await link.ready.then(() => true, () => false)) {
      retry = 1000;
      onOnline?.(true);
    }
    const { code, revoked } = await link.closed;
    onOnline?.(false, code === CLOSE.upgradeRequired);
    signal.removeEventListener('abort', stop);
    if (revoked) {
      runtime.cancelAll();
      return forgetConfig(dir);
    }
    if (signal.aborted) return;
    // 낮은 버전은 곧 다시 붙어도 같다.
    await wait(code === CLOSE.upgradeRequired ? MAX_RETRY_MS : retry, signal);
    retry = Math.min(retry * 2, MAX_RETRY_MS);
  }
}

/**
 * 등록이 있으면 그것으로 `run` 을 돌리고, 등록 파일이 바뀌면(새로 등록·앱에서 끊음) 다시 읽는다.
 * 등록이 없으면 생길 때까지 기다린다.
 */
export async function followConfig(dir: string, signal: AbortSignal, run: (config: Config, signal: AbortSignal) => Promise<void>): Promise<void> {
  while (!signal.aborted) {
    const seen = configText(dir);
    const current = new AbortController();
    const check = (): void => {
      if (signal.aborted || configText(dir) !== seen) current.abort();
    };
    const watcher = watch(dir, check);
    signal.addEventListener('abort', check);
    check();
    const config = loadConfig(dir);
    if (config && !current.signal.aborted) await run(config, current.signal);
    if (!current.signal.aborted) await new Promise<void>((resolve) => current.signal.addEventListener('abort', () => resolve()));
    watcher.close();
    signal.removeEventListener('abort', check);
  }
}

/** 지우기가 부탁하면 확장도 지우고, 부탁 파일을 치워 끝났음을 알린다. */
export function onUninstallRequest(dir: string, bridge: Pick<Bridge, 'link'>): () => void {
  const request = join(dir, UNINSTALL_REQUEST);
  let handled = false;
  const watcher = watch(dir, () => check());
  const check = (): void => {
    if (handled || !existsSync(request)) return;
    handled = true;
    // 확장은 지워지면서 답을 못 할 수 있다.
    void bridge.link
      .request('uninstall', {})
      .catch(() => {})
      .finally(() => rmSync(request, { force: true }));
  };
  check();
  return () => watcher.close();
}
