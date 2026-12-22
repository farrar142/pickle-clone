export const TIMED_OUT = Symbol('timed out');

/** `work` 를 `ms` 까지만 기다린다. 넘으면 `TIMED_OUT`(`work` 는 버려 둔다). */
export async function within<T>(ms: number, work: Promise<T>): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<typeof TIMED_OUT>((resolve) => (timer = setTimeout(() => resolve(TIMED_OUT), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
