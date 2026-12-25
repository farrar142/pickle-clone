/** 시작하거나 이어 가기 전의 읽기 오류는 작업 상태를 옮기지 않고, 다음에 다시 이어진다. */
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { permissionRequests, taskSteps, tasks, type Db } from '@pickle/db';
import { applyPermissionAnswerTx } from '@pickle/events';
import { hasCheckpoint } from '../src/graph/rows.js';
import { ReadDeferred } from '../src/loop/base.js';
import { resumeTask, runTask, type TaskDeps } from '../src/task.js';
import { startWorkers } from '../src/workers.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply, type Prompt } from './computerHelpers.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';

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

/** `task_steps` 읽기(엔진 고르기)를 `times` 번 실패시키는 연결. */
function failingEngineRead(times: number): Db {
  let left = times;
  return new Proxy(e.t.db, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (key === 'select' && left > 0 && (args[0] as { seq?: unknown } | undefined)?.seq === taskSteps.seq) {
          left -= 1;
          throw dbError();
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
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

  it('새 작업의 엔진을 못 정하면 queued 로 두고 worker 가 다시 한다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ engine: null }).where(eq(tasks.id, taskId));
    handler = () => textReply('끝');
    await expect(runTask(deps({ db: failingEngineRead(1) }), taskId)).rejects.toThrow(ReadDeferred);
    expect(await rowOf(taskId)).toMatchObject({ status: 'queued', engine: null });

    let done!: () => void;
    const finished = new Promise<void>((r) => (done = r));
    let ends = 0;
    const workers = startWorkers({
      db: failingEngineRead(2),
      redis: e.redis,
      prefix: e.prefix,
      router: scripted.router,
      computer: new FakeComputer(),
      busyRetryMs: 5,
      onComputerJob: (_, phase) => {
        if (phase === 'end' && ++ends === 3) done();
      },
    });
    await e.queues.computerQueue.enqueue(taskId, userId);
    await finished;
    await workers.close();
    expect(await rowOf(taskId)).toMatchObject({ status: 'succeeded' });
  });
});
