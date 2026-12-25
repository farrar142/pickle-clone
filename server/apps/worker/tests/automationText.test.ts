// 할 일 글이 쓰이는 곳, 글에 적힌 시각·간격과 주기의 맞춤, 지켜보는 페이지의 한 줄(명세 11 §9·§14).
import { describe, expect, it } from 'vitest';
import { addsOtherSchedule, pageLabel, usesInstruction, withoutStaleSchedule, type CycleTrigger } from '@pickle/protocol';

const at = (time: string): CycleTrigger => ({ type: 'cycle', every: 'weekdays', time });
const each = (hours: number): CycleTrigger => ({ type: 'cycle', every: 'hours', hours });

describe('할 일 글', () => {
  it('작업의 지시와 주기 알림의 말풍선에만 쓰인다', () => {
    expect([usesInstruction('mail', 'task'), usesInstruction('cycle', 'notify')]).toEqual([true, true]);
    expect(['mail', 'calendar', 'web'].map((t) => usesInstruction(t, 'notify'))).toEqual([false, false, false]);
    expect(usesInstruction('mail', 'event_card')).toBe(false);
  });

  it.each([
    [at('09:00'), '물 마시라고 알려 줘', '10시에 물 마시라고 알려 줘', true],
    [at('09:00'), '물 마시라고 알려 줘', '평일 오후 9시 물 마시라고 알려 줘', true],
    [at('09:00'), '물 마시라고 알려 줘', '두 시간마다 물 마시라고 알려 줘', true],
    [at('09:00'), '물 마시라고 알려 줘', '30분마다 물 마시라고 알려 줘', true],
    [at('09:00'), '물 마시라고 알려 줘', '평일 아침 9시에 물 마시라고 알려 줘', false],
    [at('09:00'), '물 마시라고 알려 줘', '3시 회의 준비하라고 알려 줘', false],
    [at('21:30'), '약', '매일 9시 반에 약', false],
    [each(2), '물', '두 시간마다 물', false],
    [each(2), '물', '3시간마다 물', true],
    [at('09:00'), '3시에 회의 있다고 알려 줘', '3시에 회의 있다고 꼭 알려 줘', false],
  ])('%j 「%s」→「%s」 주기와 어긋나는 것을 새로 적었는가: %s', (t, before, after, expected) => {
    expect(addsOtherSchedule(t, before, after)).toBe(expected);
  });

  it('주기를 고치면 앞 시각·간격만 글에서 뺀다', () => {
    expect(withoutStaleSchedule('평일 아침 9시에 3시 회의를 알려 줘', at('09:00'), at('10:00'))).toBe('평일 3시 회의를 알려 줘');
    expect(withoutStaleSchedule('두 시간마다 물 마시라고 해', each(2), each(3))).toBe('물 마시라고 해');
    expect(withoutStaleSchedule('9시에', at('09:00'), at('10:00'))).toBe('9시에');
    expect(withoutStaleSchedule('물 마시라고 해', at('09:00'), at('10:00'))).toBe('물 마시라고 해');
  });
});

describe('지켜보는 페이지의 한 줄', () => {
  it('이름이 있으면 「」 안에, 없으면 주소의 뒷부분', () => {
    expect(pageLabel('https://shop.test/p/1', '머그')).toBe('「머그」');
    expect(pageLabel('https://shop.test/p/1?c=2')).toBe('p/1?c=2');
    expect(pageLabel('https://shop.test/%EB%A8%B8%EA%B7%B8/')).toBe('머그');
    expect(pageLabel('https://shop.test/')).toBeUndefined();
    expect(pageLabel(`https://shop.test/${'a'.repeat(40)}/9`)).toBe(`…${'a'.repeat(27)}/9`);
  });
});
