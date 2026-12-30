import { readFileSync } from 'node:fs';
import { parsePeerAlias } from '../src/peer.js';
import { describe, expect, it } from 'vitest';
import { BUILT_SCREEN_TARGETS, parseFeedbackEmail, SCREEN_TARGETS } from '../src/index.js';

describe('명세 16 뼈대', () => {
  it('의견 받는 주소는 메일 주소 모양만 받는다', () => {
    expect(parseFeedbackEmail(' feedback@example.com ')).toBe('feedback@example.com');
    for (const raw of [undefined, '', 'feedback', 'a@b', 'a b@example.com', 'a@example.com,b@example.com', 'mailto:a@example.com', 'a@example.com?subject=x']) {
      expect(parseFeedbackEmail(raw), String(raw)).toBeNull();
    }
  });

  it('만든 화면은 명세의 화면 이름 안에 있다', () => {
    expect(SCREEN_TARGETS).toHaveLength(19);
    for (const target of BUILT_SCREEN_TARGETS) expect(SCREEN_TARGETS).toContain(target);
    expect(BUILT_SCREEN_TARGETS).toEqual(expect.arrayContaining(['display', 'account', 'pickle']));
  });
});

describe('연락처 별명', () => {
  const japanese = ['佐藤', 'たなか', 'サトウ', 'ユーザー', '佐々木さん', 'ｱﾔ'];
  const other = ['민수', 'Tom (work)', 'a<b', 'x\ny', '😀😀'];
  it('일본어 글자를 받는다', () => {
    expect(japanese.map(parsePeerAlias)).toEqual(japanese);
    expect(other.map((s) => parsePeerAlias(s) !== null)).toEqual([true, true, false, false, false]);
  });
  it('앱의 ContactDetail 도 같은 글자를 받는다', () => {
    const app = readFileSync(new URL('../../../../android/ui/src/commonMain/kotlin/app/pickleclone/ui/peer/ContactDetail.kt', import.meta.url), 'utf8');
    const chars = new RegExp(`^(?:${/ALIAS_CHARS = Regex\("(.*)"\)/.exec(app)![1]!.replaceAll('\\\\', '\\')})$`, 'u');
    for (const s of [...japanese, ...other]) expect([s, chars.test(s)]).toEqual([s, parsePeerAlias(s) !== null]);
  });
});
