import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

/** 시험에서 같은 Chromium 에 하나 더 붙을 때(playwright-core 가 없는 패키지). */
export { chromium };
export type { Page } from 'playwright-core';

/** 시험에서 띄울 Chromium 실행 파일. CI 는 `CHROMIUM_PATH=google-chrome`, 로컬은 Playwright 가 받아 둔 것이나 Edge. */
export function findChromium(): string | null {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const candidates = [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'];
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

export interface RunningChromium {
  cdpUrl: string;
  stop(): Promise<void>;
}

/** 헤드리스 Chromium 을 띄우고 DevTools 주소가 나올 때까지 사건으로 기다린다. */
export async function launchChromium(exe: string, args: string[] = []): Promise<RunningChromium> {
  const dir = mkdtempSync(join(tmpdir(), 'pickle-chromium-'));
  const child: ChildProcess = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--no-first-run', ...args, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
  const cdpUrl = await new Promise<string>((resolve, reject) => {
    let buf = '';
    // 훅 한도(30초)보다 먼저 끝내, 멈춘 곳이 기동이라는 것과 Chromium 이 남긴 글을 오류에 싣는다.
    const late = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Chromium 기동이 25초 안에 끝나지 않았다: ${buf.slice(-500)}`));
    }, 25_000);
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`Chromium 이 바로 끝났다(${code}): ${buf.slice(-500)}`)));
    child.stderr!.on('data', (d: Buffer) => {
      buf += d.toString();
      const m = /DevTools listening on ws:\/\/([\d.]+:\d+)\//.exec(buf);
      if (!m) return;
      clearTimeout(late);
      resolve(`http://${m[1]}`);
    });
  });
  child.removeAllListeners('exit');
  return {
    cdpUrl,
    async stop() {
      const done = new Promise<void>((r) => child.once('exit', () => r()));
      // 보조 프로세스(zygote·renderer)가 프로필 디렉터리에 계속 쓰므로 프로세스 그룹째 끝낸다.
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill();
      } catch {
        child.kill();
      }
      await done;
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      } catch {
        // 임시 디렉터리 정리 실패는 시험 결과가 아니다.
      }
    },
  };
}
