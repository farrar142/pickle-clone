import { describe, expect, it } from 'vitest';
import { automationCondition, automationTitle, checkEveryText, endsText, parsePeriod } from '../src/index.js';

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
