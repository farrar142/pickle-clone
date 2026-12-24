// 크롬이 꺼져 있을 때 평소처럼 띄운다. 창 없이(`--no-startup-window`) 띄우면 윈도우에서는 확장이 붙지 않는다.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export function findInstalledChrome(env: NodeJS.ProcessEnv = process.env): string | null {
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA];
  return roots.map((root) => root && join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')).find((p) => p && existsSync(p)) || null;
}

export function launchChrome(exe: string, args: string[] = []): ChildProcess {
  const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
  // 띄우지 못하면 확장을 기다리다 안내가 나간다.
  child.on('error', () => {});
  child.unref();
  return child;
}
