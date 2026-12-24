import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BridgeConfig } from './bridge.js';

export const HOST_NAME = 'com.pickle.pc';

/** `manifest.json` 의 `key`(공개 열쇠 DER)에서 크롬이 정하는 확장 ID. */
export function extensionId(key: string): string {
  const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

export function extensionIdOf(extensionDir: string): string {
  return extensionId((JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8')) as { key: string }).key);
}

export interface HostFiles {
  manifestPath: string;
}

/**
 * host 실행 파일(감싸는 스크립트)·설정·host manifest 를 `dir` 에 쓴다. 크롬에 알리는 것은 따로다:
 * 윈도우는 `registerWindowsHost`, 다른 곳은 manifest 를 프로필의 `NativeMessagingHosts/` 에 둔다.
 */
export function writeHostFiles(o: { dir: string; extensionId: string; config: BridgeConfig; node?: string; hostScript?: string }): HostFiles {
  mkdirSync(o.dir, { recursive: true });
  const node = o.node ?? process.execPath;
  const script = o.hostScript ?? fileURLToPath(new URL('./host.js', import.meta.url));
  const configPath = join(o.dir, 'bridge.json');
  writeFileSync(configPath, JSON.stringify(o.config), { mode: 0o600 });
  const win = process.platform === 'win32';
  const launcher = join(o.dir, win ? 'host.cmd' : 'host.sh');
  // 크롬이 붙이는 인자(호출한 origin, 윈도우의 --parent-window)는 넘기지 않는다.
  writeFileSync(launcher, win ? `@echo off\r\nchcp 65001 >nul\r\n"${node}" "${script}" "${configPath}"\r\n` : `#!/bin/sh\nexec "${node}" "${script}" "${configPath}"\n`);
  if (!win) chmodSync(launcher, 0o700);
  const manifestPath = join(o.dir, `${HOST_NAME}.json`);
  writeFileSync(manifestPath, JSON.stringify({ name: HOST_NAME, description: 'Pickle PC', path: launcher, type: 'stdio', allowed_origins: [`chrome-extension://${o.extensionId}/`] }));
  return { manifestPath };
}

const REGISTRY_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`;

export function registerWindowsHost(manifestPath: string, key = REGISTRY_KEY): void {
  execFileSync('reg.exe', ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'], { stdio: 'ignore' });
}

export function unregisterWindowsHost(key = REGISTRY_KEY): void {
  execFileSync('reg.exe', ['delete', key, '/f'], { stdio: 'ignore' });
}
