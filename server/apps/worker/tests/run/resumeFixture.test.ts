/** 멈춰 있는 작업의 `tasks.resume`(이전 루프가 남긴 모양, `fixtures/tasksResume.json`)를 지금 루프가 잇는다. */
import { readFileSync } from 'node:fs';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pcs, permissionRequests, pickles, tasks, taskSteps, type PcWaitData } from '@pickle/db';
import { applyPermissionAnswerTx } from '@pickle/events';
import { createAddressJudge, createJudge } from '@pickle/pc-agent';
import { FakePc, FakePcDirectory, FakePhone, fakeExecute } from '@pickle/pc-protocol/testing';
import type { PcDeps } from '../../src/pc/pc.js';
import type { ResumeState } from '@pickle/core/task/permission.js';
import { resumeTask, runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const fixtures = JSON.parse(readFileSync(new URL('../fixtures/tasksResume.json', import.meta.url), 'utf8')) as Record<string, ResumeState>;

let e: Env;
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n));
const directory = new FakePcDirectory();
const pc: PcDeps = { directory, userIds: ['*'], stopPollMs: 5 };
const deps = () => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer(), pc, permission: { maxHolding: 0 } });

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const requestOf = async (taskId: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)))[0]!;
const stepsOf = (taskId: string) => e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq));
const press = async (userId: string, taskId: string, optionId: string) => {
  const r = await requestOf(taskId);
  await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: r.id, taskId, optionId, answerText: '주문하기', answeredBy: 'button', declined: false, at: new Date() }, async () => null));
  return r.id;
};

const left = async (table: string, taskId: string) => (await e.t.db.execute(sql.raw(`select 1 from ${table} where thread_id = '${taskId}'`))).rows.length;

/** 앞 버전이 남긴 꼴로: 체크포인트 없이 `tasks.resume` 만 둔다. */
const asLoopLeft = async (taskId: string) => void (await e.t.db.execute(sql`delete from checkpoints where thread_id = ${taskId}`));

// `null` 과 `loop` 는 지운 루프 엔진이 돌리던 작업, `graph` 는 되돌렸다 올린 작업이다.
describe.each([null, 'loop', 'graph'])('`tasks.resume` 에서 멈춘 작업 잇기: engine %s', (engine) => {
  it('허락 대기: 저장한 이력·다른 호출 결과·답을 붙여 잇는다', async () => {
    const userId = await newSettingUser(e);
    const ask = { id: 'p1', name: 'ask_permission', input: { emoji: '🛒', title: '차 주문', rows: [{ label: '수량', value: '1' }], options: [{ label: '주문하기' }, { label: '그만두기' }] } };
    const { taskId } = await seedTask(e, userId, [ask]);
    handler = () => textReply('주문했어요');
    await runTask(deps(), taskId);
    await asLoopLeft(taskId);
    await e.t.db.update(tasks).set({ resume: fixtures.permissionAfterChange, engine }).where(eq(tasks.id, taskId));

    await resumeTask(deps(), taskId, await press(userId, taskId, 'o1'));

    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', resume: null });
    const prompt = scripted.seen.at(-1)!.json;
    expect(prompt).toContain('[바꿔 말함]');
    expect(prompt).toContain('녹차를 좋아한다');
    expect(prompt).toContain('「주문하기」 버튼을 눌렀다');
  });

  it('다시 멈추면 이어 갈 자리는 한 곳에만 남는다', async () => {
    const userId = await newSettingUser(e);
    const ask = (id: string) => ({ id, name: 'ask_permission', input: { emoji: '🛒', title: '차 주문', rows: [{ label: '수량', value: '1' }], options: [{ label: '주문하기' }, { label: '그만두기' }] } });
    const { taskId } = await seedTask(e, userId, [ask('p1')]);
    await runTask(deps(), taskId);
    await asLoopLeft(taskId);
    await e.t.db.update(tasks).set({ resume: fixtures.permissionAfterChange, engine }).where(eq(tasks.id, taskId));
    handler = () => toolReply([ask('p2')]);
    const first = await press(userId, taskId, 'o1');

    await resumeTask(deps(), taskId, first);

    const task = await taskRow(taskId);
    expect(task.status).toBe('awaiting_permission');
    expect([task.resume === null, await left('checkpoints', taskId)]).toEqual([true, 1]);

    handler = () => textReply('주문했어요');
    const second = (await e.t.db.select().from(permissionRequests).where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'open'))))[0]!;
    await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: second.id, taskId, optionId: 'o1', answerText: '주문하기', answeredBy: 'button', declined: false, at: new Date() }, async () => null));
    await resumeTask(deps(), taskId, second.id);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', resume: null });
  });

  it('PC 대기: 내려놓은 호출을 저장한 순번으로 다시 한다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(pickles).set({ autonomy: 'ask_when_needed' }).where(eq(pickles.userId, userId));
    const phone = new FakePhone();
    const judge = createJudge({
      places: { home: 'C:\\Users\\fake', pickle: 'C:\\Users\\fake\\피클', program: 'C:\\Users\\fake\\AppData\\Local\\Pickle' },
      lookup: async (path) => ({ kind: 'facts', facts: { real: path, kind: 'missing', links: 1 } }),
      commands: async () => ({ kind: 'classified', folder: 'C:\\Users\\fake\\피클', reasons: ['unclassified'] }),
      addresses: createAddressJudge({ sites: { has: () => false }, resolve: async () => ['203.0.113.10'] }),
    });
    const made = directory.add(userId, phone, { pc: new FakePc({ judge, execute: fakeExecute }), level: 'ask_when_needed' });
    await e.t.db.insert(pcs).values({ id: made.pcId, userId, name: '거실', pcPublicKey: 'fake', phonePublicKey: phone.publicKey, cap: {}, version: '1.0.0' });
    const use = { id: 'u1', name: 'use_pc', input: {} };
    const run = { id: 'r1', name: 'pc_run', input: { command: 'dir', explain: '목록 보기' } };
    const { taskId } = await seedTask(e, userId, [use]);
    await e.t.db.update(tasks).set({ pcTask: true }).where(eq(tasks.id, taskId));
    handler = (p) => (p.json.includes('"r1"') ? textReply('끝냈어요') : toolReply([run]));
    await runTask(deps(), taskId);

    const request = await requestOf(taskId);
    const data = request.pc as Extract<PcWaitData, { type: 'approve' }>;
    const { seq, nonce, expiresAt, folder, reasons, outside, targets } = data.request;
    await asLoopLeft(taskId);
    const fixture = fixtures.pcCall!;
    await e.t.db.update(tasks).set({ resume: { ...fixture, pc: { ...fixture.pc!, seq } }, engine }).where(eq(tasks.id, taskId));
    const signed = phone.approve(made.pcId, { taskId, seq, tool: 'pc_run', input: data.request.input as never }, { nonce, expiresAt, folder, reasons: reasons as never, ...(outside !== undefined ? { outside } : {}), ...(targets ? { targets } : {}) });
    await e.t.db.update(permissionRequests).set({ pc: { ...data, signature: signed.signature } }).where(eq(permissionRequests.id, request.id));

    await resumeTask(deps(), taskId, await press(userId, taskId, 'run'));

    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', resume: null });
    expect((await stepsOf(taskId)).find((s) => s.seq === seq)).toMatchObject({ tool: 'pc_run' });
    expect(scripted.seen.at(-1)!.json).toContain('이 작업은 「거실」 PC 에서 한다.');
  });
});
