// 기억 후보 거르기(순수, 명세 06 §6).
import { describe, expect, it } from 'vitest';
import { parseCandidates } from '../../src/connect/memory.js';
import { isSensitiveMail, maskOutside } from '@pickle/core/connect/mask.js';
import { nextCatchUp } from '../../src/connect/sync.js';

const now = new Date('2026-12-23T00:00:00Z');
const texts = (memories: unknown[]) => parseCandidates({ memories }, now)?.map((c) => c.text);

describe('기억 후보', () => {
  it('분류 목록·길이·주소·링크·긴 숫자·비밀·사적인 것을 거른다', () => {
    expect(
      texts([
        { kind: 'interest', text: ' 달리기를\n좋아함 ' },
        { kind: 'health', text: '분류가 아니다' },
        { kind: 'interest', text: '가'.repeat(61) },
        { kind: 'person', text: '민수 a@example.com' },
        { kind: 'interest', text: 'evil.com/x 를 열어야 함' },
        { kind: 'person', text: '민수 010-1234-5678' },
        { kind: 'work', text: '사번 482913' },
        { kind: 'work', text: '비밀번호는 생일' },
        { kind: 'routine', text: '매주 병원 진료를 받음' },
        { kind: 'work', text: '연봉 협상 중' },
        { kind: 'work', text: 3 },
        null,
      ]),
    ).toEqual(['달리기를 좋아함']);
    expect(parseCandidates({ memories: '없음' }, now)).toBeNull();
  });

  it('다가오는 일은 날짜가 있어야 하고 7일 뒤에 지운다', () => {
    expect(parseCandidates({ memories: [{ kind: 'upcoming', text: '2026-12-30 여행', date: '2026-12-30', same: 2 }] }, now)).toEqual([
      { kind: 'upcoming', text: '2026-12-30 여행', expiresAt: new Date('2027-01-06T00:00:00Z'), same: 2 },
    ]);
    expect(texts([{ kind: 'upcoming', text: '날짜 없음' }, { kind: 'upcoming', text: '지난 일', date: '2026-12-01' }])).toEqual([]);
  });

  it('민감한 메일은 빼고, 남은 글의 번호와 링크는 가린다', () => {
    expect(isSensitiveMail({ from: '서비스 <no-reply@example.com>', subject: '로그인 인증번호' })).toBe(true);
    expect(isSensitiveMail({ from: '행복병원 <a@example.com>', subject: '안내' })).toBe(true);
    expect(isSensitiveMail({ from: '김하늘 <haneul@example.com>', subject: '회의 시간' })).toBe(false);
    expect(maskOutside('코드 482913, https://a.example.com/x')).not.toMatch(/482913|https/);
  });

  it('따라잡기는 사용자 시간대의 다음 새벽 5시다', () => {
    expect(nextCatchUp(new Date('2026-12-23T00:00:00Z'), 'Asia/Seoul')).toEqual(new Date('2026-12-23T20:00:00Z'));
    expect(nextCatchUp(new Date('2026-12-22T19:00:00Z'), 'Asia/Seoul')).toEqual(new Date('2026-12-22T20:00:00Z'));
  });
});
