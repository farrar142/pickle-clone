// 실제 전화의 과금 기간·분 계산(명세 14 §10).
import { describe, expect, it } from 'vitest';
import { billedMinutes, isPhoneNight, nextPhoneMorning, phoneBillingPeriod, realPhoneDayStart, realPhoneRefusalText, reserveMinutes } from '../src/index.js';

const kst = (s: string): Date => new Date(`${s}+09:00`);

describe('실제 전화의 시각', () => {
  it('21:00 부터 08:00 전까지가 밤이다', () => {
    expect(['2026-12-29T20:59:59', '2026-12-29T21:00:00', '2026-12-30T07:59:59', '2026-12-30T08:00:00'].map((s) => isPhoneNight(kst(s)))).toEqual([false, true, true, false]);
    expect(nextPhoneMorning(kst('2026-12-29T21:00:00'))).toEqual(kst('2026-12-30T08:00:00'));
    expect(nextPhoneMorning(kst('2026-12-30T03:00:00'))).toEqual(kst('2026-12-30T08:00:00'));
  });

  it('하루 통수는 서울의 0시에 새로 센다', () => {
    expect(realPhoneDayStart(kst('2026-12-30T00:00:00'))).toEqual(kst('2026-12-30T00:00:00'));
    expect(realPhoneDayStart(kst('2026-12-29T23:59:59'))).toEqual(kst('2026-12-29T00:00:00'));
  });

  it('과금 기간은 구독 시각부터 한 달씩이고 없는 날은 말일이다', () => {
    const anchor = kst('2026-12-31T14:30:00');
    expect(phoneBillingPeriod(kst('2027-02-15T00:00:00'), anchor)).toEqual({ start: kst('2027-01-31T14:30:00'), end: kst('2027-02-28T14:30:00') });
    expect(phoneBillingPeriod(kst('2027-02-28T14:30:00'), anchor)).toEqual({ start: kst('2027-02-28T14:30:00'), end: kst('2027-03-31T14:30:00') });
    expect(phoneBillingPeriod(kst('2027-02-28T14:29:59'), anchor).start).toEqual(kst('2027-01-31T14:30:00'));
    expect(phoneBillingPeriod(kst('2026-12-29T12:00:00'), null)).toEqual({ start: kst('2026-12-01T00:00:00'), end: kst('2027-01-01T00:00:00') });
  });

  it('분은 올리고, 2분이 안 남으면 잡지 않는다', () => {
    expect([0, 1, 60, 61].map(billedMinutes)).toEqual([0, 1, 1, 2]);
    expect([1, 2, 4, 5, 40].map(reserveMinutes)).toEqual([null, 2, 4, 5, 5]);
    expect(realPhoneRefusalText({ reason: 'month', until: kst('2027-01-01T00:00:00') }, 3)).toBe('이번 달 실제 전화 시간을 다 썼어요. 1월 1일부터 다시 걸 수 있어요.');
  });
});
