import { describe, expect, it } from 'vitest';
import { listZip, readZip, ZIP_LIMITS } from '../src/zip.js';
import { zipOf } from './zipFixture.js';

const code = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
  return 'ok';
};
const list = (bytes: Uint8Array, limits = ZIP_LIMITS) => listZip(readZip(bytes), limits);

describe('zip', () => {
  it('번호와 이름, 푼 크기를 준다. 폴더는 뺀다', () => {
    expect(list(zipOf([{ name: 'a/', data: '' }, { name: 'a/b.txt', data: 'hello' }, { name: 'c.txt', data: '!', method: 0 }]))).toEqual([
      { n: 1, name: 'a/b.txt', size: 5 },
      { n: 2, name: 'c.txt', size: 1 },
    ]);
  });

  it('UTF-8 표시가 없는 CP949 이름을 읽는다. UTF-8 이름은 그대로다', () => {
    const cp949 = new Uint8Array([0xc7, 0xd1, 0xb1, 0xdb, 0x2e, 0x74, 0x78, 0x74]);
    expect(list(zipOf([{ name: cp949 }, { name: '견적.txt' }, { name: '표.txt', flags: 0x800 }])).map((e) => e.name)).toEqual(['한글.txt', '견적.txt', '표.txt']);
  });

  it('경로를 벗어나는 이름과 심볼릭 링크는 통째로 거절한다', () => {
    for (const bad of ['../a', 'a/../../b', '/etc/passwd', 'C:x', 'a\\b']) expect(code(() => list(zipOf([{ name: 'ok' }, { name: bad }]))), bad).toBe('unsafe');
    expect(code(() => list(zipOf([{ name: 'link', data: '/etc', mode: 0o120777 }])))).toBe('unsafe');
  });

  it('머리의 크기를 믿지 않고 풀면서 센다. 파일·합계·압축률·개수 한도', () => {
    const small = { ...ZIP_LIMITS, fileBytes: 1000, totalBytes: 1500, ratioFloor: 100_000 };
    expect(code(() => list(zipOf([{ name: 'a', data: 'x'.repeat(2000), claimed: 10 }]), small))).toBe('too_big');
    expect(code(() => list(zipOf([{ name: 'a', data: 'x'.repeat(900) }, { name: 'b', data: 'y'.repeat(900) }]), small))).toBe('too_big');
    expect(code(() => list(zipOf([{ name: 'a', data: 'x'.repeat(100_000) }]), { ...ZIP_LIMITS, ratioFloor: 1000 }))).toBe('too_big');
    expect(code(() => list(zipOf([{ name: 'a' }, { name: 'b' }, { name: 'c' }]), { ...ZIP_LIMITS, entries: 2 }))).toBe('too_big');
  });

  it('암호가 걸린 zip 과 깨진 파일', () => {
    expect(code(() => list(zipOf([{ name: 'a', data: 'x', flags: 1 }])))).toBe('encrypted');
    expect(code(() => readZip(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])))).toBe('broken');
  });
});
