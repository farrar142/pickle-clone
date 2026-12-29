import { describe, expect, it } from 'vitest';
import { automationCondition, automationTitle, checkEveryText, endsText, nextCycleAt, parsePeriod, parseSwitchAt, spokenTitle } from '../src/index.js';

const HOUR = 3_600_000;
/** 서울 2026-12-24(목) 14:00. */
const NOW = new Date('2026-12-24T05:00:00Z');
const read = (text: string) => parsePeriod(text, 'Asia/Seoul', NOW);
const until = (iso: string) => ({ at: new Date(iso).toISOString() });

describe('자동화의 조건 한 줄', () => {
  it('낱말이 이미 그 말로 끝나면 겹쳐 붙이지 않는다', () => {
    const mail = { type: 'mail' as const, from: [], about: '결제 관련 메일' };
    expect(automationCondition(mail)).toBe('결제 관련 메일');
    expect(automationTitle(mail, '2시간동안 5분마다 메일 체크해서 결제 관련 메일 있으면 알려줘')).toBe('결제 관련 메일');
    expect(automationCondition({ type: 'mail', from: ['택배'] })).toBe('택배 메일');
    expect(automationCondition({ type: 'calendar', when: 'changed', words: ['가족 일정'] })).toBe('가족 일정이 새로 잡히거나 바뀌면');
    expect(automationCondition({ type: 'calendar', when: 'before', minutes: 60, words: ['회의'] })).toBe('회의 일정 1시간 전');
  });

  it('확인 간격은 종류마다 다르다', () => {
    expect([checkEveryText('mail'), checkEveryText('calendar'), checkEveryText('web'), checkEveryText('cycle')]).toEqual(['5분마다 확인', '5분마다 확인', '1시간마다(작업 컴퓨터로 보면 3시간마다) 확인', null]);
  });
});

describe('끝나는 때 읽기', () => {
  it('기간은 길이로, 「까지」는 그곳의 시각으로 읽는다', () => {
    expect(read('2시간동안')).toEqual({ forMs: 2 * HOUR });
    expect(read('한 시간 반 동안')).toEqual({ forMs: 1.5 * HOUR });
    expect(read('일주일 동안')).toEqual({ forMs: 7 * 24 * HOUR });
    expect(read('오늘까지')).toEqual(until('2026-12-24T14:59:00Z'));
    expect(read('금요일까지')).toEqual(until('2026-12-25T14:59:00Z'));
    expect(read('다음 주 월요일까지')).toEqual(until('2026-12-28T14:59:00Z'));
    expect(read('12월 31일까지')).toEqual(until('2026-12-31T14:59:00Z'));
    expect(read('내일 오전 9시까지')).toEqual(until('2026-12-25T00:00:00Z'));
    expect(read('3시까지')).toEqual(until('2026-12-24T06:00:00Z'));
    expect(read('오전 9시까지')).toEqual(until('2026-12-24T00:00:00Z'));
  });

  it('간격이나 알 수 없는 말은 기한이 아니다', () => {
    for (const text of ['5분마다', '이번 달까지', '끝까지', '2월 30일까지']) expect(read(text)).toBeNull();
  });

  it('오늘이면 시각만, 하루 끝이면 날짜만 보인다', () => {
    const text = (iso: string) => endsText(new Date(iso), 'Asia/Seoul', NOW);
    expect(text('2026-12-24T08:42:00Z')).toBe('오후 5:42까지');
    expect(text('2026-12-25T00:00:00Z')).toBe('12월 25일 오전 9:00까지');
    expect(text('2026-12-25T14:59:00Z')).toBe('12월 25일까지');
  });
});

describe('부탁한 말이 그대로 읽히는 조건과 이름', () => {
  it('조건구는 「메일」 뒤 괄호에 둔다', () => {
    expect(automationCondition({ type: 'mail', from: [], about: '광고메일 빼고' })).toBe('새 메일(광고메일 빼고)');
    expect(automationCondition({ type: 'mail', from: ['출금'], about: '10만원 넘는것만' })).toBe('출금 메일(10만원 넘는것만)');
  });

  it('시각 뒤의 「마다」를 이름에 남기지 않는다', () => {
    expect(automationTitle({ type: 'cycle', every: 'weekdays', time: '08:00' }, '평일 아침 8시마다 오늘 일정 정리해서 알려줘')).toBe('오늘 일정 정리해서 알려줘');
  });

  it('지켜보기의 뜻 조건을 보인다', () => {
    expect(automationCondition({ type: 'web', url: 'https://school.example.com/notice', watch: 'items', about: '장학금 관련만' })).toBe('school.example.com · 새 글이 올라오면(장학금 관련만)');
  });
});

describe('정한 때에 다시 켜기·끄기의 때 읽기', () => {
  const at = (text: string) => parseSwitchAt(text, 'Asia/Seoul', NOW)?.toISOString() ?? null;
  const iso = (s: string) => new Date(s).toISOString();

  it('시각·날·기간을 그곳의 시각으로 읽고, 날만 말하면 그날 0시다', () => {
    expect(at('내일 아침 9시에')).toBe(iso('2026-12-25T00:00:00Z'));
    expect(at('저녁 6시에')).toBe(iso('2026-12-24T09:00:00Z'));
    expect(at('6시에')).toBe(iso('2026-12-24T09:00:00Z'));
    expect(at('오전 9시에')).toBe(iso('2026-12-25T00:00:00Z'));
    expect(at('월요일부터')).toBe(iso('2026-12-27T15:00:00Z'));
    expect(at('내일 아침에')).toBe(iso('2026-12-24T23:00:00Z'));
    expect(at('1시간 뒤에')).toBe(iso('2026-12-24T06:00:00Z'));
    expect(at('30분 있다가')).toBe(iso('2026-12-24T05:30:00Z'));
    expect(at('3일 동안')).toBe(iso('2026-12-27T05:00:00Z'));
    expect(at('내일까지')).toBe(iso('2026-12-25T14:59:00Z'));
  });

  it('되풀이하는 말과 못 알아듣는 말은 때가 아니다', () => {
    for (const text of ['매일 밤 11시에', '평일마다 9시에', '나중에', '이번 달 말에']) expect(at(text)).toBeNull();
  });
});

describe('요일을 뺀 주기와 낱말 제외, 위쪽 기준', () => {
  it('뺀 요일의 회차는 건너뛰고 간격의 격자는 지킨다', () => {
    const trigger = { type: 'cycle' as const, every: 'hours' as const, hours: 5, exceptDays: [6, 0] };
    // 금 23:00(서울) 다음 회차는 토·일을 지나 월 01:00.
    const from = new Date('2026-12-25T14:00:00Z');
    expect(nextCycleAt(trigger, 'Asia/Seoul', from, from).toISOString()).toBe('2026-12-27T16:00:00.000Z');
  });

  it('조건 한 줄', () => {
    expect(automationCondition({ type: 'cycle', every: 'hours', hours: 2, exceptDays: [6, 0] })).toBe('2시간마다(주말 빼고)');
    expect(automationCondition({ type: 'cycle', every: 'hours', hours: 3, exceptDays: [2, 4] })).toBe('3시간마다(화·목 빼고)');
    expect(automationCondition({ type: 'calendar', when: 'changed', words: [], except: ['회식'] })).toBe('일정(「회식」 빼고)이 새로 잡히거나 바뀌면');
    expect(automationCondition({ type: 'calendar', when: 'before', minutes: 30, words: ['회의'], except: ['주간', '점심'] })).toBe('회의 일정(「주간」·「점심」 빼고) 30분 전');
    expect(automationCondition({ type: 'web', url: 'https://fx.example.com/usd', watch: 'price', above: 1400 })).toBe('fx.example.com · 1,400원 위로 올라가면');
  });

  it('요일을 뺀 주기의 이름은 빼는 말 없이 짓는다', () => {
    const trigger = { type: 'cycle' as const, every: 'hours' as const, hours: 2, exceptDays: [6, 0] };
    expect(automationTitle(trigger, '주말 빼고 2시간마다 물 마시라고 알려줘')).toBe('물 마시라고 알려줘');
    expect(spokenTitle('물 마시기', '2시간마다 주말은 빼고 물 마시라고 알려줘', trigger)).toBe('물 마시기');
  });
});
