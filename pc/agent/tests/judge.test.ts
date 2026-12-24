import { PC_LEVELS, type JudgeQuery, type PcInput, type PcToolName } from '@pickle/pc-protocol';
import { describe, expect, it } from 'vitest';
import { createJudge, createTabApprovals, expandPath, isExecutablePath, makesHwp, tabAddress, type JudgeDeps, type PathFacts, type SiteStore, type TabFacts } from '../src/index.js';

const places = { home: 'C:\\Users\\fake', pickle: 'C:\\Users\\fake\\피클', program: 'C:\\Users\\fake\\AppData\\Local\\Pickle' };
const HOME = places.home;

/** 가짜 디스크: 적지 않은 경로는 없는 파일이고 실제 경로는 입력 그대로다. */
function disk(entries: Record<string, Partial<PathFacts>> = {}): JudgeDeps['lookup'] {
  return async (path) => ({ kind: 'facts', facts: { real: path, kind: 'missing', links: 1, ...entries[path] } });
}
const file = (extra: Partial<PathFacts> = {}): Partial<PathFacts> => ({ kind: 'file', ...extra });

const DISK = disk({
  'C:\\Users\\fake\\피클\\note.txt': file(),
  'C:\\Users\\fake\\피클\\run.ps1': file(),
  'C:\\Users\\fake\\Downloads': { kind: 'dir' },
  'C:\\Users\\fake\\Downloads\\a.txt': file(),
});

const judge = createJudge({ places, lookup: DISK });

/** `[ask_always, ask_irreversible, ask_when_needed, 오염 뒤]` 를 「바로·물음·막음」 한 글자씩으로. */
async function row(tool: PcToolName, input: PcInput, deps: Partial<JudgeDeps> = {}): Promise<string> {
  const j = createJudge({ places, lookup: DISK, ...deps });
  const cases = [...PC_LEVELS.map((level) => ({ level, tainted: false })), { level: 'ask_when_needed' as const, tainted: true }];
  const out = [];
  for (const c of cases) out.push({ run: '바', ask: '물', block: '막' }[(await j({ taskId: 't', tool, input, ...c })).kind]);
  return out.join('');
}

const query = (tool: PcToolName, input: PcInput, extra: Partial<JudgeQuery> = {}): JudgeQuery => ({ taskId: 't', tool, input, level: 'ask_when_needed', tainted: false, ...extra });
const write = (path: string, extra: PcInput = {}): PcInput => ({ path, content: 'x', ...extra });

const commands: JudgeDeps['commands'] = async (q) => ({ kind: 'classified', folder: places.pickle, reasons: q.input.command === 'ls' ? [] : ['unclassified'] });
const addresses: JudgeDeps['addresses'] = async () => ({ kind: 'run' });

describe('판정 표(§8)', () => {
  const outside = `${HOME}\\Downloads\\a.txt`;
  it.each<[string, PcToolName, PcInput, string]>([
    ['「피클」 폴더 안 읽기', 'pc_read', { path: 'note.txt' }, '바바바바'],
    ['「피클」 폴더 안 목록', 'pc_list', { path: '.' }, '바바바바'],
    ['「피클」 폴더 안 보내기', 'pc_send_file', { path: 'note.txt' }, '바바바바'],
    ['「피클」 폴더 보통 파일 만들기', 'pc_write', write('new.txt'), '바바바바'],
    ['「피클」 폴더 보통 파일 덮어쓰기', 'pc_write', write('note.txt'), '바바바바'],
    ['「피클」 폴더 보통 파일 덧붙이기', 'pc_write', write('note.txt', { append: true }), '바바바바'],
    ['「피클」 폴더 실행 파일 만들기', 'pc_write', write('new.ps1'), '물물물물'],
    ['「피클」 폴더 실행 파일 덮어쓰기', 'pc_write', write('run.ps1'), '물물물물'],
    ['「피클」 폴더 실행 파일 덧붙이기', 'pc_write', write('run.ps1', { append: true }), '물물물물'],
    ['밖 목록', 'pc_list', { path: `${HOME}\\Downloads` }, '물바바물'],
    ['밖 읽기', 'pc_read', { path: outside }, '물바바물'],
    ['밖 찾기', 'pc_search', { path: '~\\Downloads', name: 'a' }, '물바바물'],
    ['밖 정보', 'pc_info', { kind: 'system' }, '물바바물'],
    ['밖 보내기', 'pc_send_file', { path: outside }, '물바바물'],
    ['밖 새 보통 파일', 'pc_write', write(`${HOME}\\Downloads\\new.txt`), '물물바물'],
    ['밖 새 실행 파일', 'pc_write', write(`${HOME}\\Downloads\\new.bat`), '물물물물'],
    ['밖 덮어쓰기', 'pc_write', write(outside), '물물물물'],
    ['밖 덧붙이기', 'pc_write', write(outside, { append: true }), '물물물물'],
    ['밖 지우기', 'pc_delete', { path: outside }, '물물물물'],
    ['「피클」 폴더 안 지우기', 'pc_delete', { path: 'note.txt' }, '물물물물'],
    ['비밀 폴더', 'pc_read', { path: '~\\.ssh\\config' }, '막막막막'],
    ['PC 프로그램 폴더', 'pc_write', write('~\\AppData\\Local\\Pickle\\key'), '막막막막'],
    ['네트워크 경로', 'pc_list', { path: '\\\\server\\share' }, '막막막막'],
  ])('%s', async (_, tool, input, expected) => {
    expect(await row(tool, input)).toBe(expected);
  });

  it('pc_run: 분류에 든 것만 「필요할 때만」·오염 전에 바로', async () => {
    expect(await row('pc_run', { command: 'ls', explain: '' }, { commands })).toBe('물물바물');
    expect(await row('pc_run', { command: 'x', explain: '' }, { commands })).toBe('물물물물');
  });

  it('browser_*: 바로(주소 판정이 따로 말하지 않으면)', async () => {
    expect(await row('browser_click', { ref: 'e1' }, { addresses })).toBe('바바바바');
    expect(await row('browser_open', { url: 'https://example.com' }, { addresses })).toBe('바바바바');
    expect(await row('browser_open', { url: 'http://localhost' }, { addresses: async () => ({ kind: 'ask', reasons: ['local_address'], folder: places.pickle }) })).toBe('물물물물');
  });

  it('명령·주소 판정이 없으면 막는다', async () => {
    expect(await row('pc_run', { command: 'ls', explain: '' })).toBe('막막막막');
    expect(await row('browser_open', { url: 'https://example.com' })).toBe('막막막막');
    expect(await row('browser_read', {})).toBe('막막막막');
  });

  it('카드의 까닭과 폴더', async () => {
    expect(await judge(query('pc_write', write(`${HOME}\\Downloads\\a.txt`)))).toEqual({ kind: 'ask', reasons: ['overwrite'], folder: `${HOME}\\Downloads` });
    expect(await judge(query('pc_write', write('new.ps1'), { tainted: true }))).toEqual({ kind: 'ask', reasons: ['executable'], folder: places.pickle });
    // 폰이 푼 뒤에는 바깥 글 때문에 묻지 않는다. 실행 파일·삭제는 그대로 묻는다.
    const released = { tainted: true, released: true };
    expect(await judge(query('pc_write', write('new.ps1'), released))).toEqual({ kind: 'ask', reasons: ['executable'], folder: places.pickle });
    expect(await judge(query('pc_delete', { path: 'note.txt' }, released))).toEqual({ kind: 'ask', reasons: ['delete'], folder: places.pickle });
    expect(await judge(query('pc_read', { path: '~\\Downloads\\a.txt' }, released))).toEqual({ kind: 'run' });
    expect(await judge(query('pc_info', {}, released))).toEqual({ kind: 'run' });
    expect(await judge(query('pc_delete', { path: 'note.txt' }, { tainted: true }))).toEqual({ kind: 'ask', reasons: ['delete', 'tainted'], folder: places.pickle });
    expect(await judge(query('pc_read', { path: '~\\Downloads\\a.txt' }, { tainted: true }))).toEqual({ kind: 'ask', reasons: ['tainted'], folder: `${HOME}\\Downloads` });
  });

  it('승인이 필요한 긴 쓰기는 거절하고, 바로 쓰는 것은 받는다', async () => {
    const content = 'a'.repeat(100_001);
    expect(await judge(query('pc_write', { path: 'long.txt', content }))).toEqual({ kind: 'run' });
    expect(await judge(query('pc_write', { path: 'long.ps1', content }))).toMatchObject({ kind: 'block', code: 'too_large' });
  });
});

describe('우회(§9)', () => {
  const kind = async (tool: PcToolName, input: PcInput, lookup = DISK) => {
    const v = await createJudge({ places, lookup })(query(tool, input));
    return v.kind === 'block' ? v.code : v.kind;
  };
  const read = (path: string, lookup?: JudgeDeps['lookup']) => kind('pc_read', { path }, lookup);

  it.each([
    ['..\\.ssh\\config', 'secret_path'],
    ['a/../../.aws/credentials', 'secret_path'],
    ['~/.SSH/known_hosts', 'secret_path'],
    ['C:\\USERS\\FAKE\\appdata\\roaming\\x', 'secret_path'],
    ['C:\\Users\\fake\\.config', 'secret_path'],
    ['server.PEM', 'secret_path'],
    ['id_rsa.old', 'secret_path'],
    ['.env.local', 'secret_path'],
    ['D:\\work\\.git-credentials', 'secret_path'],
    ['\\\\?\\C:\\Users\\fake\\.ssh\\config', 'network_path'],
    ['\\\\.\\PhysicalDrive0', 'network_path'],
    ['//server/share/a', 'network_path'],
    ['\\/server\\share', 'network_path'],
    ['\\??\\C:\\a', 'network_path'],
    ['CON', 'bad_path'],
    ['nul.txt', 'bad_path'],
    ['COM1 .log', 'bad_path'],
    ['lpt¹', 'bad_path'],
    ['a\\aux\\b', 'bad_path'],
    ['note.txt.', 'bad_path'],
    ['note.txt ', 'bad_path'],
    ['.ssh.\\config', 'bad_path'],
    ['...\\a', 'bad_path'],
    ['note.txt:hidden', 'bad_path'],
    ['note.txt::$DATA', 'bad_path'],
    ['C:note.txt', 'bad_path'],
    ['\\Windows', 'bad_path'],
    ['a\u0000b', 'bad_path'],
    ['*.txt', 'bad_path'],
    ['', 'bad_path'],
  ])('%j → %s', async (path, expected) => {
    expect(await read(path)).toBe(expected);
  });

  it('링크·짧은 이름은 푼 경로로 본다', async () => {
    const link = `${places.pickle}\\link`;
    expect(await read('link', disk({ [link]: file({ real: `${HOME}\\.ssh\\config` }) }))).toBe('secret_path');
    expect(await read('link', disk({ [link]: file({ real: `${HOME}\\Downloads\\a.txt` }) }))).toBe('run');
    expect(await createJudge({ places, lookup: disk({ [link]: file({ real: 'D:\\out.txt' }) }) })(query('pc_write', write('link')))).toMatchObject({ kind: 'ask', reasons: ['overwrite'], folder: 'D:\\' });
    // 보통 이름이 실행 파일을 가리키는 링크.
    expect(await kind('pc_write', write('link'), disk({ [link]: file({ real: `${places.pickle}\\run.ps1` }) }))).toBe('ask');
    expect(await read('D:\\SECRET~1\\a', disk({ 'D:\\SECRET~1\\a': file({ real: `${HOME}\\AppData\\a` }) }))).toBe('secret_path');
  });

  it('이름이 비슷한 옆 폴더는 「피클」 폴더가 아니다', async () => {
    const lookup = disk({ [`${HOME}\\피클2\\a`]: file() });
    expect((await createJudge({ places, lookup })(query('pc_delete', { path: '~\\피클2\\a' }))).kind).toBe('ask');
    expect((await createJudge({ places, lookup })(query('pc_read', { path: '~\\피클2\\a' }, { level: 'ask_always' }))).kind).toBe('ask');
  });

  it('하드 링크는 「피클」 폴더 안이어도 묻는다', async () => {
    const lookup = disk({ [`${places.pickle}\\hard.txt`]: file({ links: 2 }) });
    for (const [tool, input] of [['pc_read', { path: 'hard.txt' }], ['pc_write', write('hard.txt')]] as const) {
      expect(await kind(tool, input, lookup)).toBe('ask');
    }
  });

  it('비밀 폴더가 링크면 가리키는 곳도 막는다', async () => {
    const j = createJudge({ places: { ...places, secretTargets: ['D:\\keys'] }, lookup: DISK });
    expect(await j(query('pc_read', { path: 'D:\\Keys\\a' }))).toMatchObject({ code: 'secret_path' });
  });

  it('조회가 막으면 막는다(네트워크 드라이브)', async () => {
    const lookup: JudgeDeps['lookup'] = async () => ({ kind: 'block', code: 'network_path', reason: '' });
    expect(await read('Z:\\a', lookup)).toBe('network_path');
  });
});

describe('실행·설정 파일', () => {
  const p = places.pickle;
  it.each([
    ...['a.ps1', 'a.PSM1', 'a.bat', 'a.cmd', 'a.exe', 'a.com', 'a.scr', 'a.msi', 'a.dll', 'a.vbs', 'a.js', 'a.wsf', 'a.hta', 'a.py', 'a.lnk', 'a.reg', 'report.txt.exe'].map((n) => `${p}\\${n}`),
    `${p}\\.gitconfig`,
    `${p}\\repo\\.git\\hooks\\pre-commit`,
    `${p}\\.vscode\\tasks.json`,
    `${HOME}\\Documents\\WindowsPowerShell\\Modules\\m\\m.txt`,
    'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\StartUp\\a.txt',
  ])('%s', (path) => expect(isExecutablePath(path, p)).toBe(true));

  it('열면 돌거나 설정이 바뀌는 꼴', () => {
    const kinds = 'sldm vsd vsdm vssm vstm mpp mht hml wsb ppkg msu appcontent-ms rdp vsix ws xnk shb psc2 ps2 msh ade adp accde bas crt cer xls doc ppt diagcfg iqy one ovpn vsto';
    expect(kinds.split(' ').filter((e) => !isExecutablePath(`${HOME}\\Desktop\\a.${e}`, p))).toEqual([]);
  });

  it('글로 적어 만드는 `.hwp` 만 묻는다', () => {
    expect([makesHwp(`${p}\\a.hwp`), makesHwp(`${p}\\a.HWP.`, `${p}\\a.txt`), makesHwp(`${p}\\b.hwp`, `${p}\\a.hwp`), makesHwp(`${p}\\a.txt`)]).toEqual([true, true, false, false]);
    expect(['html', 'svg', 'hwp'].filter((e) => isExecutablePath(`${p}\\a.${e}`, p))).toEqual([]);
  });

  it.each(['a.ps1.', 'a.exe . .', 'a.BAT ', 'a.exe::$DATA', 'a.txt:run.ps1', '.git.\\config', 'WindowsPowerShell \\a.txt'])('표기 차이: %s', (n) => expect(isExecutablePath(`${p}\\${n}`, p)).toBe(true));

  it.each([`${p}\\a.docx`, `${p}\\a.txt.`, `${p}\\a.txt`, `${p}\\보고서 (1).xlsx`, `${p}\\ps1`, `${p}\\sub\\a.md`, 'D:\\data\\a.csv'])('보통: %s', (path) => expect(isExecutablePath(path, p)).toBe(false));

  it('`..` 은 편 뒤에 본다', () => {
    expect(expandPath('sub\\..\\..\\a.txt', places)).toEqual({ kind: 'path', path: `${HOME}\\a.txt` });
    expect(expandPath('C:\\..\\..\\a', places)).toEqual({ kind: 'path', path: 'C:\\a' });
  });
});

describe('내 탭(§8)', () => {
  const tab = (n: number, url: string, extra: Partial<TabFacts> = {}): TabFacts => ({ tab: n, title: `탭 ${n}`, url, frames: [], pickle: false, unusable: false, ...extra });
  const MAIL = tab(1, 'https://mail.example.com/inbox?q=secret#top');
  const HOME_TAB = tab(2, 'http://localhost/admin');
  const OURS = tab(3, 'https://example.com/', { pickle: true });
  const FILE = tab(4, 'file:///C:/temp/a.txt', { unusable: true });
  const FRAMED = tab(5, 'https://example.com/', { frames: ['http://localhost:8080/'] });
  const ALL = [MAIL, HOME_TAB, OURS, FILE, FRAMED];

  function deps({ on = true, current = null as TabFacts | 'gone' | null } = {}) {
    const home = new Set<string>();
    const sites: SiteStore = { has: (task, origin) => home.has(`${task} ${origin}`), allow: (task, origin) => void home.add(`${task} ${origin}`) };
    const approvals = createTabApprovals(sites);
    const tabs = { enabled: () => on, find: async (n: number) => ALL.find((t) => t.tab === n) ?? null, current: async () => current };
    return { addresses, tabs: { tabs, approvals, resolve: async () => ['203.0.113.10'] } } satisfies Partial<JudgeDeps>;
  }
  const close = (...ns: number[]): PcInput => ({ tabs: ns.map((n) => ({ tab: n })) });

  it.each<[string, PcToolName, PcInput, string]>([
    ['목록', 'browser_tabs', {}, '바바바바'],
    ['앞으로 가져오기', 'browser_show_tab', { tab: 1 }, '바바바바'],
    ['붙기', 'browser_use_tab', { tab: 1 }, '물바바바'],
    ['피클 탭에 붙기', 'browser_use_tab', { tab: 3 }, '바바바바'],
    ['집 안 주소 탭에 붙기', 'browser_use_tab', { tab: 2 }, '물물물물'],
    ['집 안 프레임이 있는 탭', 'browser_use_tab', { tab: 5 }, '물물물물'],
    ['다룰 수 없는 화면에 붙기', 'browser_use_tab', { tab: 4 }, '막막막막'],
    ['다룰 수 없는 화면 닫기', 'browser_close_tabs', close(4), '물물물물'],
    ['내 탭 닫기', 'browser_close_tabs', close(1, 3), '물물물물'],
    ['피클 탭 닫기', 'browser_close_tabs', close(3), '바바바바'],
    ['없는 번호', 'browser_close_tabs', close(1, 9), '막막막막'],
  ])('%s', async (_, tool, input, expected) => {
    expect(await row(tool, input, deps())).toBe(expected);
  });

  it('대상이 내 탭이면 읽기·누르기도 붙기와 같이 본다', async () => {
    expect(await row('browser_read', {}, deps({ current: MAIL }))).toBe('물바바바');
    expect(await row('browser_click', { ref: 'e1' }, deps({ current: HOME_TAB }))).toBe('물물물물');
    expect(await row('browser_read', {}, deps({ current: 'gone' }))).toBe('막막막막');
    expect(await row('browser_open', { url: 'https://example.com' }, deps({ current: MAIL }))).toBe('바바바바');
  });

  it('「내 탭 다루기」를 끄면 모두 거절한다', async () => {
    const off = deps({ on: false, current: MAIL });
    expect(await row('browser_tabs', {}, off)).toBe('막막막막');
    expect(await row('browser_read', {}, off)).toBe('막막막막');
    expect(await row('browser_open', { url: 'https://example.com' }, off)).toBe('바바바바');
  });

  it('탭을 아는 것이 없으면 할 수 없는 일이다', async () => {
    expect(await row('browser_tabs', {}, { addresses })).toBe('막막막막');
    expect(await row('browser_close_tabs', close(1), { addresses })).toBe('막막막막');
  });

  it('카드에는 PC 가 본 제목과 쿼리 없는 주소를 싣고, 풀지 않은 바깥 글은 까닭에 더한다', async () => {
    const j = createJudge({ places, lookup: DISK, ...deps() });
    expect(await j(query('browser_close_tabs', close(1), { tainted: true }))).toEqual({ kind: 'ask', reasons: ['close_tabs', 'tainted'], folder: '', targets: [{ tab: 1, title: '탭 1', url: 'https://mail.example.com/inbox' }] });
  });

  it('받은 승인은 그 일·그 탭·그 출처에 남는다', async () => {
    const d = deps();
    const { approvals } = d.tabs;
    const j = createJudge({ places, lookup: DISK, ...d });
    const use = (taskId: string) => j(query('browser_use_tab', { tab: 1 }, { taskId, level: 'ask_always' }));
    approvals.remember('t', [{ tab: 1, title: '', url: 'http://mail.example.com/inbox' }], ['use_tab']);
    expect((await use('t')).kind).toBe('run');
    expect((await use('t2')).kind).toBe('ask');
    expect(approvals.attached('t', 1, 'https://other.example.com/')).toBe(false);
    expect(approvals.attached('t', 2, MAIL.url)).toBe(false);
  });

  it('내 탭이 연 탭은 연 탭의 「매번」 승인을 처음 한 번 그 출처로 물려받는다', async () => {
    const d = deps();
    const { approvals } = d.tabs;
    approvals.remember('t', [{ tab: 1, title: '', url: MAIL.url }], ['use_tab']);
    approvals.inherit('t', 1, 2, 'https://pop.example.com/a');
    expect(approvals.attached('t', 2, 'https://pop.example.com/b')).toBe(true);
    approvals.inherit('t', 1, 2, 'https://next.example.com/');
    expect(approvals.attached('t', 2, 'https://next.example.com/')).toBe(false);
    approvals.inherit('u', 1, 2, 'https://pop.example.com/');
    expect(approvals.attached('u', 2, 'https://pop.example.com/')).toBe(false);
  });

  it('탭 주소: 쿼리·조각·계정을 빼고 긴 무작위 조각을 가린다', () => {
    expect(tabAddress('https://u:p@docs.example.com:8443/d/1aZ9xQ2mLk8RtY7wPb3c/edit?usp=x#h')).toBe('https://docs.example.com:8443/d/…/edit');
    expect(tabAddress('https://example.com/r/123e4567-e89b-12d3-a456-426614174000')).toBe('https://example.com/r/…');
    expect(tabAddress('https://example.com/blog/how-to-write-long-titles-2026')).toBe('https://example.com/blog/how-to-write-long-titles-2026');
    expect(tabAddress('chrome://extensions/')).toBe('chrome://extensions/');
    expect(tabAddress('file:///C:/secret.txt')).toBe('');
    expect(tabAddress('data:text/html,hi')).toBe('');
  });
});
