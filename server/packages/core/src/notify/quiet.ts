// 조용한 시간(명세 11 §11): 사용자 시간대의 23:00~08:00. 상태를 두지 않고 그때의 시간대로 판정한다.
import { instantOf, QUIET_FROM_HOUR, QUIET_TO_HOUR, wallTime, type AutomationOptions, type AutomationTrigger } from '@pickle/protocol';

export { QUIET_FROM_HOUR, QUIET_TO_HOUR };
/** 아침 8시부터 이만큼 안에 가는 브리핑은 모음 알림을 대신한다. */
export const BRIEFING_WINDOW_MS = 10 * 60_000;
const DAY = 24 * 60 * 60_000;

export function isQuiet(at: Date, timeZone: string): boolean {
  const hour = wallTime(at, timeZone).getUTCHours();
  return hour >= QUIET_FROM_HOUR || hour < QUIET_TO_HOUR;
}

/** `at` 이 속한 날의 08:00. 23시 뒤면 다음 날이다. */
export function quietEnd(at: Date, timeZone: string): Date {
  const wall = wallTime(at, timeZone);
  const day = Math.floor(wall.getTime() / DAY) * DAY + (wall.getUTCHours() >= QUIET_FROM_HOUR ? DAY : 0);
  return instantOf(new Date(day + QUIET_TO_HOUR * 3_600_000), timeZone);
}

/** `at` 이 08:00~08:10 이다. */
export function inBriefingWindow(at: Date, timeZone: string): boolean {
  const wall = wallTime(at, timeZone);
  return wall.getUTCHours() === QUIET_TO_HOUR && wall.getUTCMinutes() * 60_000 < BRIEFING_WINDOW_MS;
}

/** 때를 사용자가 정한 것: 평일의 정한 시각, 「약속 N분 전」. 밤에도 바로 울리고 묶지 않는다. */
export function isTimed(trigger: AutomationTrigger): boolean {
  return (trigger.type === 'cycle' && trigger.every === 'weekdays') || (trigger.type === 'calendar' && trigger.when === 'before');
}

export function ringsAtNight(a: { trigger: unknown; options: unknown }): boolean {
  return (a.options as AutomationOptions).ringAtNight === true || isTimed(a.trigger as AutomationTrigger);
}
