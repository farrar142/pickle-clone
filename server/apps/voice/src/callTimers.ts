import type { Clock } from './conversation.js';

/** 한 통화의 타이머. 통화가 끝난 뒤에는 부르지 않고, [cancelAll] 로 남은 것을 거둔다. */
export function callTimers(clock: Pick<Clock, 'after'>, over: () => boolean) {
  const timers = new Set<() => void>();
  const after = (ms: number, fn: () => void): (() => void) => {
    const cancel = clock.after(Math.max(0, ms), () => {
      timers.delete(cancel);
      if (!over()) fn();
    });
    timers.add(cancel);
    return () => {
      cancel();
      timers.delete(cancel);
    };
  };
  const cancelAll = (): void => {
    for (const cancel of timers) cancel();
    timers.clear();
  };
  return { after, cancelAll };
}
