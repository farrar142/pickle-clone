import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { appId } from '@pickle/pc-protocol';
import { AppGrants, checkInput, dialogPath, fileDialog, identityOf, judgeDialog, judgeWindow, type DialogAction, type ProgramFacts, type ScreenElement, type ScreenWindow } from '../src/index.js';

const program = (over: Partial<ProgramFacts> = {}): ProgramFacts => ({ path: 'C:\\Apps\\Memo\\1.2.3\\memo.exe', processName: 'memo', name: '메모', signature: 'valid', signer: 'CN="Example, Inc.", O=Example', ...over });
const window = (over: Partial<ScreenWindow> = {}): ScreenWindow => ({ id: 1, processId: 1, processStartedAt: 1, title: '', className: 'MemoWindow', integrity: 'medium', minimized: false, elsewhere: false, program: program(), ...over });
const none = { granted: () => false };

describe('프로그램 신원', () => {
  it('서명 있는 exe 는 서명자와 경로이고, 판 폴더는 견주지 않는다', () => {
    const id = (p: ProgramFacts) => appId(identityOf(p)!);
    expect(id(program({ path: 'C:\\Apps\\Memo\\1.3.0\\MEMO.exe' }))).toBe(id(program()));
    expect(id(program({ path: 'C:\\Temp\\memo.exe' }))).not.toBe(id(program()));
    expect(id(program({ signer: 'CN=Other' }))).not.toBe(id(program()));
  });

  it('꾸러미는 패밀리, 서명 없는 것은 해시, 깨진 서명은 신원이 없다', () => {
    expect(identityOf(program({ packageFamily: 'Example.Memo_abc' }))).toEqual({ kind: 'package', family: 'example.memo_abc' });
    expect(identityOf(program({ signature: 'none', signer: undefined, sha256: 'aa' }))).toMatchObject({ kind: 'file', sha256: 'aa' });
    expect(identityOf(program({ signature: 'invalid' }))).toBeNull();
    expect(identityOf(program({ signature: 'none', sha256: undefined }))).toBeNull();
  });
});

describe('창을 다뤄도 되는가', () => {
  it.each<[string, Partial<ScreenWindow>]>([
    ['관리자 창', { integrity: 'high' }],
    ['명령 창', { className: 'ConsoleWindowClass' }],
    ['파일 이름만 바꾼 PowerShell', { program: program({ originalName: 'PowerShell.EXE' }) }],
    ['브라우저', { program: program({ processName: 'chrome' }) }],
    ['폰 비추기', { program: program({ packageFamily: 'Microsoft.YourPhone_8wekyb3d8bbwe' }) }],
    ['탐색기', { className: 'CabinetWClass' }],
    ['깨진 서명', { program: program({ signature: 'invalid' }) }],
  ])('%s은 막는다', (_, over) => {
    expect(judgeWindow(window(over), { granted: () => true })).toMatchObject({ kind: 'block', code: 'screen_forbidden' });
  });

  const dir = mkdtempSync(join(tmpdir(), 'pickle-grants-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('허락이 없으면 묻고, 적으면 지나가고, 거두거나 파일이 깨지면 다시 묻는다', () => {
    const grants = new AppGrants(dir, () => 1);
    const judge = () => judgeWindow(window(), { granted: (id) => grants.has(id) });
    const asked = judge();
    expect(asked).toMatchObject({ kind: 'ask', card: { name: '메모', publisher: 'Example, Inc.', location: program().path } });
    if (asked.kind !== 'ask') return;
    grants.add(asked.card);
    expect(judge()).toMatchObject({ kind: 'granted', appId: appId(asked.card.app) });
    expect(grants.list()).toHaveLength(1);
    grants.revoke(appId(asked.card.app));
    expect(judge().kind).toBe('ask');
    grants.add(asked.card);
    writeFileSync(join(dir, 'apps.json'), '{');
    expect(judge().kind).toBe('ask');
    expect(judgeWindow(window({ program: program({ signature: 'none', signer: undefined, sha256: 'x' }) }), none)).toMatchObject({ card: { publisher: '' } });
  });
});

describe('파일 대화상자', () => {
  const element = (ref: string, over: Partial<ScreenElement>): ScreenElement => ({ ref, type: 'Button', name: '', depth: 1, rect: [0, 0, 1, 1], enabled: true, pressable: true, ...over });
  const places = { home: 'C:\\Users\\fake', pickle: 'C:\\Users\\fake\\피클', program: 'C:\\Users\\fake\\AppData\\Local\\Pickle' };
  const elements = (value: string, focused = 'n') =>
    [element('n', { type: 'Edit', automationId: '1148', value, pressable: false }), element('ok', { automationId: '1' }), element('no', { automationId: '2' }), element('other', { automationId: 'x' })].map((e) => ({ ...e, focused: e.ref === focused }));
  const judge = (action: DialogAction, value: string, focused?: string) => {
    const list = elements(value, focused);
    return judgeDialog(fileDialog(window({ className: '#32770' }), list)!, action, list, {
      places,
      lookup: async (path) => ({ kind: 'facts', facts: { real: path, kind: path.endsWith('폴더') ? 'dir' : 'file', links: 1 } }),
      query: { taskId: 't', level: 'ask_when_needed', tainted: false },
    });
  };

  it('대화상자를 알아본다', () => {
    expect(fileDialog(window({ className: '#32770' }), elements(''))?.mode).toBe('open');
    expect(fileDialog(window(), elements(''))).toBeNull();
    expect(fileDialog(window({ className: '#32770' }), [element('a', { type: 'Edit', automationId: '1001' }), element('b', { type: 'ComboBox', automationId: 'FileNameControlHost' })])?.mode).toBe('save');
  });

  it.each(['memo.txt', '%APPDATA%\\a', 'shell:startup', 'https://example.com/a', '\\\\host\\share\\a', 'C:\\a\\*.txt', 'C:\\a\\', 'C:\\', 'C:\\a.txt:stream'])('%s 는 경로가 아니다', (value) => {
    expect(dialogPath(value)).toBeNull();
  });

  it.each<[string, DialogAction, string, string, string?]>([
    ['전체 경로 적기', { do: 'type', ref: 'n', text: 'C:\\Users\\fake\\피클\\a.txt' }, '', 'run'],
    ['상대 이름 적기', { do: 'type', ref: 'n', text: 'a.txt' }, '', 'block'],
    ['다른 칸에 적기', { do: 'type', ref: 'other', text: 'C:\\a' }, '', 'block'],
    ['취소', { do: 'press', ref: 'no' }, '', 'run'],
    ['다른 단추', { do: 'press', ref: 'other' }, 'C:\\a', 'block'],
    ['좌표 누르기', { do: 'click' }, '', 'block'],
    ['방향 키', { do: 'key', key: 'Down' }, '', 'block'],
    ['피클 폴더 파일 열기', { do: 'press', ref: 'ok' }, 'C:\\Users\\fake\\피클\\a.txt', 'run'],
    ['미리 채워진 상대 이름으로 확인', { do: 'press', ref: 'ok' }, 'a.txt', 'block'],
    ['폴더로 확인', { do: 'key', key: 'Enter' }, 'C:\\Users\\fake\\폴더', 'block'],
    ['비밀 폴더', { do: 'press', ref: 'ok' }, 'C:\\Users\\fake\\.ssh\\id_rsa', 'block'],
    ['밖의 단추에 초점이 있는 Enter', { do: 'key', key: 'Enter' }, 'C:\\Users\\fake\\피클\\a.txt', 'block', 'other'],
  ])('%s', async (_, action, value, kind, focused) => {
    expect((await judge(action, value, focused)).kind).toBe(kind);
  });
});

describe('누르기·적기의 제한', () => {
  const element = (ref: string, over: Partial<ScreenElement>): ScreenElement => ({ ref, type: 'Edit', name: '', depth: 1, rect: [0, 0, 1, 1], enabled: true, pressable: true, ...over });
  const elements = [element('e', {}), element('b', { type: 'Button', name: '매크로 실행' }), element('ok', { type: 'Button', name: '확인' })];
  const editor = window({ program: program({ processName: 'notepad' }) });

  it.each<[string, Parameters<typeof checkInput>[0], ScreenWindow, string]>([
    ['누르기', { do: 'press', ref: 'ok' }, window(), 'run'],
    ['매크로 메뉴', { do: 'press', ref: 'b' }, window(), 'block'],
    ['없는 자리', { do: 'press', ref: 'x' }, window(), 'block'],
    ['글 칸에 적기', { do: 'type', ref: 'e', text: '안녕' }, window(), 'run'],
    ['단추에 적기', { do: 'type', ref: 'ok', text: ' ' }, window(), 'block'],
    ['Tab 문자', { do: 'type', ref: 'e', text: 'a\tb' }, editor, 'block'],
    ['편집기의 줄바꿈', { do: 'type', ref: 'e', text: 'a\r\nb' }, editor, 'run'],
    ['그 밖의 줄바꿈', { do: 'type', ref: 'e', text: 'a\nb' }, window(), 'block'],
  ])('%s', (_, action, target, kind) => {
    expect(checkInput(action, target, elements).kind).toBe(kind);
  });

  it('비밀번호 칸이 있는 창에는 적지 않고 직접 하게 넘긴다', () => {
    expect(checkInput({ do: 'type', ref: 'e', text: 'a' }, window(), [...elements, element('p', { password: true })]).kind).toBe('takeover');
  });
});

describe('화면 조작: 허락 범위', () => {
  it.each(['conemu64', 'tabby', 'warp', 'mobaxterm', 'rundll32', 'msiexec', 'systempropertiesadvanced', 'zen', 'floorp', 'vncviewer', 'moonlight', 'splashtopbusiness'])('%s 는 다루지 않는다', (processName) => {
    expect(judgeWindow(window({ program: program({ processName }) }), { granted: () => true })).toMatchObject({ kind: 'block' });
  });

  it('속의 프로그램을 알 수 없는 앱 틀 창은 다루지 않는다', () => {
    expect(judgeWindow(window({ minimized: true, program: program({ processName: 'ApplicationFrameHost' }) }), { granted: () => true })).toMatchObject({ kind: 'block' });
  });

  const dir = mkdtempSync(join(tmpdir(), 'pickle-grants-pc-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('PC 를 다시 등록하면 앞 등록의 허락은 없는 것이다', () => {
    const asked = judgeWindow(window(), none);
    if (asked.kind !== 'ask') throw new Error(asked.kind);
    new AppGrants(dir, () => 1, 'pc-1').add(asked.card);
    const id = appId(asked.card.app);
    expect(new AppGrants(dir, () => 2, 'pc-1').has(id)).toBe(true);
    expect(new AppGrants(dir, () => 2, 'pc-2').has(id)).toBe(false);
    expect(new AppGrants(dir, () => 2, 'pc-2').list()).toEqual([]);
  });
});
