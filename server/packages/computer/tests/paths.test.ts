import { describe, expect, it } from 'vitest';
import { normalizeTaskPath, PathRejected } from '../src/paths.js';

const T = 'task-1';

describe('normalizeTaskPath', () => {
  it('작업 폴더 아래로 정규화한다', () => {
    expect(normalizeTaskPath(T, 'report.md')).toEqual({ rel: 'report.md', abs: '/workspace/tasks/task-1/report.md', fileName: 'report.md' });
    expect(normalizeTaskPath(T, '서울/데이트_코스-1.md').abs).toBe('/workspace/tasks/task-1/서울/데이트_코스-1.md');
  });

  it('일본어 이름을 받는다', () => {
    expect(normalizeTaskPath(T, '引っ越し/準備リスト･ﾒﾓ_時々.md').fileName).toBe('準備リスト･ﾒﾓ_時々.md');
  });

  it.each([
    ['전각 공백', '引っ越し\u3000メモ.md'],
    ['폭 없는 글자', '引\u200bっ越し.md'],
    ['방향 바꾸는 글자', 'メモ\u202e.md'],
    ['상위 경로', '../other/a.md'],
    ['중간 상위 경로', 'a/../../b.md'],
    ['현재 경로', './a.md'],
    ['절대 경로', '/etc/passwd'],
    ['작업 폴더를 가리키는 절대 경로', '/workspace/tasks/task-1/a.md'],
    ['빈 토막', 'a//b.md'],
    ['끝이 슬래시', 'a/'],
    ['역슬래시', 'a\\..\\b.md'],
    ['공백', 'my notes.md'],
    ['셸 글자', 'a;rm -rf.md'],
    ['NUL', 'a\0.md'],
    ['쉼표·괄호', 'a(1),b.md'],
    ['빈 값', ''],
  ])('거부: %s', (_name, input) => {
    expect(() => normalizeTaskPath(T, input)).toThrow(PathRejected);
  });

  it('문자열이 아니면 거부', () => {
    expect(() => normalizeTaskPath(T, 42)).toThrow(PathRejected);
    expect(() => normalizeTaskPath(T, undefined)).toThrow(PathRejected);
  });

  it('너무 긴 이름은 거부', () => {
    expect(() => normalizeTaskPath(T, `${'a'.repeat(101)}.md`)).toThrow(PathRejected);
    expect(() => normalizeTaskPath(T, `${'a/'.repeat(120)}b.md`)).toThrow(PathRejected);
  });

  it('작업 번호가 이상하면 거부', () => {
    expect(() => normalizeTaskPath('../x', 'a.md')).toThrow(PathRejected);
    expect(() => normalizeTaskPath('a/b', 'a.md')).toThrow(PathRejected);
  });
});
