import { describe, expect, it } from 'vitest';
import type { WatchedMail } from '../../src/connect/mailWatch.js';
import { readable, shape } from '../../src/proactive/judge.js';
import { blockedForReader } from '../../src/proactive/policy.js';

const mail = (subject: string, over: Partial<WatchedMail> = {}): WatchedMail => ({
  id: subject, thread: subject, from: '김하늘 <haneul@example.com>', subject, snippet: '', date: new Date('2027-01-02T03:00:00Z'), bulk: false, skip: false, body: async () => '', ...over,
});

describe('읽는 모델에 넣지 않는 메일', () => {
  it.each([
    '로그인 인증번호', 'Your verification code', 'ワンタイムパスワードのお知らせ', '您的驗證碼', 'GİRİŞ KODU',
  ])('%s', (subject) => expect(blockedForReader(mail(subject))).toBe(true));

  it.each(['점심 약속', 'Meeting next Tuesday', '打ち合わせの日程', '카드 이용대금 명세서', '진료 예약 안내', 'ご請求金額のお知らせ', '信用卡帳單', 'Ödeme bilgisi'])('%s 은 넣는다', (subject) => expect(blockedForReader(mail(subject))).toBe(false));

  it('광고·목록 메일, 보기 시작하기 전, 하루 넘은 것은 뺀다', () => {
    const o = { since: new Date('2027-01-02T00:00:00Z'), now: new Date('2027-01-02T04:00:00Z') };
    const kept = mail('약속');
    const dropped = [
      mail('a', { bulk: true }), mail('b', { listed: true }), mail('c', { skip: true }),
      mail('d', { date: new Date('2027-01-01T23:59:00Z') }),
    ];
    expect(readable([kept, ...dropped], o)).toEqual([kept]);
    expect(readable([kept], { since: new Date(0), now: new Date('2027-01-03T04:00:00Z') })).toEqual([]);
  });
});

describe('판정 답의 꼴', () => {
  const batch = [mail('하나'), mail('둘'), mail('셋')];
  const o = { now: new Date('2027-01-02T03:00:00Z'), timeZone: 'Asia/Seoul' };
  const item = (over: object) => ({ mail: 1, kind: 'event', start: '2027-01-05T15:00', name: '점심', drop: false, ...over });

  it('목록 밖 번호·버림·다른 종류·지난 날짜·읽을 수 없는 날짜·빈 이름은 버린다', () => {
    const bad = [item({ mail: 9 }), item({ drop: true }), item({ kind: 'deadline' }), item({ start: '2027-01-01' }), item({ start: '내일' }), item({ name: '' }), null];
    expect(shape({ items: bad }, batch, o)).toEqual([]);
  });

  it('같은 메일은 하나, 이름의 링크와 긴 숫자는 가린다', () => {
    const got = shape({ items: [item({ name: '점심 https://example.com/x 123456789' }), item({})] }, batch, o)!;
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'event', event: { title: expect.not.stringMatching(/example\.com|123456789/) } });
  });

  it('items 가 없으면 null', () => expect(shape({ matches: [] }, batch, o)).toBeNull());
});
