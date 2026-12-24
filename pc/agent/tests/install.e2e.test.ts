// 윈도우 러너에서만: 설치 파일로 깔기 → 창 없이 시작 → 덮어 깔기 → 제거. 이 사용자의 레지스트리·시작 메뉴를 실제로 쓴다.
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { saveConfig } from '../src/app/config.js';

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const APP_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{7D0C5F0E-3B2A-4C8E-9E57-1A6B2C4D9F10}_is1';
const HOST_KEY = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.pickle.pc';

const query = (...args: string[]): string | null => {
  const r = spawnSync('reg.exe', ['query', ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
};
const ps = (command: string): string => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`], { encoding: 'utf8' }).trim();
const script = (...args: string[]) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ...args], { stdio: 'inherit', timeout: 60_000 }).status;

describe.skipIf(process.platform !== 'win32' || !process.env.PC_E2E)('설치와 지우기', () => {
  // 공백·한글이 든 곳에서 만든다.
  const built = mkdtempSync(join(tmpdir(), '피클 설치 '));
  const payload = join(built, 'payload');
  const program = join(process.env.LOCALAPPDATA ?? '', 'Pickle');
  const menu = () => join(ps("[Environment]::GetFolderPath('Programs')"), '피클');
  const processes = (): number => Number(ps(`@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${program}\\', 'OrdinalIgnoreCase') }).Count`));
  const mine = join(homedir(), '피클', '지우면 안 되는 것.txt');
  const stray = join(program, '내 메모.txt');
  const setup = () => {
    const { status } = spawnSync(join(built, 'pickle-setup.exe'), ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], { stdio: 'inherit', timeout: 90_000 });
    const log = join(tmpdir(), 'pickle-setup.log');
    if (status !== 0 && existsSync(log)) console.log(readFileSync(log, 'latin1'));
    return status;
  };
  const gone = () =>
    vi.waitFor(
      () => {
        expect(query(APP_KEY)).toBeNull();
        expect(existsSync(program) ? readdirSync(program).filter((name) => name !== '내 메모.txt') : []).toEqual([]);
      },
      { timeout: 60_000, interval: 500 },
    );

  beforeAll(() => {
    expect(script(fileURLToPath(new URL('../installer/build-setup.ps1', import.meta.url)), built)).toBe(0);
  }, 240_000);

  afterAll(() => {
    for (const path of [built, mine, stray]) rmSync(path, { recursive: true, force: true });
  });

  it('설치한 창의 PATH 를 PC 프로그램이 물려받지 않는다', async () => {
    // 개발 도구 셸처럼 PATH 앞에 확장자 없는 `notepad` 가 있는 폴더를 둔다.
    const tools = join(built, 'shell-tools');
    mkdirSync(tools);
    writeFileSync(join(tools, 'notepad'), '#!/bin/sh\n');
    const before = process.env.PATH;
    process.env.PATH = `${tools};${before}`;
    try {
      expect(setup()).toBe(0);
    } finally {
      process.env.PATH = before;
    }
    const log = () => readFileSync(join(program, 'agent.log'), 'utf8');
    await vi.waitFor(() => expect(log()).toContain('PATH '), { timeout: 30_000, interval: 200 });
    expect(log().toLowerCase()).not.toContain('shell-tools');
    expect(log().toLowerCase()).toContain('system32');
    expect(script(join(program, 'uninstall.ps1'), '-Quiet')).toBe(0);
    await gone();
  }, 180_000);

  it('옛 설치 위에 깔고 다시 덮어도 등록이 남고, 「앱 제거」로 만든 것만 사라진다', async () => {
    // 옛 zip 설치: 같은 `install.ps1` 을 바로 돌린 것.
    expect(script(join(payload, 'install.ps1'), '-NoRegister', '-NoOpen')).toBe(0);
    const { privateKey } = generateKeyPairSync('ed25519');
    saveConfig(program, { baseUrl: 'http://127.0.0.1:9', pcId: 'pc', userId: 'u', name: '내 PC', displayName: '나', phonePublicKey: 'k', cap: null, privateKey } as never);
    const registered = readFileSync(join(program, 'config.json'), 'utf8');

    expect(setup()).toBe(0);
    expect(setup()).toBe(0);
    expect(readFileSync(join(program, 'config.json'), 'utf8')).toBe(registered);
    await vi.waitFor(() => expect(readFileSync(join(program, 'agent.log'), 'utf8')).toContain('시작 '), { timeout: 30_000, interval: 200 });
    expect(processes()).toBeGreaterThan(0);
    expect(query(APP_KEY)).toContain('피클 PC');
    expect(readdirSync(join(program, '크롬에 넣을 것'))).toEqual(['피클 확장']);
    expect(query(RUN_KEY, '/v', 'Pickle')).toContain('conhost.exe');
    expect(query(HOST_KEY, '/ve')).toContain(join(program, 'bridge', 'com.pickle.pc.json'));
    expect(readdirSync(menu()).sort()).toEqual(['피클 PC 등록.lnk', '피클 지우기.lnk'].sort());

    writeFileSync(mine, '내 파일');
    writeFileSync(stray, '설치가 만들지 않은 것');
    spawnSync(join(program, 'uninstaller', 'unins000.exe'), ['/VERYSILENT', '/SUPPRESSMSGBOXES'], { timeout: 60_000 });
    await gone();
    expect(processes()).toBe(0);
    expect(query(RUN_KEY, '/v', 'Pickle')).toBeNull();
    expect(query(HOST_KEY)).toBeNull();
    expect(existsSync(menu())).toBe(false);
    expect(existsSync(mine)).toBe(true);
  }, 240_000);

  it('시작 메뉴의 「피클 지우기」는 「앱 제거」 항목까지 지운다', async () => {
    expect(setup()).toBe(0);
    expect(script(join(program, 'uninstall.ps1'), '-Quiet')).toBe(0);
    await gone();
  }, 180_000);

  it('파일이 바뀐 묶음은 깔지 않는다', () => {
    writeFileSync(join(payload, 'extension', 'background.js'), '// 바뀐 것');
    expect(script(join(payload, 'install.ps1'), '-NoRegister', '-NoOpen')).not.toBe(0);
    expect(query(RUN_KEY, '/v', 'Pickle')).toBeNull();
  }, 60_000);
});
