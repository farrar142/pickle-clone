// `powershell.exe` 를 띄운다: 구문 나무 만들기와 `pc_run` 실행. 명령은 표준 입력으로만 건넨다.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { win32 } from 'node:path';
import { lockedSettings, PARSE_SCRIPT, READ_COMMAND } from './parseScript.js';
import type { ParsedCommand } from './tree.js';

export const OUTPUT_LIMIT = 1024 * 1024;
const PARSE_TIMEOUT_MS = 20_000;
/** 끝난 뒤 남은 출력을 기다리는 시간. 열어 둔 프로그램이 통로를 쥐고 있으면 닫히지 않는다. */
const DRAIN_MS = 500;

export const windowsPowerShell = (systemRoot: string): string => win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const args = (script: string): string[] => ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];

/** PC 프로그램이 쓰는 값은 명령에 물려주지 않는다. */
export function commandEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^(PICKLE_|PC_|NODE_|PSModulePath$)/i.test(name)));
}

/** 프로세스 나무를 끝낸다. 윈도우 밖은 시험에서만 쓴다. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], () => {});
  else
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
}

export interface RunOptions {
  exe: string;
  cwd?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

export interface Ran {
  /** 끝난 코드. 끝내야 했으면 null. */
  code: number | null;
  stdout: Buffer;
  /** 출력 순서대로 섞은 표준 출력과 오류. */
  output: Buffer;
  truncated: boolean;
  timedOut: boolean;
}

function run(script: string, commands: readonly string[], o: RunOptions): Promise<Ran> {
  // 멈춘 뒤에는 띄우지 않는다. 띄우고 나서 끝내면 그 사이에 명령이 돌 수 있다.
  if (o.signal?.aborted) return Promise.resolve({ code: null, stdout: Buffer.alloc(0), output: Buffer.alloc(0), truncated: false, timedOut: false });
  return new Promise((resolve, reject) => {
    const child = spawn(o.exe, args(script), { cwd: o.cwd, env: commandEnv(o.env ?? process.env), windowsHide: true, detached: process.platform !== 'win32' });
    const output: Buffer[] = [];
    const stdout: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    const collect = (chunk: Buffer, own: boolean): void => {
      const part = chunk.subarray(0, OUTPUT_LIMIT - size);
      truncated ||= part.length < chunk.length;
      size += part.length;
      output.push(part);
      if (own) stdout.push(part);
    };
    child.stdout.on('data', (c: Buffer) => collect(c, true));
    child.stderr.on('data', (c: Buffer) => collect(c, false));
    const stop = (): void => killTree(child);
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, o.timeoutMs);
    o.signal?.addEventListener('abort', stop, { once: true });

    let drain: NodeJS.Timeout | undefined;
    let settled = false;
    const done = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(drain);
      o.signal?.removeEventListener('abort', stop);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code: timedOut || o.signal?.aborted ? null : code, stdout: Buffer.concat(stdout), output: Buffer.concat(output), truncated, timedOut });
    };
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('exit', (code) => (drain = setTimeout(done, DRAIN_MS, code)));
    child.on('close', done);
    child.stdin.on('error', () => {});
    child.stdin.end(commands.map((c) => `${Buffer.from(c, 'utf8').toString('base64')}\n`).join(''));
  });
}

/** 프로세스 하나로 여러 명령을 가른다. */
export async function parseCommands(commands: readonly string[], o: Pick<RunOptions, 'exe' | 'env'> & { timeoutMs?: number }): Promise<ParsedCommand[]> {
  const ran = await run(PARSE_SCRIPT, commands, { timeoutMs: PARSE_TIMEOUT_MS, ...o });
  const lines = ran.stdout.toString('utf8').split('\n').filter((l) => l.trim());
  if (ran.code !== 0 || lines.length !== commands.length) throw new Error('명령을 가르지 못했어요.');
  return lines.map((l) => JSON.parse(l) as ParsedCommand);
}

export const parseCommand = async (command: string, o: Pick<RunOptions, 'exe' | 'env'>): Promise<ParsedCommand> => (await parseCommands([command], o))[0]!;

// 진행 표시는 첫 줄에서 끈다. 새 프로필의 첫 cmdlet(New-Object 도)이 모듈을 준비하며 진행 표시를 내면,
// PowerShell 은 그때부터 stderr 를 CLIXML 로 적어 오류 글까지 XML·옛 코드 페이지가 된다.
const SYSTEM_AUTOLOAD = `
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$OutputEncoding = [Console]::OutputEncoding
$env:PSModulePath = "$PSHOME\\Modules"
`;

const INVOKE = `
${READ_COMMAND}
$ErrorActionPreference = 'Continue'
$global:ok = $true
try { & ([System.Management.Automation.ScriptBlock]::Create($text + [char]10 + '$global:ok = $?')) | Microsoft.PowerShell.Core\\Out-Default }
catch { [Console]::Error.WriteLine($_.ToString()); exit 1 }
if ($global:LASTEXITCODE) { exit $global:LASTEXITCODE }
if (-not $global:ok) { exit 1 }
exit 0
`;

/**
 * `locked` 는 폰 승인 없이 도는 명령: 모듈 자동 로드를 끄고 분류표의 모듈만 올린다.
 * 승인한 명령은 시스템 폴더의 모듈을 그때 올릴 수 있다.
 */
export function runCommand(command: string, o: RunOptions & { locked: boolean; modules: readonly string[] }): Promise<Ran> {
  return run((o.locked ? lockedSettings(o.modules) : SYSTEM_AUTOLOAD) + INVOKE, [command], o);
}
