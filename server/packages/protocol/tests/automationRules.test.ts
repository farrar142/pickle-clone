import { withoutWhen } from '../src/automationRules.js';
import { describe, expect, it } from 'vitest';

describe('이름에서 날짜를 뺀다', () => {
  it.each([
    ['Today: call the dentist', 'Call the dentist'],
    ['Call the dentist tomorrow at 3 PM', 'Call the dentist'],
    ['今日の午後3時に歯医者に電話する', '歯医者に電話する'],
    ['오늘 치과 갈 시간', '치과 갈 시간'],
    ["Buy today's paper", "Buy today's paper"],
    ['今日の', '今日の'],
  ])('%s → %s', (text, want) => expect(withoutWhen(text)).toBe(want));
});
