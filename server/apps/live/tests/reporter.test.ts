import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveDeadline } from '@pickle/protocol';
import { ActivityReporter } from '../src/reporter.js';

beforeEach(() => vi.useFakeTimers({ now: 0 }));
afterEach(() => vi.useRealTimers());

/** 창 30초, 남은 10분. */
function make(deadline: LiveDeadline = { remainingMs: 600_000, capped: false }, extension?: { driveMs: number; capInMs: number }) {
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
    extension,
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

describe('미리 늘려 보이기', () => {
  const extension = { driveMs: 600_000, capInMs: 3_600_000 };

  it('조작한 순간 조작 시간에서 여유를 뺀 만큼 보이고, 서버 답이 오면 그 값이다', async () => {
    const { reporter, state } = make({ remainingMs: 140_000, capped: false }, extension);
    reporter.input();
    expect(state.shown).toEqual([{ remainingMs: 595_000, capped: false }]);
    await wait(500);
    reporter.input();
    expect(state.shown).toHaveLength(1);
    state.answer = () => ({ remainingMs: 570_000, capped: false });
    await wait(30_000);
    expect(state.shown.at(-1)).toEqual({ remainingMs: 570_000, capped: false });
  });

  it('상한까지만 늘려 보이고, 상한이 더 가까우면 늘리지 않는다', () => {
    const near = make({ remainingMs: 140_000, capped: false }, { driveMs: 600_000, capInMs: 200_000 });
    near.reporter.input();
    expect(near.state.shown).toEqual([{ remainingMs: 195_000, capped: true }]);
    const at = make({ remainingMs: 140_000, capped: false }, { driveMs: 600_000, capInMs: 140_000 });
    at.reporter.input();
    expect(at.state.shown).toEqual([]);
  });

  it('알리지 못하면 서버가 확인한 값으로 되돌리고 그동안은 늘려 보이지 않는다', async () => {
    const { reporter, state } = make({ remainingMs: 140_000, capped: false }, extension);
    state.answer = () => {
      throw new Error('api down');
    };
    reporter.input();
    await wait(30_000);
    expect(state.shown.at(-1)).toEqual({ remainingMs: 110_000, capped: false });
    reporter.input();
    expect(state.shown).toHaveLength(2);
    reporter.dispose();
  });
});
