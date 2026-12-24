// 화면 조사 스크립트(명세 10 조각 1): 실제 윈도우의 창에서 수만 내고 창의 글은 내지 않는다.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { windowsPowerShell } from '../src/index.js';
import { tempDir } from './disk.js';

const script = fileURLToPath(new URL('../survey/screen-survey.ps1', import.meta.url));

it('Windows PowerShell 5.1 이 한글을 읽도록 BOM 이 있다', async () => {
  expect([...(await readFile(script)).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
});

describe.skipIf(process.platform !== 'win32')('윈도우의 화면 조사', { timeout: 90_000 }, () => {
  const dir = tempDir();
  // 창 제목(파일 이름)과 글 칸에 든 표지. 출력에 나오면 안 된다.
  const sentinel = 'PickleSentinel7731';
  const exe = windowsPowerShell(process.env['SystemRoot'] ?? 'C:\\Windows');
  const run = (programs: string) => promisify(execFile)(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Programs', programs], { encoding: 'utf8', timeout: 70_000 });
  let notepad: ChildProcess;

  beforeAll(async () => {
    const file = join(dir.path, `${sentinel}.txt`);
    await writeFile(file, `${sentinel}-body`);
    notepad = spawn('notepad.exe', [file], { stdio: 'ignore' });
    // 창이 뜨는 것을 기다린다.
    await promisify(execFile)(exe, ['-NoProfile', '-Command', `$p = Get-Process -Id ${notepad.pid}; $p.WaitForInputIdle(20000) | Out-Null; while ($p.MainWindowHandle -eq 0) { Start-Sleep -Milliseconds 50; $p.Refresh() }`], { timeout: 40_000 });
  }, 60_000);
  afterAll(async () => {
    notepad.kill();
    await dir.remove();
  });

  it('요소의 수와 찍기 통계를 내고, 창의 글은 내지 않는다', async () => {
    const { stdout } = await run('notepad,PickleNoSuchProgram');
    console.log(stdout);
    expect(stdout).toContain('Win32 요소 공급자 됨');
    expect(stdout).toMatch(/\[notepad\] 창 1개/);
    expect(stdout).toMatch(/요소 [1-9]\d*개, 이름 있음 \d+개\(\d+%\)/);
    expect(stdout).toContain('찍기: 그림 있음');
    expect(stdout).toMatch(/ (Edit|Document): [1-9]/);
    expect(stdout).toContain('서명 Valid');
    expect(stdout).toContain('[PickleNoSuchProgram] 창 0개');
    expect(stdout).not.toContain(sentinel);
    expect(stdout).not.toContain(dir.path);
  });

  it('프로그램 이름 꼴이 아니면 아무것도 조사하지 않는다', async () => {
    await expect(run('C:\\x\\notepad.exe')).rejects.toMatchObject({ code: 2 });
  });
});
