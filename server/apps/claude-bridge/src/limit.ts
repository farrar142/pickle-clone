/** 동시에 도는 `claude` 수의 상한. 자리가 없으면 잠깐 줄을 서고, 그래도 없으면 `null`. */
export function createLimit(max: number, waitMs: number, maxWaiting: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  };
  return (signal: AbortSignal): Promise<(() => void) | null> => {
    if (running < max) {
      running += 1;
      return Promise.resolve(release);
    }
    if (waiting.length >= maxWaiting || signal.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      const take = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', giveUp);
        resolve(release);
      };
      const giveUp = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', giveUp);
        waiting.splice(waiting.indexOf(take), 1);
        resolve(null);
      };
      const timer = setTimeout(giveUp, waitMs);
      signal.addEventListener('abort', giveUp, { once: true });
      waiting.push(take);
    });
  };
}
