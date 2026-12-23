import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveDeadline } from '@pickle/protocol';
import { ActivityReporter } from '../src/reporter.js';

beforeEach(() => vi.useFakeTimers({ now: 0 }));
afterEach(() => vi.useRealTimers());

/** 창 30초, 남은 10분. */
function make(deadline: LiveDeadline = { remainingMs: 600_000, capped: false }) {
  const sent: Array<{ at: number; idleMs: number }> = [];
  const state = { answer: (): LiveDeadline | null => ({ remainingMs: 600_000, capped: false }), gone: 0, shown: [] as LiveDeadline[] };
  const reporter = new ActivityReporter({
    api: {
      activity: async (req) => {
        sent.push({ at: Date.now(), idleMs: req.idleMs });
        return state.answer();
      },
    },
    session: { requestId: 'r1', session: 1 },
    windowMs: 30_000,
    deadline,
    onDeadline: (d) => state.shown.push(d),
    onGone: () => state.gone++,
  });
  return { reporter, sent, state };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('조작 알리기', () => {
  it('창이 끝날 때 마지막 조작의 idleMs 로 한 번 보낸다', async () => {
    const { reporter, sent, state } = make();
    reporter.input();
    await wait(10_000);
    reporter.input();
    await wait(60_000);
    expect(sent).toEqual([{ at: 30_000, idleMs: 20_000 }]);
    expect(state.shown).toHaveLength(1);
  });

  it('남은 시간이 창의 두 배보다 적으면 바로 보내고, 창의 1/6 보다 잦지 않다', async () => {
    const { reporter, sent, state } = make({ remainingMs: 59_000, capped: false });
    state.answer = () => ({ remainingMs: 40_000, capped: false });
    reporter.input();
    await wait(0);
    expect(sent).toEqual([{ at: 0, idleMs: 0 }]);
    await wait(1000);
    reporter.input();
    await wait(3999);
    expect(sent).toHaveLength(1);
    await wait(1);
    expect(sent[1]).toEqual({ at: 5000, idleMs: 4000 });
  });

  it('capped 면 더 보내지 않는다', async () => {
    const { reporter, sent, state } = make();
    state.answer = () => ({ remainingMs: 100_000, capped: true });
    reporter.input();
    await wait(30_000);
    reporter.input();
    await wait(300_000);
    expect(sent).toHaveLength(1);
    expect(state.shown).toEqual([{ remainingMs: 100_000, capped: true }]);
  });

  it('실패하면 마지막 조작 시각을 지닌 채 2초 간격으로 다시 보낸다', async () => {
    const { reporter, sent, state } = make();
    state.answer = () => {
      throw new Error('503');
    };
    reporter.input();
    await wait(34_000);
    state.answer = () => ({ remainingMs: 600_000, capped: false });
    await wait(60_000);
    expect(sent).toEqual([
      { at: 30_000, idleMs: 30_000 },
      { at: 32_000, idleMs: 32_000 },
      { at: 34_000, idleMs: 34_000 },
      { at: 36_000, idleMs: 36_000 },
    ]);
    expect(state.gone).toBe(0);
  });

  it('0행 답이면 한 번 알리고 멈춘다', async () => {
    const { reporter, sent, state } = make();
    state.answer = () => null;
    reporter.input();
    await wait(30_000);
    reporter.input();
    await wait(60_000);
    expect([sent.length, state.gone]).toEqual([1, 1]);
  });

  it('닫을 때 남은 창을 바로 보내고, 닫힌 뒤 실패는 마감까지만 다시 보낸다', async () => {
    const { reporter, sent, state } = make({ remainingMs: 90_000, capped: false });
    state.answer = () => {
      throw new Error('down');
    };
    reporter.input();
    await wait(1000);
    await reporter.close();
    expect(sent).toEqual([{ at: 1000, idleMs: 1000 }]);
    await wait(600_000);
    expect(sent.at(-1)!.at).toBeLessThanOrEqual(91_000);
  });
});
