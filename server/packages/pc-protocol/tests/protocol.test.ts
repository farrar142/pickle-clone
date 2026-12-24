import { AUTONOMY_LEVELS } from '@pickle/protocol';
import { describe, expect, it } from 'vitest';
import { canonicalJson, checkPcInput, isOlderVersion, newPairCode, normalizePairCode, PC_LEVELS } from '../src/index.js';

describe('PC 프로토콜', () => {
  it('자율 수준은 서버의 것과 같다', () => {
    expect(PC_LEVELS).toEqual(AUTONOMY_LEVELS);
  });

  it('정수가 아닌 수와 짝 없는 surrogate 는 서명할 글에 넣지 않는다', () => {
    expect(() => canonicalJson({ a: 1.5 })).toThrow();
    expect(() => canonicalJson(['\ud800'])).toThrow();
  });

  it.each([
    ['pc_run', { command: 'dir' }, '빠진 칸'],
    ['pc_run', { command: 'dir', explain: '', hidden: true }, '모르는 칸'],
    ['pc_run', { command: 'x'.repeat(4001), explain: '' }, '길이'],
    ['pc_run', { command: 'dir', explain: '', timeout: 601 }, '범위'],
    ['pc_info', { kind: 'secrets' }, '가운데 하나'],
    ['pc_write', { path: 'a', content: '가'.repeat(333_334) }, '너무 크다'],
    ['pc_read', { path: 3 }, '꼴'],
    ['pc_list', [], '객체'],
  ] as const)('%s 의 잘못된 입력은 까닭을 돌려준다(%#)', (tool, input, why) => {
    expect(checkPcInput(tool, input)).toContain(why);
  });

  it('등록 코드는 16자이고 넣은 꼴을 고친다', () => {
    const code = newPairCode();
    expect(normalizePairCode(`${code.slice(0, 4)}-${code.slice(4).toLowerCase()} `)).toBe(code);
    expect(normalizePairCode('AAAA')).toBeNull();
  });

  it('판 번호 비교', () => {
    expect(isOlderVersion('1.2.0', '1.10.0')).toBe(true);
    expect(isOlderVersion('1.10', '1.10.0')).toBe(false);
    expect(isOlderVersion('0.1.0', '')).toBe(false);
    expect(isOlderVersion('broken', '1.0.0')).toBe(true);
  });
});
