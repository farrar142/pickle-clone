// 관리자 화면의 날짜·시각. 사용자의 시간대와 상관없이 한국 시간으로 보인다.
import { DEFAULT_TIME_ZONE, wallTime } from '@pickle/protocol';

const wall = (at: Date): Date => wallTime(at, DEFAULT_TIME_ZONE);
const dayOf = (at: Date): number => Math.floor(wall(at).getTime() / 86_400_000);
const two = (n: number): string => String(n).padStart(2, '0');

/** 「14:05」 */
export const clock = (at: Date): string => `${two(wall(at).getUTCHours())}:${two(wall(at).getUTCMinutes())}`;
/** 「1월 4일」 */
export const monthDay = (at: Date): string => `${wall(at).getUTCMonth() + 1}월 ${wall(at).getUTCDate()}일`;
/** 「2026년 12월 21일」 */
export const fullDate = (at: Date): string => `${wall(at).getUTCFullYear()}년 ${monthDay(at)}`;

/** 「오늘 14:31」, 「어제 09:05」, 「12월 30일」, 지난해부터는 「2025년 12월 30일」. */
export function dayLabel(at: Date, now: Date): string {
  const ago = dayOf(now) - dayOf(at);
  if (ago === 0) return `오늘 ${clock(at)}`;
  if (ago === 1) return `어제 ${clock(at)}`;
  return wall(at).getUTCFullYear() === wall(now).getUTCFullYear() ? monthDay(at) : fullDate(at);
}
