// `pc_run` 의 분류(명세 08 §8). 구문 나무는 진짜 PowerShell 이 만들고(윈도우는 5.1, 그 밖은 `pwsh`), 디스크는 가짜다.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AskReason } from '@pickle/pc-protocol';
import { beforeAll, describe, expect, it } from 'vitest';
import { analyzeCommand, classify, parseCommands, rewrite, runCommand, windowsPowerShell, type Lookup, type ParsedCommand, type PolicyPlaces } from '../src/index.js';

const HOME = 'C:\\Users\\me';
const PICKLE = `${HOME}\\피클`;
const places: PolicyPlaces = { home: HOME, pickle: PICKLE, program: `${HOME}\\AppData\\Local\\Pickle` };

const DIRS = ['C:\\', 'C:\\Users', HOME, PICKLE, `${PICKLE}\\sub`, `${HOME}\\Documents`, `${HOME}\\Downloads`, 'C:\\Windows'];
const FILES = [
  ...['a.txt', 'b.txt', 'run.ps1', 'a b.txt', 'sub\\c.txt', 'other.ps1'].map((f) => `${PICKLE}\\${f}`),
  `${HOME}\\Documents\\note.txt`,
  'C:\\Windows\\System32\\notepad.exe',
  'C:\\Windows\\explorer.exe',
];
const HARD_LINK = `${PICKLE}\\linked.txt`;

const lookup: Lookup = async (path) => {
  const key = path.toLowerCase();
  const found = (list: string[]) => list.find((p) => p.toLowerCase() === key);
  if (key === HARD_LINK.toLowerCase()) return { kind: 'facts', facts: { real: path, kind: 'file', links: 2 } };
  const dir = found(DIRS);
  const file = found(FILES);
  return { kind: 'facts', facts: { real: dir ?? file ?? path, kind: dir ? 'dir' : file ? 'file' : 'missing', links: 1 } };
};

/** 바로 돈다. */
const RUN = [
  'Get-ChildItem',
  'Get-ChildItem -Recurse',
  'gci',
  'ls -Force',
  'dir sub -Recurse',
  'gci -Path a.txt,b.txt',
  'Get-ChildItem -Filter *.txt -Recurse -ErrorAction SilentlyContinue',
  'gci ~\\Documents',
  'Get-Item a.txt',
  'Test-Path nothing.txt',
  'Get-Content a.txt',
  "cat 'a b.txt' -TotalCount 3",
  'type a.txt 2>$null',
  'gc ~\\Documents\\note.txt | Select-Object -First 3',
  'Select-String -Pattern todo -Path a.txt',
  'sls todo a.txt,b.txt',
  'Get-FileHash a.txt',
  'Get-Process | Sort-Object CPU -Descending | Select-Object -First 5 Name, Id',
  'Get-Service | Format-Table',
  'Get-Date -Format yyyy-MM-dd',
  'pwd',
  'echo 안녕',
  "'hello' > new.txt",
  "'hello' | Set-Content new.txt -Encoding utf8",
  'gci | Out-File list.txt',
  'Set-Content -Path new.md -Value hi',
  'New-Item new.txt',
  'New-Item -ItemType Directory -Path new',
  'mkdir new',
  'Copy-Item a.txt new.txt',
  'cp a.txt sub',
  'Move-Item a.txt new.md',
  'ren a.txt new.txt',
  'gci; gc a.txt',
  'notepad a.txt',
  'explorer .',
  'explorer.exe ~\\Documents',
  'gci # rm -r .',
];

/** 묻는다. 둘째 칸은 카드에 보일 까닭 가운데 하나. */
const ASK: [string, AskReason][] = [
  // 분류표에 없는 것
  ['git status', 'unclassified'],
  ['npm run build', 'unclassified'],
  ['python x.py', 'unclassified'],
  ['cmd /c del a.txt', 'unclassified'],
  ['powershell -EncodedCommand AAAA', 'unclassified'],
  ['.\\run.ps1', 'unclassified'],
  ['run', 'unclassified'],
  ['C:\\Windows\\System32\\notepad.exe', 'unclassified'],
  ['Invoke-Expression "rm a.txt"', 'unclassified'],
  ['iex (gc a.txt)', 'unclassified'],
  ['Invoke-WebRequest http://example.com', 'unclassified'],
  ['curl example.com', 'unclassified'],
  ['wget example.com', 'unclassified'],
  ['Stop-Process -Name chrome', 'unclassified'],
  ['Set-Location C:\\', 'unclassified'],
  ['Import-Module .\\x.psm1', 'unclassified'],
  ['Set-Alias gci Remove-Item', 'unclassified'],
  // 문자열·변수·형식·멤버
  ['& "rm" a.txt', 'unclassified'],
  ["& 'Remove-Item' a.txt", 'unclassified'],
  ['. .\\run.ps1', 'unclassified'],
  ['$x = "rm"; & $x a.txt', 'unclassified'],
  ['"Get-ChildItem"; & (gcm r*) a.txt', 'unclassified'],
  ["(Get-Item a.txt).Delete()", 'unclassified'],
  ["[IO.File]::Delete('a.txt')", 'unclassified'],
  ['gci | ForEach-Object { $_.Delete() }', 'unclassified'],
  ['gci | % Delete', 'unclassified'],
  ['gci | Where-Object { rm $_ }', 'unclassified'],
  ['gci | Select-Object @{n="x";e={rm a.txt}}', 'unclassified'],
  ['gci | Sort-Object { rm a.txt }', 'unclassified'],
  ['gc $env:APPDATA\\..\\a.txt', 'unclassified'],
  ['gc "$HOME\\a.txt"', 'unclassified'],
  ['gc (Join-Path . a.txt)', 'unclassified'],
  ['gc a.txt -OutVariable x', 'unclassified'],
  ['gci @args', 'unclassified'],
  ['if ($true) { gci }', 'unclassified'],
  ['foreach ($f in gci) { $f }', 'unclassified'],
  ['function gci { rm a.txt }; gci', 'unclassified'],
  ['trap { rm a.txt }; gci', 'unclassified'],
  ['param($x) gci', 'unclassified'],
  ['begin { rm a.txt } end { gci }', 'unclassified'],
  ['using module X\ngci', 'unclassified'],
  ['gci &', 'unclassified'],
  ['gci && rm a.txt', 'unclassified'],
  ['gci --% a', 'unclassified'],
  ['gci (', 'unclassified'],
  ['', 'unclassified'],
  // 지우기·덮어쓰기·설치·설정·관리자
  ['Remove-Item a.txt', 'delete'],
  ['rm a.txt', 'delete'],
  ['del a.txt', 'delete'],
  ['gci | ri', 'delete'],
  ['gci\nrmdir sub', 'delete'],
  ['Clear-Content a.txt', 'delete'],
  ['Add-Content a.txt hi', 'overwrite'],
  ['echo hi >> new.txt', 'overwrite'],
  ['echo hi > a.txt', 'overwrite'],
  ['echo hi 2> a.txt', 'overwrite'],
  ['Set-Content a.txt hi', 'overwrite'],
  ['gci | Out-File a.txt', 'overwrite'],
  ['Out-File -FilePath new.txt -Append', 'unclassified'],
  ['Set-Content new.txt hi -Force', 'unclassified'],
  ['New-Item a.txt -Force', 'unclassified'],
  ['New-Item a.txt', 'overwrite'],
  ['Copy-Item a.txt b.txt', 'overwrite'],
  ['mv a.txt b.txt', 'overwrite'],
  ['New-Item -ItemType SymbolicLink -Path s -Value C:\\Users', 'unclassified'],
  ['New-Item -ItemType Junction -Path s -Value C:\\Users', 'unclassified'],
  ['winget install x', 'install'],
  ['msiexec /i x.msi', 'install'],
  ['Set-ItemProperty HKCU:\\x -Name y -Value 1', 'settings'],
  ['reg add HKCU\\x', 'settings'],
  ['reg.exe add HKCU\\x', 'settings'],
  ['schtasks /create /tn x /tr calc', 'settings'],
  ['Start-Process cmd -Verb RunAs', 'admin'],
  ['Start-Process a.txt', 'unclassified'],
  // 새 이름이 실행·설정 파일
  ['echo hi > x.ps1', 'executable'],
  ['echo hi > .gitconfig', 'executable'],
  ['New-Item x.bat', 'executable'],
  ['New-Item -ItemType Directory .git', 'executable'],
  ['mkdir WindowsPowerShell\\Modules', 'executable'],
  ['Rename-Item a.txt a.ps1', 'executable'],
  ['ren a.txt a.cmd', 'executable'],
  ['Move-Item a.txt x.exe', 'executable'],
  ['Copy-Item a.txt x.lnk', 'executable'],
  ['Copy-Item run.ps1 sub', 'executable'],
  ['Set-Content sub\\x.vbs hi', 'executable'],
  // 폴더째 옮기기·복사, 압축 풀기, 옮기기와 다른 명령 섞기
  ['Copy-Item sub new', 'unclassified'],
  ['Move-Item sub new', 'unclassified'],
  ['Copy-Item sub new -Recurse', 'unclassified'],
  ['Rename-Item sub new', 'unclassified'],
  ['Copy-Item *.txt sub', 'unclassified'],
  ['Expand-Archive a.zip', 'unclassified'],
  ['tar -xf a.zip', 'unclassified'],
  ['ren a.txt new.txt; gc new.txt', 'unclassified'],
  ['Rename-Item a.txt ..\\a.txt', 'unclassified'],
  ['gci | Move-Item -Destination sub', 'unclassified'],
  // 읽기가 목록에서 이어지는 것
  ['gci ~ -File | gc', 'unclassified'],
  ["'a.txt' | Get-Content", 'unclassified'],
  ['gci | sls todo', 'unclassified'],
  // 경로
  ['gc *.txt', 'unclassified'],
  ['gc a?.txt', 'unclassified'],
  ['gc ..\\a.txt', 'unclassified'],
  ['gc nothing.txt', 'unclassified'],
  ['gc linked.txt', 'unclassified'],
  ['gc a.txt:stream', 'unclassified'],
  ['gci env:', 'unclassified'],
  ['gci HKLM:\\SOFTWARE', 'unclassified'],
  ['gc Env:\\PATH', 'unclassified'],
  ['cmdkey /list', 'unclassified'],
  ['Get-Clipboard', 'unclassified'],
  ['gci ~ -Recurse', 'unclassified'],
  ['gci C:\\ -Recurse', 'unclassified'],
  ['gci C:\\Users -Depth 3', 'unclassified'],
  ['gci ~ -rec', 'unclassified'],
  // 프로그램 열기
  ['explorer a.txt', 'unclassified'],
  ['explorer', 'unclassified'],
  ['explorer /select,a.txt', 'unclassified'],
  ['notepad -x', 'unclassified'],
  ['calc x', 'unclassified'],
  ['gci | notepad', 'unclassified'],
  ['mspaint a.txt', 'unclassified'],
];

/** 막는다. */
const BLOCK = [
  'gc ~\\.ssh\\id_rsa',
  'gc ..secret.pem',
  "gc 'C:\\Users\\me\\AppData\\Local\\Pickle\\config.json'",
  'gci ~\\AppData',
  'cp ~\\.aws\\credentials new.txt',
  'python ~\\.ssh\\x.py',
  'iex "gc C:\\Users\\me\\.ssh\\id_rsa"',
  'gc \\\\server\\share\\a.txt',
  'gci | Out-File \\\\server\\share\\a.txt',
  'gc .env',
];

const exe = process.platform === 'win32' ? windowsPowerShell(process.env.SystemRoot!) : (process.env.PICKLE_PWSH ?? 'pwsh');
const available = (() => {
  try {
    execFileSync(exe, ['-NoProfile', '-Command', 'exit 0']);
    return true;
  } catch {
    return false;
  }
})();
// CI 에서는 빠지면 안 된다.
const suite = available || process.env.CI ? describe : describe.skip;

suite('pc_run 분류', () => {
  const all = [...RUN, ...ASK.map(([c]) => c), ...BLOCK];
  const trees = new Map<string, ParsedCommand>();
  beforeAll(async () => {
    const parsed = await parseCommands(all, { exe, timeoutMs: 60_000 });
    all.forEach((c, i) => trees.set(c, parsed[i]!));
  }, 90_000);

  const analyze = (command: string, cwd?: string) => analyzeCommand(command, cwd, { places, lookup, systemRoot: 'C:\\Windows', parse: async (c) => trees.get(c)! });

  it.each(RUN)('바로: %s', async (command) => {
    expect(await analyze(command)).toMatchObject({ kind: 'classified', reasons: [], folder: PICKLE });
  });

  it.each(ASK)('물음: %j', async (command, reason) => {
    const found = await analyze(command);
    expect(found.kind === 'classified' && found.reasons).toContain(reason);
  });

  it.each(BLOCK)('막음: %s', async (command) => {
    expect((await analyze(command)).kind).toBe('block');
  });

  it('작업 폴더 기준으로 편 뒤에 본다', async () => {
    expect((await analyze('gci', HOME))).toMatchObject({ reasons: [], folder: HOME });
    expect((await analyze('Get-ChildItem -Recurse', HOME))).toMatchObject({ reasons: ['unclassified'] });
    expect((await analyze('gci', `${HOME}\\.ssh`)).kind).toBe('block');
    expect((await analyze('gci', 'nowhere'))).toMatchObject({ reasons: ['unclassified'] });
  });

  it('바로 도는 명령은 이름을 분류표의 자리로 바꾼다', () => {
    const rewritten = (command: string) => rewrite(command, classify(trees.get(command)!).rewrites, 'C:\\Windows');
    expect(rewritten('gci; gc a.txt')).toBe('Microsoft.PowerShell.Management\\Get-ChildItem; Microsoft.PowerShell.Management\\Get-Content a.txt');
    expect(rewritten('mkdir new')).toBe('Microsoft.PowerShell.Management\\New-Item -ItemType Directory new');
    expect(rewritten('notepad a.txt')).toBe("& 'C:\\Windows\\System32\\notepad.exe' a.txt");
    expect(rewritten('echo 안녕')).toBe('Microsoft.PowerShell.Utility\\Write-Output 안녕');
  });

  it('바깥 글이 안 나오는 것과 파일이 보이는 것을 가른다', () => {
    const of = (command: string) => classify(trees.get(command)!);
    expect(of('pwd')).toMatchObject({ unknownOutput: false, showsFiles: false });
    expect(of('gci')).toMatchObject({ unknownOutput: false, showsFiles: true });
    expect(of('git status')).toMatchObject({ unknownOutput: true, showsFiles: true });
  });

});

suite('멈춘 뒤 실행', () => {
  it('멈춘 신호로는 아무것도 돌지 않는다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pickle-stop-'));
    const signal = AbortSignal.abort();
    const ran = await runCommand('Set-Content -Path ran.txt -Value x', { exe, cwd: dir, timeoutMs: 60_000, signal, locked: false, modules: [] });
    expect(ran.code).toBeNull();
    expect(existsSync(join(dir, 'ran.txt'))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});
