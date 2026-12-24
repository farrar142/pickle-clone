// 윈도우 러너에서만: 설치 → 창 없이 시작 → 「피클 지우기」. 이 사용자의 레지스트리·시작 메뉴를 실제로 쓴다.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const HOST_KEY = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.pickle.pc';

const query = (...args: string[]): string | null => {
  const r = spawnSync('reg.exe', ['query', ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
};
const ps = (command: string): string => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`], { encoding: 'utf8' }).trim();
const script = (...args: string[]) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ...args], { stdio: 'inherit', timeout: 60_000 }).status;

describe.skipIf(process.platform !== 'win32' || !process.env.PC_E2E)('설치와 지우기', () => {
  // 공백·한글이 든 곳에 푼다.
  const unzipped = mkdtempSync(join(tmpdir(), '피클 설치 '));
  const program = join(process.env.LOCALAPPDATA ?? '', 'Pickle');
  const menu = () => join(ps("[Environment]::GetFolderPath('Programs')"), '피클');
  const processes = (): number => Number(ps(`@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${program}\\', 'OrdinalIgnoreCase') }).Count`));
  const mine = join(homedir(), '피클', '지우면 안 되는 것.txt');
  const stray = join(program, '내 메모.txt');

  afterAll(() => {
    for (const path of [unzipped, mine, stray]) rmSync(path, { recursive: true, force: true });
  });

  it('설치하면 돌고 시작에 등록되며, 지우면 만든 것만 사라진다', async () => {
    execFileSync(process.execPath, [fileURLToPath(new URL('../installer/pack.mjs', import.meta.url)), unzipped], { stdio: 'inherit' });
    expect(script(join(unzipped, 'install.ps1'), '-NoRegister', '-NoOpen')).toBe(0);

    await vi.waitFor(() => expect(readFileSync(join(program, 'agent.log'), 'utf8')).toContain('시작 '), { timeout: 30_000, interval: 200 });
    expect(processes()).toBeGreaterThan(0);
    expect(query(RUN_KEY, '/v', 'Pickle')).toContain('conhost.exe');
    expect(query(HOST_KEY, '/ve')).toContain(join(program, 'bridge', 'com.pickle.pc.json'));
    expect(readdirSync(menu()).sort()).toEqual(['피클 PC 등록.lnk', '피클 지우기.lnk'].sort());

    // 다시 깔아도 된다(돌고 있는 것을 멈추고 덮는다).
    expect(script(join(unzipped, 'install.ps1'), '-NoRegister', '-NoOpen')).toBe(0);

    writeFileSync(mine, '내 파일');
    writeFileSync(stray, '설치가 만들지 않은 것');
    expect(script(join(program, 'uninstall.ps1'), '-Quiet')).toBe(0);

    expect(processes()).toBe(0);
    expect(query(RUN_KEY, '/v', 'Pickle')).toBeNull();
    expect(query(HOST_KEY)).toBeNull();
    expect(existsSync(menu())).toBe(false);
    expect(readdirSync(program)).toEqual(['내 메모.txt']);
    expect(existsSync(mine)).toBe(true);
  }, 180_000);

  it('파일이 바뀐 zip 은 깔지 않는다', () => {
    writeFileSync(join(unzipped, 'extension', 'background.js'), '// 바뀐 것');
    expect(script(join(unzipped, 'install.ps1'), '-NoRegister', '-NoOpen')).not.toBe(0);
    expect(query(RUN_KEY, '/v', 'Pickle')).toBeNull();
  }, 60_000);
});
