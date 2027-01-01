// 취소표 지켜보기의 확인 간격(명세 21 §16.18). `SEAT_WATCH_SECONDS`·`SEAT_WATCH_COMPUTER_SECONDS` 로 바꾸고 1분보다 짧아지지 않는다.
import { CHECK_EVERY, SEATS_EVERY, type AutomationTrigger } from '@pickle/protocol';

const ENV = { fetch: 'SEAT_WATCH_SECONDS', computer: 'SEAT_WATCH_COMPUTER_SECONDS' } as const;

export const isSeatWatch = (trigger: unknown): boolean => (trigger as AutomationTrigger).type === 'web' && (trigger as { seats?: boolean }).seats === true;

export function seatEveryMs(method: 'fetch' | 'computer', env: NodeJS.ProcessEnv = process.env): number {
  const seconds = Number(env[ENV[method]]);
  return seconds > 0 ? Math.max(seconds * 1000, SEATS_EVERY.min) : SEATS_EVERY[method];
}

/** 지켜보기 하나의 확인 간격. */
export const webEveryMs = (trigger: unknown, method: 'fetch' | 'computer', env: NodeJS.ProcessEnv = process.env): number => (isSeatWatch(trigger) ? seatEveryMs(method, env) : CHECK_EVERY[method]);
