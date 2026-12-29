import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { drain } from '../src/drain.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const worker = () => {
  let done!: () => void;
  const closed = new Promise<void>((resolve) => (done = resolve));
  return { close: () => closed, done };
};

test('배포의 종료 신호는 하던 통화가 끝나기를 한 통의 상한까지 기다린다', async () => {
  // 통화가 없으면 바로 끝난다.
  const idle = new AbortController();
  await drain({ close: async () => {} }, idle);
  expect(idle.signal.aborted).toBe(false);

  // 통화가 끝나면 끊지 않고 끝난다.
  const call = worker();
  const ended = new AbortController();
  const waiting = drain(call, ended);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(ended.signal.aborted).toBe(false);
  call.done();
  await waiting;
  expect(vi.getTimerCount()).toBe(0);

  // 상한(울림 1분 + 통화 5분)을 넘기면 통화에 끝내라고 알린다.
  const long = worker();
  const over = new AbortController();
  over.signal.addEventListener('abort', () => long.done());
  const forced = drain(long, over);
  await vi.advanceTimersByTimeAsync(6 * 60_000);
  await forced;
  expect(over.signal.aborted).toBe(true);
});
