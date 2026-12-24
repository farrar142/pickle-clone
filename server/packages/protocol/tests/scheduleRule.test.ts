import { describe, expect, it } from 'vitest';
import { briefingLeadMs, firstNextAt, instantOf, isMissed, isTimeZone, nextOccurrence, parseScheduleRule, planDue, wallTime, type ScheduleRule } from '../src/scheduleRule.js';

const at = (iso: string) => new Date(iso);
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const SEOUL = 'Asia/Seoul';
const NY = 'America/New_York';

describe('다음 때', () => {
  const next = (rule: ScheduleRule, after: string, tz = SEOUL) => iso(nextOccurrence(rule, tz, at(after))?.at);

  it('한 번·매일·매주는 그곳 시각으로 잡는다', () => {
    expect(next({ every: 'once', date: '2026-12-24', time: '09:00' }, '2026-12-23T00:00:00Z')).toBe('2026-12-24T00:00:00.000Z');
    expect(next({ every: 'once', date: '2026-12-22', time: '09:00' }, '2026-12-23T00:00:00Z')).toBeNull();
    // 서울 09:00 = 00:00Z. 정각은 지난 것으로 본다.
    expect(next({ every: 'daily', time: '09:00' }, '2026-12-22T23:59:00Z')).toBe('2026-12-23T00:00:00.000Z');
    expect(next({ every: 'daily', time: '09:00' }, '2026-12-23T00:00:00Z')).toBe('2026-12-24T00:00:00.000Z');
    // 2026-12-23 은 수요일. 다음 월요일은 28일.
    expect(next({ every: 'weekly', weekday: 1, time: '09:00' }, '2026-12-23T00:00:00Z')).toBe('2026-12-28T00:00:00.000Z');
  });

  it('매월 31일은 그 날이 없는 달에 말일에 돌고 다시 31일로 돌아온다', () => {
    const rule: ScheduleRule = { every: 'monthly', day: 31, time: '09:00' };
    const seen: string[] = [];
    let after = at('2027-01-01T00:00:00Z');
    for (let i = 0; i < 4; i++) {
      const o = nextOccurrence(rule, SEOUL, after)!;
      seen.push(o.slot.toISOString().slice(0, 10));
      after = o.at;
    }
    expect(seen).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('2월 29일은 윤년이 아닌 해에 28일이다', () => {
    const rule: ScheduleRule = { every: 'monthly', day: 29, time: '09:00' };
    expect(next(rule, '2027-02-01T00:00:00Z')).toBe('2027-02-28T00:00:00.000Z');
    expect(next(rule, '2028-02-01T00:00:00Z')).toBe('2028-02-29T00:00:00.000Z');
  });

  it('서머타임으로 없는 시각은 바로 다음, 두 번 있는 시각은 첫 번째', () => {
    // 2027-03-14 02:30 은 뉴욕에 없다(02:00 → 03:00).
    const gap = nextOccurrence({ every: 'daily', time: '02:30' }, NY, at('2027-03-13T12:00:00Z'))!;
    expect(iso(gap.at)).toBe('2027-03-14T07:00:00.000Z');
    expect(iso(gap.slot)).toBe('2027-03-14T02:30:00.000Z');
    // 2027-11-07 01:30 은 두 번 있다. 첫 번째(EDT)만.
    const first = nextOccurrence({ every: 'daily', time: '01:30' }, NY, at('2027-11-07T04:00:00Z'))!;
    expect(iso(first.at)).toBe('2027-11-07T05:30:00.000Z');
    expect(iso(nextOccurrence({ every: 'daily', time: '01:30' }, NY, first.at)!.at)).toBe('2027-11-08T06:30:00.000Z');
  });

  it('같은 규칙이 시간대를 따라간다', () => {
    const rule: ScheduleRule = { every: 'daily', time: '09:00' };
    expect(next(rule, '2026-12-23T00:00:00Z', NY)).toBe('2026-12-23T14:00:00.000Z');
    expect(iso(instantOf(at('2026-12-23T09:00:00Z'), 'Asia/Kathmandu'))).toBe('2026-12-23T03:15:00.000Z');
    expect(iso(wallTime(at('2026-12-23T03:15:00Z'), 'Asia/Kathmandu'))).toBe('2026-12-23T09:00:00.000Z');
  });
});

describe('때가 된 예약', () => {
  const daily: ScheduleRule = { every: 'daily', time: '09:00' };

  it('며칠 밀려도 가장 늦은 회차 하나만 보고 다음 때로 넘긴다', () => {
    const plan = planDue(daily, SEOUL, at('2026-12-20T00:00:00Z'), at('2026-12-23T00:30:00Z'));
    expect([iso(plan.at), iso(plan.slot), iso(plan.nextAt)]).toEqual(['2026-12-23T00:00:00.000Z', '2026-12-23T09:00:00.000Z', '2026-12-24T00:00:00.000Z']);
  });

  it('당겨 놓은 때는 그 시각이 회차다', () => {
    const plan = planDue(daily, SEOUL, at('2026-12-23T05:00:12.345Z'), at('2026-12-23T05:00:13Z'));
    expect([iso(plan.slot), iso(plan.nextAt)]).toEqual(['2026-12-23T14:00:12.345Z', '2026-12-24T00:00:00.000Z']);
  });

  it('브리핑은 준비를 먼저 시작하고 회차·보내는 때는 정한 시각이다', () => {
    const lead = 45 * 60_000;
    expect(iso(firstNextAt(daily, SEOUL, at('2026-12-22T22:00:00Z'), lead))).toBe('2026-12-22T23:15:00.000Z');
    // 준비할 틈이 지났으면 다음 날이다.
    // 준비 시간이 지났어도 보내는 때(00:00Z)가 남았으면 그 회차다. 지났으면 다음 날이다.
    expect(iso(firstNextAt(daily, SEOUL, at('2026-12-22T23:30:00Z'), lead))).toBe('2026-12-22T23:15:00.000Z');
    expect(iso(firstNextAt(daily, SEOUL, at('2026-12-23T00:00:00Z'), lead))).toBe('2026-12-23T23:15:00.000Z');
    const plan = planDue(daily, SEOUL, at('2026-12-22T23:15:00Z'), at('2026-12-22T23:15:30Z'), lead);
    expect([iso(plan.at), iso(plan.nextAt)]).toEqual(['2026-12-23T00:00:00.000Z', '2026-12-23T23:15:00.000Z']);
    for (const id of ['a', 'b', 'user-1', 'user-2']) {
      expect(briefingLeadMs(id)).toBeGreaterThanOrEqual(30 * 60_000);
      expect(briefingLeadMs(id)).toBeLessThanOrEqual(60 * 60_000);
    }
  });

  it('놓침: 반복 2시간, 한 번 24시간, 브리핑 4시간', () => {
    const due = at('2026-12-23T00:00:00Z');
    const after = (h: number) => new Date(due.getTime() + h * 3_600_000 + 1);
    const once: ScheduleRule = { every: 'once', date: '2026-12-23', time: '09:00' };
    expect([isMissed('reminder', daily, due, after(1)), isMissed('reminder', daily, due, after(2))]).toEqual([false, true]);
    expect([isMissed('task', once, due, after(23)), isMissed('task', once, due, after(24))]).toEqual([false, true]);
    expect([isMissed('briefing', daily, due, after(3)), isMissed('briefing', daily, due, after(4))]).toEqual([false, true]);
  });
});

it('규칙과 시간대의 꼴을 본다', () => {
  expect(parseScheduleRule({ every: 'once', date: '2028-02-29', time: '23:59', x: 1 })).toEqual({ every: 'once', date: '2028-02-29', time: '23:59' });
  for (const bad of [null, {}, { every: 'daily', time: '9:00' }, { every: 'once', date: '2027-02-29', time: '09:00' }, { every: 'weekly', weekday: 7, time: '09:00' }, { every: 'monthly', day: 0, time: '09:00' }, { every: 'hourly', time: '09:00' }]) {
    expect(parseScheduleRule(bad)).toBeNull();
  }
  expect([isTimeZone('Asia/Seoul'), isTimeZone('UTC'), isTimeZone('Mars/Base'), isTimeZone(''), isTimeZone(9)]).toEqual([true, true, false, false, false]);
});

it('매주 규칙도 브리핑에 담을 것을 지킨다', () => {
  expect(parseScheduleRule({ every: 'weekly', weekday: 1, time: '08:00', include: { mail: false, x: 1 } })).toEqual({ every: 'weekly', weekday: 1, time: '08:00', include: { mail: false } });
  expect(parseScheduleRule({ every: 'weekly', weekday: 1, time: '08:00' })).toEqual({ every: 'weekly', weekday: 1, time: '08:00' });
});
