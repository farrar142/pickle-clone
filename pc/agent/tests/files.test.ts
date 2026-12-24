import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { link, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentState, maskOutput } from '../src/index.js';
import { harness, tempDir } from './disk.js';

let h: ReturnType<typeof harness>;
const put = (name: string, content: string | Buffer = 'x') => {
  const path = join(h.root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
};

beforeEach(() => {
  h = harness();
  mkdirSync(h.root, { recursive: true });
});
afterEach(() => h.remove());

describe('파일 도구', () => {
  it('목록은 폴더 먼저, 500줄까지', async () => {
    for (let i = 0; i < 501; i++) put(`f${String(i).padStart(3, '0')}`);
    mkdirSync(join(h.root, 'z'));
    const r = await h.run('pc_list', { path: '.' });
    const lines = r.output.text.split('\n');
    expect(lines).toHaveLength(501);
    expect(lines[0]).toContain('(502개, 앞 500개만)');
    expect(lines[1]).toBe('z\\');
    expect(lines[2]).toBe('f000\t1');
    expect(r).toMatchObject({ pcRead: true, output: { truncated: true } });
  });

  it('읽기: 2만 자씩, 글이 아니면 거절, 옛 인코딩', async () => {
    put('long.txt', '가'.repeat(20_010));
    const first = await h.run('pc_read', { path: 'long.txt' });
    expect(first.output.text).toContain('offset=20000');
    expect(first).toMatchObject({ pcRead: true, tainted: false, output: { truncated: true } });
    expect((await h.run('pc_read', { path: 'long.txt', offset: 20_000 })).output.text).toBe('가'.repeat(10));

    put('utf16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('안녕', 'utf16le')]));
    expect((await h.run('pc_read', { path: 'utf16.txt' })).output.text).toBe('안녕');
    put('cp949.txt', Buffer.from([0xbe, 0xc8, 0xb3, 0xe7]));
    expect((await h.run('pc_read', { path: 'cp949.txt' })).output.text).toBe('안녕');
    put('bin.dat', Buffer.from([1, 0, 2]));
    expect(await h.run('pc_read', { path: 'bin.dat' })).toMatchObject({ ok: false });
  });

  it('CP949 는 KS X 1001 밖의 글자도 읽고 찾는다', async () => {
    // 「똠갂 한글」
    put('ansi.txt', Buffer.from([0x8c, 0x63, 0x81, 0x41, 0x20, 0xc7, 0xd1, 0xb1, 0xdb]));
    expect((await h.run('pc_read', { path: 'ansi.txt' })).output.text).toBe('똠갂 한글');
    expect((await h.run('pc_search', { path: '.', text: '똠' })).output.text).toContain('ansi.txt:1: 똠갂 한글');
    put('broken.txt', Buffer.from([0xc7, 0xd1, 0xff, 0x20]));
    expect(await h.run('pc_read', { path: 'broken.txt' })).toMatchObject({ ok: false });
  });

  const utf16 = (text: string) => Buffer.from(`\uFEFF${text}`, 'utf16le');
  const cp949 = Buffer.from([0x8c, 0x63, 0x0d, 0x0a]); // 「똠\r\n」
  it.each([
    ['BOM 없는 UTF-8', Buffer.from('가\n'), Buffer.from('가\n한\n글')],
    ['BOM 있는 UTF-8', Buffer.from('\uFEFF가\r\n'), Buffer.from('\uFEFF가\r\n한\r\n글')],
    ['CP949', cp949, Buffer.concat([cp949, Buffer.from([0xc7, 0xd1, 0x0d, 0x0a, 0xb1, 0xdb])])],
    ['UTF-16 LE', utf16('가\r\n'), utf16('가\r\n한\r\n글')],
    ['UTF-16 BE', utf16('가\n').swap16(), utf16('가\n한\n글').swap16()],
    ['빈 파일', Buffer.alloc(0), Buffer.from('한\r\n글')],
  ])('덧붙이기는 있던 인코딩과 줄바꿈을 따른다: %s', async (_name, before, after) => {
    const path = put('a.txt', before);
    // 앞머리의 BOM 은 가운데에 들어가지 않는다.
    const content = before.length ? '\uFEFF한\n글' : '한\r\n글';
    expect(await h.run('pc_write', { path: 'a.txt', content, append: true })).toMatchObject({ ok: true });
    expect(await readFile(path)).toEqual(after);
  });

  it.each([
    ['CP949 에 없는 글자', cp949, '좋아요 😀', 'CP949'],
    ['글이 아닌 파일', Buffer.from([1, 0, 2]), '글', '인코딩'],
    ['홀수 바이트의 UTF-16', Buffer.from([0xff, 0xfe, 0x00]), '글', '인코딩'],
    ['UTF-32', Buffer.from([0xff, 0xfe, 0, 0, 0x41, 0, 0, 0]), '글', '인코딩'],
    ['10MB 를 넘는 파일', Buffer.alloc(10 * 1024 * 1024 + 1, 'a'), '글', '10MB'],
  ])('덧붙일 수 없으면 파일을 건드리지 않는다: %s', async (_name, before, content, why) => {
    const path = put('a.txt', before);
    const r = await h.run('pc_write', { path: 'a.txt', content, append: true });
    expect(r.ok).toBe(false);
    expect(r.output.text).toContain(why);
    expect((await readFile(path)).equals(before)).toBe(true);
  });

  it('덮어쓰기가 인코딩을 바꾸면 결과에 알린다', async () => {
    const path = put('a.txt', cp949);
    expect((await h.run('pc_write', { path: 'a.txt', content: '새 글' })).output.text).toContain('CP949 에서 UTF-8 로');
    expect(await readFile(path, 'utf8')).toBe('새 글');
    expect((await h.run('pc_write', { path: 'a.txt', content: '또' })).output.text).not.toContain('에서');
  });

  it('영문만 있던 CSV 에 한글을 처음 덧붙이면 엑셀에서 깨질 수 있다고 알린다', async () => {
    put('en.csv', Buffer.from('a,b\n'));
    const append = async (content: string) => (await h.run('pc_write', { path: 'en.csv', content, append: true })).output.text;
    expect(await append('c,d\n')).not.toContain('엑셀');
    expect(await append('가,1\n')).toContain('엑셀');
    expect(await append('나,2\n')).not.toContain('엑셀');
    expect(await readFile(join(h.root, 'en.csv'), 'utf8')).toBe('a,b\nc,d\n가,1\n나,2\n');
  });

  it('한글이 든 CSV 를 처음부터 쓸 때만 BOM 을 붙인다', async () => {
    const bytes = (name: string) => readFile(join(h.root, name), 'utf8');
    await h.run('pc_write', { path: '표.csv', content: '이름,점수\n', append: true });
    await h.run('pc_write', { path: '표.csv', content: '가,1\n', append: true });
    expect(await bytes('표.csv')).toBe('\uFEFF이름,점수\n가,1\n');
    await h.run('pc_write', { path: '표.csv', content: '\uFEFF이름\n' });
    expect(await bytes('표.csv')).toBe('\uFEFF이름\n');
    await h.run('pc_write', { path: 'en.csv', content: 'a,b\n' });
    await h.run('pc_write', { path: '글.txt', content: '글' });
    expect([await bytes('en.csv'), await bytes('글.txt')]).toEqual(['a,b\n', '글']);
  });

  it('10MB 를 넘는 파일은 읽지도 보내지도 않는다', async () => {
    put('big.txt', Buffer.alloc(10 * 1024 * 1024 + 1, 'a'));
    for (const tool of ['pc_read', 'pc_send_file'] as const) expect((await h.run(tool, { path: 'big.txt' })).output.text).toContain('10MB');
  });

  it('찾기: 이름·내용, 막는 곳·하드 링크는 건너뛴다', async () => {
    put('docs/receipt-12.txt', 'a\n합계 영수증\n');
    put('docs/other.md', '없음');
    put('.ssh/receipt', '영수증');
    put('key.pem', '영수증');
    await link(put('origin.txt', '영수증'), join(h.root, 'docs', 'hard.txt'));
    expect((await h.run('pc_search', { path: '.', name: 'RECEIPT' })).output.text).toContain(join('docs', 'receipt-12.txt'));
    expect((await h.run('pc_search', { path: '.', name: '*.md' })).output.text).toContain('other.md');
    const found = await h.run('pc_search', { path: '.', text: '영수증' });
    expect(found.output.text.split('\n').slice(1)).toEqual([`${join('docs', 'receipt-12.txt')}:2: 합계 영수증`]);
    expect(found.pcRead).toBe(true);
  });

  it('찾기: 200건과 60초에서 멈춘다', async () => {
    for (let i = 0; i < 201; i++) put(`n${i}`);
    expect((await h.run('pc_search', { path: '.' })).output.text).toContain('200건까지만');
    let t = 0;
    const slow = harness({ resolve: h.resolve, now: () => (t += 40_000) });
    expect((await slow.run('pc_search', { path: h.root })).output.text).toContain('60초가 지나');
    slow.remove();
  });

  it('쓰기·덧붙이기·덮어쓰기', async () => {
    await h.run('pc_write', { path: 'new/a.txt', content: '하나' });
    await h.run('pc_write', { path: 'new/a.txt', content: '둘', append: true });
    expect(await readFile(join(h.root, 'new', 'a.txt'), 'utf8')).toBe('하나둘');
    await h.run('pc_write', { path: 'new/a.txt', content: '셋' });
    expect(readFileSync(join(h.root, 'new', 'a.txt'), 'utf8')).toBe('셋');
  });

  it('확인한 파일과 연 파일이 다르면 건드리지 않는다', async () => {
    const path = put('a.txt', '원래');
    const swapped = harness({
      resolve: async () => ({ kind: 'target', path, facts: { real: path, kind: 'file', links: 1, id: '0:0' } }),
    });
    for (const [tool, input] of [['pc_read', {}], ['pc_write', { content: 'x' }], ['pc_delete', {}]] as const) {
      expect((await swapped.run(tool, { path, ...input })).output.text).toContain('바뀌었어요');
    }
    expect(readFileSync(path, 'utf8')).toBe('원래');
    swapped.remove();
  });

  it('지우기는 파일 하나나 빈 폴더', async () => {
    put('d/a');
    expect((await h.run('pc_delete', { path: 'd' })).output.text).toContain('비어 있지 않아요');
    expect((await h.run('pc_delete', { path: 'd/a' })).ok).toBe(true);
    expect((await h.run('pc_delete', { path: 'd' })).ok).toBe(true);
    expect((await h.run('pc_delete', { path: 'd' })).ok).toBe(false);
  });

  it('보내기: 파일 그대로, 일마다 10개', async () => {
    put('r.csv', 'a,b');
    const r = await h.run('pc_send_file', { path: 'r.csv' });
    expect(r.output.file).toEqual({ name: 'r.csv', mime: 'text/csv', data: Buffer.from('a,b').toString('base64') });
    for (let i = 0; i < 9; i++) await h.run('pc_send_file', { path: 'r.csv' });
    expect((await h.run('pc_send_file', { path: 'r.csv' })).ok).toBe(false);
    expect((await h.run('pc_send_file', { path: 'r.csv' }, { taskId: 'other' })).ok).toBe(true);
  });

  it('정보는 500줄', async () => {
    const r = await h.run('pc_info', { kind: 'processes' });
    expect(r.output.text.split('\n')).toHaveLength(500);
    expect(r.output.truncated).toBe(true);
    expect(r.pcRead).toBeUndefined();
  });

  it('그 밖의 도구는 아직 못 한다', async () => {
    expect((await h.run('pc_run', { command: 'ls', explain: '' })).ok).toBe(false);
  });
});

describe('PC 가 본 오염(§10)', () => {
  const taintedRead = async (name: string) => (await h.run('pc_read', { path: name })).tainted;

  it('받은 파일, 오염된 일이 쓴 파일(경로·내용)', async () => {
    put('download.txt', '바깥');
    expect(await taintedRead('download.txt')).toBe(true);

    await h.run('pc_write', { path: 'w.txt', content: '웹에서 옮긴 글' }, { tainted: true });
    expect(await taintedRead('w.txt')).toBe(true);
    put('copy.txt', '웹에서 옮긴 글');
    expect(await taintedRead('copy.txt')).toBe(true);
    expect((await h.run('pc_search', { path: '.', text: '옮긴' })).tainted).toBe(true);

    await h.run('pc_write', { path: 'clean.txt', content: '내 글' });
    expect(await taintedRead('clean.txt')).toBe(false);
    // 깨끗한 일이 덧붙여도 그 파일의 기록은 남는다.
    await h.run('pc_write', { path: 'w.txt', content: '+', append: true });
    expect(await taintedRead('w.txt')).toBe(true);
  });

  it('표시는 디스크에 남고 90일, 실행 기록은 7일', () => {
    const dir = tempDir();
    let now = 0;
    const state = new AgentState(dir.path, () => now);
    state.marks.add('t', { tainted: true, pcRead: false });
    state.marks.add('t', { tainted: false, pcRead: true });
    state.journal.put('t:1', { fingerprint: 'f' });
    state.recordTainted('C:\\a', Buffer.from('a'));
    const later = () => new AgentState(dir.path, () => now);
    now = 6 * 86_400_000;
    expect(later().journal.get('t:1')).toEqual({ fingerprint: 'f' });
    now = 8 * 86_400_000;
    expect(later().journal.get('t:1')).toBeUndefined();
    expect(later().marks.get('t')).toMatchObject({ tainted: true, pcRead: true });
    expect(later().isTainted('c:\\A', Buffer.alloc(0))).toBe(true);
    now = 91 * 86_400_000;
    expect(later().marks.get('t')).toMatchObject({ tainted: false, pcRead: false });
    dir.remove();
  });
});

describe('가리기', () => {
  // 공개 저장소 검사에 걸리지 않게 이어 붙인다.
  const fake = 'FAKE'.repeat(10);
  it.each([
    [`-----BEGIN ${'OPENSSH PRIVATE'} KEY-----\n${fake}\n-----END OPENSSH PRIVATE KEY-----`],
    [`-----BEGIN ${'PRIVATE'} KEY-----\n${fake}`],
    [`sk-${fake}`],
    [`gh${'p'}_${fake}`],
    [`AKIA${'F'.repeat(16)}`],
    [`eyJ${fake}.eyJ${fake}.${fake}`],
  ])('%#', (secret) => expect(maskOutput(`앞 ${secret}`)).toBe('앞 ••••'));

  it('카드 번호는 끝 네 자리', () => expect(maskOutput('4111 1111 1111 1111')).toBe('•••• 1111'));

  it('읽은 글도 가려서 돌려준다', async () => {
    put('a.txt', `token=sk-${fake}`);
    expect((await h.run('pc_read', { path: 'a.txt' })).output.text).toBe('token=••••');
    expect((await h.run('pc_search', { path: '.', text: 'token' })).output.text).toContain('token=••••');
  });
});
