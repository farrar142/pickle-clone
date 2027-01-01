import { describe, expect, it } from 'vitest';
import { MAX_FILE_BYTES, writeTaskFile, type ComputerFs } from '../src/fs.js';
import { PathRejected } from '../src/paths.js';

/** 컨테이너 대신: `realpath -m` 을 심볼릭 링크 표로 흉내 내고, 쓴 파일을 모은다. */
function fakeFs(links: Record<string, string> = {}) {
  const written = new Map<string, string>();
  const fs: ComputerFs = {
    readFile: async () => new Uint8Array(),
    async exec(command, args) {
      expect(command).toBe('realpath');
      let p = args.at(-1)!;
      for (const [from, to] of Object.entries(links)) if (p === from || p.startsWith(`${from}/`)) p = to + p.slice(from.length);
      return { exitCode: 0, stdout: `${p}\n`, stderr: '' };
    },
    async writeFile(path, data) {
      written.set(path, new TextDecoder().decode(data));
    },
  };
  return { fs, written };
}

describe('writeTaskFile', () => {
  it('작업 폴더 아래에 쓴다', async () => {
    const { fs, written } = fakeFs();
    const w = await writeTaskFile(fs, 't1', 'notes/a.md', '# 안녕');
    expect(w).toMatchObject({ rel: 'notes/a.md', abs: '/workspace/tasks/t1/notes/a.md', size: 8 });
    expect(written.get('/workspace/tasks/t1/notes/a.md')).toBe('# 안녕');
  });

  it('작업 폴더 밖을 가리키는 심볼릭 링크 탈출을 거부하고 쓰지 않는다', async () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ '/workspace/tasks/t1/link': '/etc' }, 'link/a.md'],
      [{ '/workspace/tasks/t1': '/etc' }, 'a.md'],
      [{ '/workspace/tasks/t1/a.md': '/root/.bashrc' }, 'a.md'],
    ];
    for (const [links, path] of cases) {
      const { fs, written } = fakeFs(links);
      await expect(writeTaskFile(fs, 't1', path, 'x')).rejects.toThrow(PathRejected);
      expect(written.size).toBe(0);
    }
  });

  it('작업 폴더 안에서만 도는 심볼릭 링크는 허용', async () => {
    const { fs, written } = fakeFs({ '/workspace/tasks/t1/short': '/workspace/tasks/t1/deep/er' });
    await writeTaskFile(fs, 't1', 'short/a.md', 'x');
    expect(written.has('/workspace/tasks/t1/short/a.md')).toBe(true);
  });

  it('realpath 가 실패하면 거부', async () => {
    const fs: ComputerFs = { exec: async () => ({ exitCode: 1, stdout: '', stderr: 'boom' }), writeFile: async () => { throw new Error('쓰면 안 된다'); }, readFile: async () => new Uint8Array() };
    await expect(writeTaskFile(fs, 't1', 'a.md', 'x')).rejects.toThrow(PathRejected);
  });

  it('문자열이 아니거나 너무 큰 내용은 거부', async () => {
    const { fs } = fakeFs();
    await expect(writeTaskFile(fs, 't1', 'a.md', 5)).rejects.toThrow(PathRejected);
    await expect(writeTaskFile(fs, 't1', 'a.md', 'x'.repeat(MAX_FILE_BYTES + 1))).rejects.toThrow(PathRejected);
  });

  it('문자열 검사에서 걸리면 컨테이너를 부르지 않는다', async () => {
    const fs: ComputerFs = { exec: async () => { throw new Error('부르면 안 된다'); }, writeFile: async () => { throw new Error('부르면 안 된다'); }, readFile: async () => new Uint8Array() };
    await expect(writeTaskFile(fs, 't1', '../x.md', 'x')).rejects.toThrow(PathRejected);
  });
});

describe('file_write append', () => {
  it('append 는 같은 작업에서 앞서 쓴 내용 뒤에 이어 붙여 통째로 쓰고, 단계 줄은 「이어 썼어요」', async () => {
    const { ComputerTools } = await import('../src/tools.js');
    const { fs, written } = fakeFs();
    const tools = new ComputerTools({ taskId: 't1', browser: { takeTabMoved: () => false, vault: { redact: async (t: string) => t } } as never, fs, outputs: {} as never });
    await tools.execute('file_write', { path: '긴문서.md', content: '# 1부\n' }, { seq: 1 });
    const r = await tools.execute('file_write', { path: '긴문서.md', content: '# 2부\n', append: true }, { seq: 2 });
    expect(r).toMatchObject({ ok: true, label: '긴문서.md 파일에 이어 썼어요', file: { path: '긴문서.md' } });
    expect(written.get('/workspace/tasks/t1/긴문서.md')).toBe('# 1부\n# 2부\n');
    // append 없이 다시 쓰면 새로 쓴다. 처음 쓰는 파일에 append 는 그냥 쓰기다.
    await tools.execute('file_write', { path: '긴문서.md', content: '새로' }, { seq: 3 });
    await tools.execute('file_write', { path: '다른.md', content: '처음', append: true }, { seq: 4 });
    expect(written.get('/workspace/tasks/t1/긴문서.md')).toBe('새로');
    expect(written.get('/workspace/tasks/t1/다른.md')).toBe('처음');
  });
});
