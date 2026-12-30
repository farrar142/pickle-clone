import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, tasks, users } from '@pickle/db';
import { PROGRESS_AFTER_MS, PROGRESS_BODY_GAP_MS, progressBarOf, progressStateOf, reconcileTaskProgress } from '@pickle/core/notify/progress.js';
import { noopPush } from '@pickle/core/notify/push.js';
import { activeTasks } from '@pickle/core/chat/turn.js';
import { reportProgress } from '@pickle/core/task/plan.js';
import type { TaskProgressPushData } from '@pickle/protocol';
import { seedTask, SEARCH } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const task = (status: string, over: { errorCode?: string; cancelledAt?: Date } = {}) => ({ status, errorCode: over.errorCode ?? null, cancelledAt: over.cancelledAt ?? null });

describe('순수', () => {
  it('작업·카드·열린 요청에서 상태를 정한다', () => {
    expect(progressStateOf(task('running'), undefined, undefined)).toBe('running');
    expect(progressStateOf(task('awaiting_permission'), undefined, { kind: 'permission', choice: false })).toBe('approval');
    expect(progressStateOf(task('awaiting_permission'), undefined, { kind: 'permission', choice: true })).toBe('input');
    expect(progressStateOf(task('awaiting_permission'), undefined, { kind: 'vault', choice: false })).toBe('input');
    expect(progressStateOf(task('awaiting_permission'), undefined, { kind: 'pc', choice: false, pc: { type: 'approve' } })).toBe('approval');
    expect(progressStateOf(task('succeeded'), {}, undefined)).toBe('done');
    // 그만둔 일은 그만두기처럼 지운다. 막혀서 못 한 일은 실패다.
    expect(progressStateOf(task('succeeded'), { declined: true }, undefined)).toBe('removed');
    expect(progressStateOf(task('succeeded'), { declined: true, unable: true }, undefined)).toBe('failed');
    expect(progressStateOf(task('failed'), undefined, undefined)).toBe('failed');
    expect(progressStateOf(task('succeeded', { cancelledAt: new Date() }), {}, undefined)).toBe('removed');
    expect(progressStateOf(undefined, undefined, undefined)).toBe('removed');
  });
});

describe('맞추기', () => {
  let e: Env;
  beforeAll(async () => {
    e = await createEnv();
  });
  afterAll(() => e.close());

  it('구간: 2~5 밖은 받지 않고, 채운 것은 줄지 않으며, 남은 길이만 다시 나눈다', () => {
    const at = (prev: Parameters<typeof reportProgress>[0], input: unknown) => {
      const got = reportProgress(prev, input);
      return got.ok ? got.plan : null;
    };
    expect(at(undefined, { done: 1 })).toBeNull();
    expect(at(undefined, { plan: ['a'] })).toBeNull();
    expect(at(undefined, { plan: ['a', 'b', 'c', 'd', 'e', 'f'] })).toBeNull();
    const first = at(undefined, { plan: ['a', 'b', 'c'] })!;
    expect(first).toEqual({ segments: [33, 33, 34], done: 0 });
    const one = at(first, { done: 1 })!;
    expect(at(one, { done: 0 })).toEqual({ segments: [33, 33, 34], done: 1 });
    expect(at(one, { plan: ['b', 'c', 'd', 'e'] })).toEqual({ segments: [33, 16, 16, 16, 19], done: 1 });
    expect(at(one, { plan: ['b', 'c', 'd', 'e', 'f'] })).toBeNull();
    // 끝난 것을 먼저 채우고 남은 단계를 다시 나눈다.
    expect(at(first, { done: 2, plan: ['c'] })).toEqual({ segments: [33, 33, 34], done: 2 });
    const full = at(first, { done: 9 })!;
    expect(full.done).toBe(3);
    expect(at(full, { plan: ['x'] })).toBeNull();
    // 다 찬 뒤에도 도는 일은 끝없는 막대, 끝까지 채우는 것은 done 뿐이다.
    expect(progressBarOf('running', full)).toEqual({});
    expect(progressBarOf('done', one)).toEqual({ segments: '33,33,34', done: '3' });
    expect(progressBarOf('failed', one)).toEqual({ segments: '33,33,34', done: '1' });
  });

  it('15초가 지난 일만 띄우고, 본문은 간격을 두며, 끝을 한 번 보낸다. 띄운 적 없는 끝과 끈 사용자는 보내지 않는다', async () => {
    const userId = await newSettingUser(e);
    const off = await newSettingUser(e, '하늘');
    await e.t.db.update(users).set({ notifyProgress: false }).where(eq(users.id, off));
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    const quick = await seedTask(e, userId, [SEARCH]);
    const muted = await seedTask(e, off, [SEARCH]);
    const start = Date.now();
    for (const id of [taskId, muted.taskId]) await e.t.db.update(tasks).set({ status: 'running', startedAt: new Date(start) }).where(eq(tasks.id, id));
    await e.t.db.update(tasks).set({ status: 'succeeded', startedAt: new Date(start) }).where(eq(tasks.id, quick.taskId));

    const sent: TaskProgressPushData[] = [];
    let now = start;
    const push = { ...noopPush, progress: async (d: TaskProgressPushData) => sent.push(d) > 0 };
    const tick = async (at: number) => {
      now = start + at;
      await reconcileTaskProgress({ db: e.t.db, redis: e.redis, push, now: () => now });
    };
    const label = async (text: string) => {
      const [card] = (await e.t.db.select().from(cards).where(eq(cards.taskId, taskId))).filter((c) => !c.requestId);
      await e.t.db.update(cards).set({ state: { ...(card!.state as object), currentLabel: text } }).where(eq(cards.id, card!.id));
    };
    const mine = () => sent.filter((d) => d.taskId === taskId || d.taskId === quick.taskId || d.taskId === muted.taskId);

    await tick(PROGRESS_AFTER_MS - 1);
    expect(mine()).toEqual([]);
    await tick(PROGRESS_AFTER_MS);
    expect(mine()).toMatchObject([{ taskId, state: 'running' }]);
    await label('검색 중');
    await tick(PROGRESS_AFTER_MS + 1);
    expect(mine()).toHaveLength(1);
    await tick(PROGRESS_AFTER_MS + PROGRESS_BODY_GAP_MS);
    expect(mine()).toMatchObject([{}, { state: 'running', body: '검색 중' }]);
    // 구간이 바뀐 것은 간격을 기다리지 않는다. 채팅 답에도 같은 값이 실린다.
    const [card] = (await e.t.db.select().from(cards).where(eq(cards.taskId, taskId))).filter((c) => !c.requestId);
    await e.t.db.update(cards).set({ state: { ...(card!.state as object), plan: { segments: [50, 50], done: 1 } } }).where(eq(cards.id, card!.id));
    await tick(PROGRESS_AFTER_MS + PROGRESS_BODY_GAP_MS + 1);
    expect(mine()[2]).toMatchObject({ state: 'running', segments: '50,50', done: '1' });
    expect((await activeTasks({ db: e.t.db } as never, userId)).map((t) => t.step)).toContain('검색 중 · 2단계 중 1단계 끝');
    await e.t.db.update(tasks).set({ status: 'succeeded' }).where(eq(tasks.id, taskId));
    await tick(PROGRESS_AFTER_MS + PROGRESS_BODY_GAP_MS + 1);
    await tick(PROGRESS_AFTER_MS + PROGRESS_BODY_GAP_MS + 2);
    expect(mine()).toHaveLength(4);
    expect(mine()[3]).toMatchObject({ state: 'done', ended: '1', done: '2' });
    expect(Number(mine()[3]!.seq)).toBeGreaterThan(Number(mine()[2]!.seq));
  });
});
