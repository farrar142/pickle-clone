// 실제 전화의 밤(명세 14 §10.2): `Asia/Seoul` 21:00~08:00 에는 걸지 않는다. 서머타임이 없어 고정 +9 다.

import { isPhoneDevClock } from './phoneFake.js';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const SEOUL = 9 * HOUR;
const NIGHT_FROM = 21 * HOUR;
const MORNING = 8 * HOUR;

const sinceMidnight = (at: Date): number => (((at.getTime() + SEOUL) % DAY) + DAY) % DAY;

export function isPhoneNight(at: Date): boolean {
  if (isPhoneDevClock()) return false;
  const t = sinceMidnight(at);
  return t >= NIGHT_FROM || t < MORNING;
}

/** [at] 뒤의 첫 08:00. */
export function nextPhoneMorning(at: Date): Date {
  const t = sinceMidnight(at);
  return new Date(at.getTime() - t + MORNING + (t < MORNING ? 0 : DAY));
}
