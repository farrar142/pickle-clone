import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tasks } from '@pickle/db';
import { runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, seedTask, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const deps = (computer: FakeComputer) => ({ db: e.t.db, redis: e.redis, router: scriptedRouter(() => textReply('끝냈어요')).router, computer });
const row = async (taskId: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]!;

describe('작업 엔진 칸', () => {
  it('처음 집을 때 기본 엔진을 적고 끝까지 둔다', async () => {
    const { taskId } = await seedTask(e, await newSettingUser(e));
    await e.t.db.update(tasks).set({ engine: null }).where(eq(tasks.id, taskId));
    await runTask(deps(new FakeComputer()), taskId);
    expect(await row(taskId)).toMatchObject({ status: 'succeeded', engine: 'graph' });
  });

  it('모르는 엔진의 작업은 도구를 부르지 않고 실패로 닫는다', async () => {
    const { taskId } = await seedTask(e, await newSettingUser(e));
    await e.t.db.update(tasks).set({ engine: 'graph2' }).where(eq(tasks.id, taskId));
    const computer = new FakeComputer();
    await runTask(deps(computer), taskId);
    expect(await row(taskId)).toMatchObject({ status: 'failed', errorCode: 'engine_unsupported', engine: 'graph2' });
    expect([computer.opened, computer.runs]).toEqual([[], []]);
  });
});
