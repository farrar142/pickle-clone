// 시험용 크롬. Playwright 로 띄우지 않는다: 띄운 쪽의 디버거와 배경 억제 끄기 플래그가 결과를 바꾼다.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';

/**
 * `flag`: `--load-extension`(Chromium·Chrome for Testing). `pipe`: 정식 크롬이 그 플래그를 버려
 * `Extensions.loadUnpacked` 를 디버깅 pipe 로 부른다.
 */
export type LoadMode = 'flag' | 'pipe';

export function findChrome(): { exe: string; mode: LoadMode } | null {
  const testing = process.env.CHROME_FOR_TESTING;
  if (testing) return { exe: testing, mode: 'flag' };
  const branded = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
  ].find((p) => p && existsSync(p));
  return branded ? { exe: branded, mode: 'pipe' } : null;
}

export interface RunningChrome {
  userDataDir: string;
  cdp<T = unknown>(method: string, params?: object, sessionId?: string): Promise<T>;
  loaded: string[];
  stop(): Promise<void>;
}

export async function launchChrome(o: { exe: string; mode: LoadMode; extensions: string[]; headless: boolean; hostManifest: string }): Promise<RunningChrome> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'pickle-chrome-'));
  // 윈도우는 레지스트리, 다른 곳은 프로필 폴더에서 host manifest 를 찾는다.
  if (process.platform !== 'win32') {
    mkdirSync(join(userDataDir, 'NativeMessagingHosts'));
    copyFileSync(o.hostManifest, join(userDataDir, 'NativeMessagingHosts', 'com.pickle.pc.json'));
  }
  const args = [
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--password-store=basic',
    '--use-mock-keychain',
    '--remote-debugging-pipe',
    ...(o.headless ? ['--headless=new'] : []),
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ...(o.mode === 'flag' ? [`--load-extension=${o.extensions.join(',')}`] : ['--enable-unsafe-extension-debugging']),
    'about:blank',
  ];
  const child: ChildProcess = spawn(o.exe, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let log = '';
  child.stderr!.on('data', (d) => (log = (log + d).slice(-4000)));
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));

  const write = child.stdio[3] as Writable;
  const read = child.stdio[4] as Readable;
  let buffer = '';
  let seq = 0;
  const replies = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  read.setEncoding('utf8');
  read.on('data', (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\0'); end >= 0; end = buffer.indexOf('\0')) {
      const m = JSON.parse(buffer.slice(0, end)) as { id: number; result?: unknown; error?: { message: string } };
      buffer = buffer.slice(end + 1);
      if (m.error) replies.get(m.id)?.reject(new Error(m.error.message));
      else replies.get(m.id)?.resolve(m.result);
    }
  });
  void exited.then(() => {
    for (const r of replies.values()) r.reject(new Error(`크롬이 끝났다: ${log}`));
  });
  // 시험이 「사용자가 하는 일」(탭 열기·창 내리기)을 흉내 내는 길. 페이지에는 붙지 않는다.
  const cdp = <T>(method: string, params: object = {}, sessionId?: string): Promise<T> =>
    new Promise((resolve, reject) => {
      replies.set(++seq, { resolve: resolve as (v: unknown) => void, reject });
      write.write(`${JSON.stringify({ id: seq, method, params, sessionId })}\0`);
    });

  const loaded: string[] = [];
  if (o.mode === 'pipe') for (const path of o.extensions) loaded.push((await cdp<{ id: string }>('Extensions.loadUnpacked', { path })).id);

  return {
    userDataDir,
    cdp,
    /** `pipe` 로 올린 확장의 ID(크롬이 정한 것). */
    loaded,
    async stop() {
      // 윈도우는 자식 프로세스가 남는다.
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGKILL');
      await exited;
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
