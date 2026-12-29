/** 시작하거나 이어 가기 전의 읽기 오류는 작업 상태를 옮기지 않고, 다음에 다시 이어진다. */
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { permissionRequests, tasks } from '@pickle/db';
import { applyPermissionAnswerTx } from '@pickle/events';
import { hasCheckpoint } from '../../src/run/graph/rows.js';
import { ReadDeferred } from '../../src/run/loop/base.js';
import { resumeTask, runTask, type TaskDeps } from '../../src/run/task.js';
import { startWorkers } from '../../src/workers.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let handler: (p: Prompt) => unknown = () => textReply('끝냈어요');
const scripted = scriptedRouter((p) => handler(p));
const deps = (more: Partial<TaskDeps> = {}): TaskDeps => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer(), ...more });

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const ask = { id: 'p1', name: 'ask_permission', input: { emoji: '🛒', title: '차 주문', rows: [{ label: '수량', value: '1' }], options: [{ label: '주문하기' }, { label: '그만두기' }] } };
const rowOf = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const dbError = () => Object.assign(new Error('terminating connection'), { code: '57P01' });

/** 허락 카드에서 멈춘 graph 작업에 답까지 한 것. */
async function answered() {
  const userId = await newSettingUser(e);
  const { taskId } = await seedTask(e, userId);
  await e.t.db.update(tasks).set({ engine: 'graph' }).where(eq(tasks.id, taskId));
  handler = (p) => (p.json.includes('"p1"') ? textReply('주문했어요') : toolReply([ask]));
  const stop = new AbortController();
  await runTask(deps({ stop: stop.signal, permission: { pollMs: 5 }, onHeld: () => stop.abort() }), taskId);
  const [r] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId));
  await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: r!.id, taskId, optionId: 'o1', answerText: '주문하기', answeredBy: 'button', declined: false, at: new Date() }, async () => null));
  return { userId, taskId, requestId: r!.id };
}

describe('읽기 오류', () => {
  it('체크포인트를 한 번 못 읽으면 상태와 저장을 그대로 두고, 다시 부르면 이어 간다', async () => {
    const { taskId, requestId } = await answered();
    const read = vi.spyOn(PostgresSaver.prototype, 'getTuple').mockRejectedValueOnce(dbError());
    await expect(resumeTask(deps(), taskId, requestId)).rejects.toThrow(ReadDeferred);
    expect(await rowOf(taskId)).toMatchObject({ status: 'awaiting_permission', errorCode: null });
    expect(await hasCheckpoint(e.t.db, taskId)).toBe(true);
    read.mockClear();
    await resumeTask(deps(), taskId, requestId);
    // 잇기 전에 읽은 것으로 그래프를 돌린다.
    expect(read).toHaveBeenCalledTimes(1);
    expect(await rowOf(taskId)).toMatchObject({ status: 'succeeded' });
    read.mockRestore();
  });

  it('그만두라는 말이 와 있으면 읽지 못해도 닫는다', async () => {
    const { taskId, requestId } = await answered();
    await e.t.db.update(tasks).set({ interrupt: { kind: 'cancel', texts: [] } }).where(eq(tasks.id, taskId));
    const read = vi.spyOn(PostgresSaver.prototype, 'getTuple').mockRejectedValue(dbError());
    await resumeTask(deps(), taskId, requestId);
    read.mockRestore();
    expect((await rowOf(taskId)).status).not.toBe('awaiting_permission');
    expect((await rowOf(taskId)).errorCode).not.toBe('engine_mismatch');
  });

  it('worker 는 읽지 못한 job 을 읽힐 때까지 미뤄 다시 한다', async () => {
    const { userId, taskId, requestId } = await answered();
    const read = vi.spyOn(PostgresSaver.prototype, 'getTuple').mockRejectedValueOnce(dbError()).mockRejectedValueOnce(dbError());

    let done!: () => void;
    const finished = new Promise<void>((r) => (done = r));
    let ends = 0;
    const workers = startWorkers({
      db: e.t.db,
      redis: e.redis,
      prefix: e.prefix,
      router: scripted.router,
      computer: new FakeComputer(),
      busyRetryMs: 5,
      onComputerJob: (_, phase) => {
        if (phase === 'end' && ++ends === 3) done();
      },
    });
    await e.queues.computerQueue.enqueueResume(taskId, userId, requestId);
    await finished;
    await workers.close();
    read.mockRestore();
    expect(await rowOf(taskId)).toMatchObject({ status: 'succeeded' });
  });
});
