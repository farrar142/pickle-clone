// 조용한 시간(명세 11 §11, 21 §16.21): 사용자 시간대의 23:00~08:00 이 기본이고 설정에서 끄거나 바꾼다. 상태를 두지 않고 그때의 값으로 판정한다.
import { instantOf, QUIET_FROM_HOUR, QUIET_TO_HOUR, wallTime, type AutomationOptions, type AutomationTrigger } from '@pickle/protocol';

export { QUIET_FROM_HOUR, QUIET_TO_HOUR };
/** 조용한 시간이 끝나고 이만큼 안에 가는 브리핑은 모음 알림을 대신한다. */
export const BRIEFING_WINDOW_MS = 10 * 60_000;
const DAY = 24 * 60 * 60_000;

/** 사용자가 설정한 조용한 시간(`users` 의 칸 이름과 같다). 시작과 끝은 0~23시이고 서로 다르다. */
export interface QuietHours {
  quietOn: boolean;
  quietFrom: number;
  quietTo: number;
}

export const DEFAULT_QUIET: QuietHours = { quietOn: true, quietFrom: QUIET_FROM_HOUR, quietTo: QUIET_TO_HOUR };

export function isQuiet(at: Date, timeZone: string, q: QuietHours = DEFAULT_QUIET): boolean {
  if (!q.quietOn) return false;
  const hour = wallTime(at, timeZone).getUTCHours();
  // 자정을 넘는 구간(23~8)과 넘지 않는 구간(1~7).
  return q.quietFrom > q.quietTo ? hour >= q.quietFrom || hour < q.quietTo : hour >= q.quietFrom && hour < q.quietTo;
}

/** `at` 이 속한 조용한 시간이 끝나는 때. */
export function quietEnd(at: Date, timeZone: string, q: QuietHours = DEFAULT_QUIET): Date {
  const wall = wallTime(at, timeZone);
  const day = Math.floor(wall.getTime() / DAY) * DAY + (wall.getUTCHours() >= q.quietTo ? DAY : 0);
  return instantOf(new Date(day + q.quietTo * 3_600_000), timeZone);
}

/** `at` 이 조용한 시간이 끝난 뒤 10분 안이다. */
export function inBriefingWindow(at: Date, timeZone: string, q: QuietHours = DEFAULT_QUIET): boolean {
  const wall = wallTime(at, timeZone);
  return wall.getUTCHours() === q.quietTo && wall.getUTCMinutes() * 60_000 < BRIEFING_WINDOW_MS;
}

/** 때를 사용자가 정한 것: 평일의 정한 시각, 「약속 N분 전」. 밤에도 바로 울리고 묶지 않는다. */
export function isTimed(trigger: AutomationTrigger): boolean {
  return (trigger.type === 'cycle' && trigger.every === 'weekdays') || (trigger.type === 'calendar' && trigger.when === 'before');
}

export function ringsAtNight(a: { trigger: unknown; options: unknown }): boolean {
  return (a.options as AutomationOptions).ringAtNight === true || isTimed(a.trigger as AutomationTrigger);
}
