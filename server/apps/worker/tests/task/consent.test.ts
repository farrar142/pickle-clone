// 허락 카드에 올리는 인가 서버·모델의 글 다루기와, 앞선 「허락」이 지금의 것을 덮는지(명세 23 §6).
import { describe, expect, it } from 'vitest';
import { allowsLike, covers, LINE_MAX, LINES_MAX, oneLine, pageOf, permissionLines, requestedScopes, screenScopes, type ConsentData } from '@pickle/core/task/consent.js';

describe('바깥 글', () => {
  it('줄바꿈·제어·방향 바꿈·폭 없는 글자와 꾸밈 글자를 걷고 길이를 자른다', () => {
    expect(oneLine('pickle‮@ex​ample.com\n**허락** `<b>`', 64)).toBe('pickle@example.com 허락 b');
    expect([...oneLine('가'.repeat(100), 10)]).toHaveLength(10);
    expect(oneLine(`a${'́'.repeat(20)}`, 64).length).toBeLessThanOrEqual(3);
  });

  it('scope 는 인가 요청의 것과, 서버가 지원한다고 한 것 가운데 화면에 적힌 것뿐이다', () => {
    const requested = requestedScopes('https://auth.example.com/authorize?scope=notes.read%20notes.read+bad%0Aline%22');
    expect(requested).toEqual(['bad', 'notes.read']);
    expect(screenScopes(['notes.read'], ['notes.write', 'admin'], '노트 쓰기 (notes.write).')).toEqual(['notes.read', 'notes.write']);
  });

  it('권한 줄은 줄 수와 길이를 자른다', () => {
    const screen = Array.from({ length: 20 }, (_, i) => `권한 ${i} ${'가'.repeat(200)}`).join('\n');
    const lines = permissionLines(screen);
    expect(lines).toHaveLength(LINES_MAX);
    expect(lines.every((l) => [...l].length <= LINE_MAX)).toBe(true);
    expect(permissionLines('아이디\n비밀번호')).toEqual([]);
  });

  it('허용·승인 꼴 단추를 다섯 언어와 영어로 안다', () => {
    for (const name of ['Allow', 'Authorize', '허용', '로그인하고 허용', '許可する', '同意', '授權', 'İzin ver', 'Al​low']) expect(allowsLike([name]), name).toBe(true);
    for (const name of ['로그인', '계속', 'Next']) expect(allowsLike([name]), name).toBe(false);
  });

  it('화면 주소에서 쿼리를 버린다', () => {
    expect(pageOf('https://auth.example.com/consent?code=x&state=y#z')).toBe('https://auth.example.com/consent');
    expect(pageOf('about:blank?')).not.toContain('?');
  });
});

describe('앞선 「허락」', () => {
  const record: ConsentData = { serverId: 's', scopes: ['a', 'b'], requested: ['a'], account: 'pickle@example.com', page: 'https://auth.example.com/consent', grants: true };

  it('서버·scope·계정이 같을 때만 덮는다', () => {
    expect(covers(record, record)).toBe(true);
    expect(covers(record, { ...record, serverId: 't' })).toBe(false);
    expect(covers(record, { ...record, scopes: ['a'] })).toBe(false);
    expect(covers(record, { ...record, requested: ['a', 'b'] })).toBe(false);
    expect(covers(record, { ...record, account: 'other@example.com' })).toBe(false);
    // 교환 관문(화면 없음)은 인가 요청의 scope 로 견준다.
    expect(covers(record, { ...record, scopes: ['a'], page: null })).toBe(true);
  });

  it('권한을 주는 화면이 아닌 카드의 「허락」은 덮지 않는다', () => {
    const once = { ...record, grants: false };
    expect(covers(once, record)).toBe(false);
    expect(covers(once, { ...record, page: null })).toBe(false);
  });

  it('계정을 모르던 「허락」은 덮지 않는다', () => {
    const unknown = { ...record, account: null };
    expect(covers(unknown, unknown)).toBe(false);
    expect(covers(unknown, record)).toBe(false);
  });
});
