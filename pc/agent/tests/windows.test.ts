// 윈도우에서만 볼 수 있는 것: 정션·심볼릭 링크·하드 링크·장치 이름·짧은 이름·받음 표시·드라이브 종류(명세 08 §9·§18).
import { link, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PcCall, PcInput, PcToolName } from '@pickle/pc-protocol';
import type { PcRuntime } from '@pickle/pc-protocol/agent';
import { FakePhone } from '@pickle/pc-protocol/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWindowsRuntime, loadPlaces, powershell, windowsInfo, type PolicyPlaces } from '../src/index.js';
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
