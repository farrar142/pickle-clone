// 윈도우에서만 볼 수 있는 것: 정션·심볼릭 링크·하드 링크·장치 이름·짧은 이름·받음 표시·드라이브 종류(명세 08 §9·§18).
import { mkdtempSync, rmSync } from 'node:fs';
import { link, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PcCall, PcInput, PcToolName } from '@pickle/pc-protocol';
import type { PcRuntime } from '@pickle/pc-protocol/agent';
import { FakePhone } from '@pickle/pc-protocol/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AgentState, createLookup, createRunExecutor, createWindowsRuntime, loadPlaces, parseCommand, powershell, windowsDrives, windowsInfo, windowsPowerShell, type PolicyPlaces } from '../src/index.js';
import { MODULES } from '../src/command/classify.js';
import { decodeOutput } from '../src/command/execute.js';
import { runCommand } from '../src/command/powershell.js';
import { tempDir } from './disk.js';

describe.skipIf(process.platform !== 'win32')('윈도우의 경로', { timeout: 30_000 }, () => {
  const dir = tempDir();
  const phone = new FakePhone();
  let places: PolicyPlaces;
  let runtime: PcRuntime;
  let home: string;
  let pickle: string;
  let outside: string;
  let seq = 0;

  const call = (tool: PcToolName, input: PcInput, level: PcCall['level'] = 'ask_when_needed'): PcCall => ({ id: `c${++seq}`, taskId: 't', seq, tool, input, level, tainted: false });
  /** `done`·`ask`·막은 까닭. */
  async function outcome(tool: PcToolName, input: PcInput, level?: PcCall['level']): Promise<string> {
    const r = await runtime.handle(call(tool, input, level));
    return r.status === 'blocked' ? r.code : r.status === 'done' && !r.ok ? `실패: ${r.output.text}` : r.status;
  }

  beforeAll(async () => {
    const fake = join(dir.path, 'home');
    outside = join(dir.path, 'outside');
    await mkdir(join(fake, '.config'), { recursive: true });
    await mkdir(outside, { recursive: true });
    places = await loadPlaces({ home: fake, localAppData: join(fake, 'AppData', 'Local') });
    ({ home, pickle } = places);
    await writeFile(join(home, '.config', 'secret.txt'), 'fake');
    await writeFile(join(outside, 'a.txt'), 'outside');
    runtime = createWindowsRuntime({ places, stateDir: join(places.program, 'state'), pcId: 'pc', userId: 'u', phonePublicKey: phone.publicKey });
    runtime.acceptCap(phone.cap('pc', 'u', 'ask_when_needed'));
    // 첫 PowerShell 기동은 느리다.
    await outcome('pc_list', { path: '.' });
  }, 60_000);
  afterAll(dir.remove);

  it('「피클」 폴더에 쓰고 읽고 지우기는 묻는다', async () => {
    expect(await outcome('pc_write', { path: 'note.txt', content: '안녕' })).toBe('done');
    expect(await readFile(join(pickle, 'note.txt'), 'utf8')).toBe('안녕');
    expect(await outcome('pc_write', { path: 'note.txt', content: '!', append: true })).toBe('done');
    expect(await outcome('pc_read', { path: 'NOTE.TXT' })).toBe('done');
    expect(await outcome('pc_write', { path: 'a.ps1', content: 'x' })).toBe('ask');
    const request = call('pc_delete', { path: 'note.txt' });
    const first = await runtime.handle(request);
    if (first.status !== 'ask') throw new Error(first.status);
    expect(await runtime.handle({ ...request, approval: phone.approve('pc', request, first.ask) })).toMatchObject({ status: 'done', ok: true });
  });

  it('정션·심볼릭 링크는 가리키는 곳으로 본다', async () => {
    await symlink(join(home, '.config'), join(pickle, 'junction'), 'junction');
    await symlink(outside, join(pickle, 'out'), 'junction');
    await symlink(join(home, '.config', 'secret.txt'), join(pickle, 'sym.txt'), 'file');
    expect(await outcome('pc_read', { path: 'junction\\secret.txt' })).toBe('secret_path');
    expect(await outcome('pc_write', { path: 'junction\\new.txt', content: 'x' })).toBe('secret_path');
    expect(await outcome('pc_read', { path: 'sym.txt' })).toBe('secret_path');
    expect(await outcome('pc_read', { path: 'out\\a.txt' }, 'ask_always')).toBe('ask');
    expect(await outcome('pc_write', { path: 'out\\a.txt', content: 'x' })).toBe('ask');
    // 훑을 때는 링크를 따라가지 않는다.
    const found = await runtime.handle(call('pc_search', { path: '.', text: 'fake' }));
    expect(found).toMatchObject({ status: 'done', output: { text: expect.stringContaining('0건') } });
  });

  it('네트워크를 가리키는 링크는 따라가기 전에 막는다', async () => {
    await symlink('\\\\localhost\\c$', join(pickle, 'unc'), 'dir');
    expect(await outcome('pc_list', { path: 'unc' })).toBe('network_path');
  });

  it('하드 링크는 「피클」 폴더 안이어도 묻는다', async () => {
    await link(join(outside, 'a.txt'), join(pickle, 'hard.txt'));
    expect(await outcome('pc_read', { path: 'hard.txt' })).toBe('ask');
    expect(await outcome('pc_write', { path: 'hard.txt', content: 'x' })).toBe('ask');
  });

  it('짧은 이름·대소문자', async () => {
    const short = await powershell(`(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${join(home, '.config').replaceAll("'", "''")}').ShortPath`);
    // 러너의 시스템 드라이브는 8.3 이름이 켜져 있다. 꺼졌으면 이 시험은 아무것도 보지 못한다.
    expect(short).toContain('~');
    expect(await outcome('pc_read', { path: `${short}\\secret.txt` })).toBe('secret_path');
    expect(await outcome('pc_read', { path: join(home, '.CONFIG', 'secret.txt') })).toBe('secret_path');
  }, 30_000);

  it.each(['CON', 'nul.txt', 'a.txt:stream', 'x. ', '\\\\?\\C:\\Windows'])('장치·스트림 이름 %j', async (path) => {
    expect(await outcome('pc_write', { path, content: 'x' })).toMatch(/bad_path|network_path/);
  });

  it('없는 드라이브', async () => {
    expect(await outcome('pc_list', { path: 'Q:\\' })).toBe('bad_path');
  });

  it('「인터넷에서 받음」 표시가 있으면 오염', async () => {
    await writeFile(join(pickle, 'web.txt'), 'x');
    await writeFile(`${join(pickle, 'web.txt')}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
    const r = await runtime.handle({ ...call('pc_read', { path: 'web.txt' }), taskId: 'web' });
    expect(r).toMatchObject({ status: 'done', tainted: true, pcRead: true });
  });

  it('PC 정보', async () => {
    expect(await windowsInfo('disks')).toContain('C:\\');
    expect(await windowsInfo('system')).toContain('CPU');
  }, 30_000);
});

describe.skipIf(process.platform !== 'win32')('윈도우의 pc_run', { timeout: 30_000 }, () => {
  const dir = tempDir();
  const phone = new FakePhone();
  let places: PolicyPlaces;
  let runtime: PcRuntime;
  let seq = 0;

  const call = (command: string, extra: PcInput = {}): PcCall => ({ id: `r${++seq}`, taskId: `run${seq}`, seq, tool: 'pc_run', input: { command, explain: '시험', ...extra }, level: 'ask_when_needed', tainted: false });
  const run = (command: string, extra?: PcInput) => runtime.handle(call(command, extra));
  /** 물음이면 폰이 승인한 뒤의 답. */
  async function approved(command: string, extra?: PcInput) {
    const request = call(command, extra);
    const first = await runtime.handle(request);
    if (first.status !== 'ask') throw new Error(`묻지 않았다: ${first.status}`);
    return runtime.handle({ ...request, approval: phone.approve('pc', request, first.ask) });
  }
  const text = (r: Awaited<ReturnType<typeof run>>) => (r.status === 'done' ? r.output.text : r.status);
  const processes = (marker: string) => powershell(`@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${marker}*' -and $_.ProcessId -ne $PID }).Count`);

  beforeAll(async () => {
    const home = join(dir.path, 'home');
    await mkdir(home, { recursive: true });
    places = await loadPlaces({ home, localAppData: join(home, 'AppData', 'Local') });
    await writeFile(join(places.pickle, 'note.txt'), '안녕\n둘째 줄\n');
    runtime = createWindowsRuntime({ places, stateDir: join(places.program, 'state'), pcId: 'pc', userId: 'u', phonePublicKey: phone.publicKey });
    runtime.acceptCap(phone.cap('pc', 'u', 'ask_when_needed'));
    await run('pwd');
  }, 60_000);
  afterAll(dir.remove);

  // 「똠 한글」. CP949 의 「똠」은 KS X 1001 밖이다.
  const ENCODINGS = {
    'utf8.txt': Buffer.from('똠 한글', 'utf8'),
    'utf8bom.txt': Buffer.from('\uFEFF똠 한글', 'utf8'),
    'cp949.txt': Buffer.from([0x8c, 0x63, 0x20, 0xc7, 0xd1, 0xb1, 0xdb]),
    'utf16.txt': Buffer.from('\uFEFF똠 한글', 'utf16le'),
  };

  it('새 프로필의 첫 실행에도 진행 표시가 출력에 섞이지 않고 오류 글은 남는다', async () => {
    const profile = mkdtempSync(join(tmpdir(), 'pickle-profile-'));
    for (const [at, locked] of [false, true].entries()) {
      const env = { ...process.env, USERPROFILE: profile, LOCALAPPDATA: profile, APPDATA: profile, PSModuleAnalysisCachePath: join(profile, `cache-${at}`) };
      const ran = await runCommand('Get-Date -Year 2001; Write-Error "시험 오류 글"', { exe: windowsPowerShell(process.env.SystemRoot!), env, timeoutMs: 60_000, locked, modules: MODULES });
      const output = decodeOutput(ran.output);
      expect(output).toContain('2001');
      expect(output).toContain('시험 오류 글');
      expect(output).not.toContain('CLIXML');
      expect(output).not.toContain('<Objs');
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  });

  it('확인한 승인이 없으면 승인 자리가 채워져 와도 허락받은 명령으로 돌지 않는다', async () => {
    const keep = join(places.pickle, 'keep.txt');
    await writeFile(keep, 'x');
    const systemRoot = process.env.SystemRoot!;
    const exe = windowsPowerShell(systemRoot);
    const execute = createRunExecutor({ places, lookup: createLookup(windowsDrives()), systemRoot, parse: (c) => parseCommand(c, { exe }), state: new AgentState(join(places.program, 'other')), downloaded: async () => false, exe });
    const request = { ...call('Remove-Item keep.txt'), approval: { nonce: 'x', signature: 'junk' } };
    expect(await execute(request, { signal: new AbortController().signal, tainted: false })).toMatchObject({ ok: false });
    expect(await readFile(keep, 'utf8')).toBe('x');
  });

  it('네 인코딩의 한글: 파일 도구는 다 읽고, PowerShell 5.1 은 BOM 이 없으면 시스템 코드 페이지로 읽는다', async () => {
    const folder = join(places.pickle, 'enc');
    await mkdir(folder, { recursive: true });
    for (const [name, content] of Object.entries(ENCODINGS)) await writeFile(join(folder, name), content);
    const tool = async (t: PcToolName, input: PcInput) => text(await runtime.handle({ ...call(''), tool: t, input }));
    const seen: Record<string, string> = {};
    for (const name of Object.keys(ENCODINGS)) {
      expect(await tool('pc_read', { path: join(folder, name) }), name).toBe('똠 한글');
      seen[`Get-Content ${name}`] = text(await run(`Get-Content ${name}`, { cwd: folder })).trim();
      seen[`Select-String ${name}`] = text(await run(`Select-String -Path ${name} -Pattern .`, { cwd: folder })).trim();
    }
    const found = await tool('pc_search', { path: folder, text: '똠 한글' });
    for (const name of Object.keys(ENCODINGS)) expect(found).toContain(`${name}:1: 똠 한글`);
    await tool('pc_write', { path: join(folder, '표.csv'), content: '이름,점수\n' });
    seen['Get-Content 표.csv'] = text(await run('Get-Content 표.csv', { cwd: folder })).trim();
    console.log(seen);
    expect(seen).toMatchObject({ 'Get-Content utf8bom.txt': '똠 한글', 'Get-Content utf16.txt': '똠 한글', 'Get-Content 표.csv': '이름,점수' });
    expect(seen['Get-Content utf8.txt']).not.toBe('똠 한글');
  });

  it('분류표의 명령이 잠근 설정에서 모두 돈다', async () => {
    const command = [
      'gci -Force | Sort-Object Name | Select-Object -First 3 Name',
      'Get-Item note.txt | Format-List Name',
      'Test-Path note.txt',
      'Resolve-Path note.txt | Format-Table',
      'Get-Content note.txt | Measure-Object -Line',
      'Get-FileHash note.txt | ConvertTo-Json',
      'Get-Process | Group-Object ProcessName | Select-Object -First 1 | Out-String',
      'Get-Service | Select-Object -First 1 Name',
      'Get-Date -Format yyyy',
      'Get-Location',
      'echo 끝까지',
    ].join('\n');
    const r = await run(command);
    expect(text(r)).toContain('끝까지');
    expect(r).toMatchObject({ status: 'done', ok: true, tainted: false, pcRead: true });
    // 표 뒤에 섞이면 PowerShell 이 빈 줄로 그린다. 따로 돌린다.
    expect(text(await run('Select-String -Pattern 둘째 -Path note.txt'))).toContain(':2:둘째 줄');
  });

  it('새 파일·폴더는 바로 만든다', async () => {
    for (const command of ["'안녕' > made.txt", 'mkdir 새폴더', 'Copy-Item made.txt 새폴더', 'ren 새폴더\\made.txt other.txt', "'x' | Set-Content 새폴더\\set.txt", 'gci | Out-File list.txt']) {
      expect(await run(command), command).toMatchObject({ status: 'done', ok: true });
    }
    expect(await readFile(join(places.pickle, '새폴더', 'other.txt'), 'utf16le')).toContain('안녕');
  });

  it('지우기는 승인 뒤에만, 승인한 명령의 결과는 바깥 글', async () => {
    await writeFile(join(places.pickle, 'bye.txt'), 'x');
    expect(await approved('Remove-Item bye.txt; cmd /c echo 지웠다')).toMatchObject({ status: 'done', ok: true, tainted: true, pcRead: true });
    await expect(readFile(join(places.pickle, 'bye.txt'))).rejects.toThrow();
  });

  it('승인한 명령은 시스템 모듈을 올려 쓴다', async () => {
    const r = await approved('Compress-Archive note.txt a.zip; Expand-Archive a.zip out; gc out\\note.txt -Encoding utf8');
    expect(text(r)).toContain('둘째 줄');
  });

  it('PC 프로그램의 값은 물려주지 않고, 실패한 코드는 알린다', async () => {
    process.env.PICKLE_FAKE_TOKEN = 'fake-token-value';
    try {
      const r = await approved('cmd /c set; cmd /c exit 3');
      expect(text(r)).not.toContain('fake-token-value');
      expect(r).toMatchObject({ status: 'done', ok: false });
      expect(text(r)).toContain('끝난 코드 3');
    } finally {
      delete process.env.PICKLE_FAKE_TOKEN;
    }
  });

  it('시간이 지나면 프로세스 나무를 끝낸다', async () => {
    const r = await approved('powershell -NoProfile -Command "Start-Sleep 600 # pickle-timeout"', { timeout: 3 });
    expect(text(r)).toContain('3초가 지나 끝냈어요');
    await vi.waitFor(async () => expect(await processes('pickle-timeout')).toBe('0'), { timeout: 15_000, interval: 500 });
  });

  it('멈추면 프로세스 나무를 끝낸다', async () => {
    const request = call('powershell -NoProfile -Command "Start-Sleep 600 # pickle-stop"');
    const first = await runtime.handle(request);
    if (first.status !== 'ask') throw new Error(first.status);
    const running = runtime.handle({ ...request, approval: phone.approve('pc', request, first.ask) });
    await vi.waitFor(async () => expect(await processes('pickle-stop')).not.toBe('0'), { timeout: 15_000, interval: 500 });
    runtime.cancel(request.id);
    expect(await running).toMatchObject({ status: 'rejected', code: 'stopped' });
    await vi.waitFor(async () => expect(await processes('pickle-stop')).toBe('0'), { timeout: 15_000, interval: 500 });
  });
});
