import { describe, expect, it } from 'vitest';
import { convertArgs, toolFailure } from '../src/tools.js';

const code = (stderr: string, more: { killed?: boolean; signal?: string; code?: string } = {}) => (toolFailure(more, stderr) as { code?: string } | null)?.code ?? null;

describe('도구 실패', () => {
  it('파일 탓과 우리 탓을 가른다', () => {
    expect(code('Command Line Error: Incorrect password')).toBe('encrypted');
    expect(code("Syntax Error: Couldn't find trailer dictionary")).toBe('broken');
    expect(code("convert: cache resources exhausted `p.png'")).toBe('too_big');
    // 시간 초과·메모리 부족으로 죽은 것·도구 없음은 저장하지 않고 다음에 다시 부른다.
    for (const ours of [{ killed: true }, { signal: 'SIGKILL' }, { code: 'ENOENT' }]) expect(code('', ours)).toBeNull();
  });

  it('JPEG 는 줄여서 풀어 큰 사진도 메모리 한도 안에서 연다', () => {
    expect(convertArgs('jpeg', 'in', 'out')).toContain('jpeg:size=1600x1600');
    expect(convertArgs('png', 'in', 'out')).not.toContain('jpeg:size=1600x1600');
  });
});
