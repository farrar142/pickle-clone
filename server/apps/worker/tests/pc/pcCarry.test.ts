import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pcs, permissionRequests, pickles, tasks, taskSteps, type PcWaitData } from '@pickle/db';
import { applyPermissionAnswerTx } from '@pickle/events';
import { createAddressJudge, createJudge } from '@pickle/pc-agent';
import { FakePc, FakePcDirectory, FakePhone, fakeExecute } from '@pickle/pc-protocol/testing';
import { FIELDS } from '../../src/run/loop/state.js';
import { resumeTask, runTask } from '../../src/run/task.js';
import { FakeComputer, savedState, scriptedRouter, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

/** 내 PC 로 옮기거나 PC 대기를 이을 때 작업 상태를 빠짐없이 가져간다. */

let e: Env;
const directory = new FakePcDirectory();
const computer = new FakeComputer();
let handler: (p: Prompt) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p) => handler(p));
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const FOLDER = 'C:\\Users\\fake\\피클';
const judge = createJudge({
  places: { home: 'C:\\Users\\fake', pickle: FOLDER, program: 'C:\\Users\\fake\\AppData\\Local\\Pickle' },
  lookup: async (path) => ({ kind: 'facts', facts: { real: path, kind: 'missing', links: 1 } }),
  commands: async () => ({ kind: 'classified', folder: FOLDER, reasons: ['unclassified'] }),
  addresses: createAddressJudge({ sites: { has: () => false }, resolve: async () => ['203.0.113.10'] }),
});

const deps = (permission?: object) => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, pc: { directory, userIds: ['*'], stopPollMs: 5 }, pcQueue: { enqueue: async () => {} }, ...(permission ? { permission } : {}) });

/** 이력에 아직 없는 호출을 차례로 낸다. */
const script = (...calls: Array<{ id: string; name: string; input: unknown }>) => {
  handler = (p) => {
    const next = calls.find((c) => !p.json.includes(`"${c.id}"`));
    return next ? toolReply([next]) : textReply('끝냈어요');
  };
};

const ASK = { id: 'a1', name: 'ask_permission', input: { emoji: '💳', title: '결제할까요?', rows: [{ label: '금액', value: '10,000원' }], options: [{ id: 'yes', label: '네' }, { id: 'no', label: '아니요', declines: true }] } };
const USE = { id: 'u1', name: 'use_pc', input: {} };
const PAY = { id: 'c1', name: 'browser_click', input: { ref: 'e9' } };
const RUN = { id: 'r1', name: 'pc_run', input: { command: 'dir', explain: '목록 보기' } };

const TAKE = { id: 'k1', name: 'request_takeover', input: { reason: '로그인해 주세요' } };

const PRESSED = expect.stringContaining('버튼을 눌렀어요');
const HELD = expect.stringContaining('버튼을 누르지 못했어요');

async function setup(calls: Array<{ id: string; name: string; input: unknown }>, o: { onPc?: boolean } = {}) {
  const userId = await newSettingUser(e);
  await e.t.db.update(pickles).set({ autonomy: 'ask_when_needed' }).where(eq(pickles.userId, userId));
  const phone = new FakePhone();
  const made = directory.add(userId, phone, { pc: new FakePc({ judge, execute: fakeExecute }), level: 'ask_when_needed' });
  await e.t.db.insert(pcs).values({ id: made.pcId, userId, name: '거실', pcPublicKey: 'fake', phonePublicKey: phone.publicKey, cap: {}, version: '1.0.0' });
  const { taskId } = await seedTask(e, userId, [calls[0]!]);
  if (o.onPc) await e.t.db.update(tasks).set({ pcTask: true }).where(eq(tasks.id, taskId));
  script(...calls);
  return { userId, phone, taskId };
}

const lastRequest = async (taskId: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(asc(permissionRequests.createdAt))).at(-1)!;
const steps = async (taskId: string) => (await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq))).map((s) => `${s.tool}:${s.label}`);
const resumeOf = (taskId: string) => savedState(e.t.db, taskId);

async function answer(userId: string, taskId: string, optionId: string | null, text: string, by: 'chat' | 'button') {
  const r = await lastRequest(taskId);
  await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: r.id, taskId, optionId, answerText: text, answeredBy: by, declined: false, at: new Date() }, async () => null));
  await resumeTask(deps(), taskId, r.id);
}

/** 폰 서명을 싣고 답한다. */
async function approveRun(userId: string, phone: FakePhone, taskId: string) {
  const r = await lastRequest(taskId);
  const data = r.pc as Extract<PcWaitData, { type: 'approve' }>;
  const { pcId, seq, tool, input, nonce, expiresAt, folder, reasons, outside } = data.request;
  const signed = phone.approve(pcId, { taskId, seq, tool: tool as 'pc_run', input: input as never }, { nonce, expiresAt, folder, reasons: reasons as never, ...(outside !== undefined ? { outside } : {}) });
  await e.t.db.update(permissionRequests).set({ pc: { ...data, signature: signed.signature } }).where(eq(permissionRequests.id, r.id));
  await answer(userId, taskId, 'run', 'run', 'button');
}

describe('내 PC 로 옮길 때', () => {
  it('가져가지 않는 저장 값은 여기 적은 것뿐이다', () => {
    const dropped = Object.entries(FIELDS).flatMap(([key, field]) => (field.keep && field.keep.moved !== true ? [key] : []));
    // 새 값을 빼기로 했다면, PC 에서 그 값이 없어도 되는지 따져 본 뒤 여기에 더한다.
    expect(dropped.sort()).toEqual(['askedHosts', 'messages']);
  });

  it('`limitRefused` 를 가져간다', async () => {
    const { taskId } = await setup([ASK, USE, PAY]);
    await runTask(deps({ maxAsksPerTask: 0 }), taskId);
    await runTask(deps({ maxAsksPerTask: 0 }), taskId);
    expect(await steps(taskId)).toContainEqual(HELD);
  });

  it('`mustAsk` 를 가져간다', async () => {
    const { userId, taskId } = await setup([ASK, USE, PAY]);
    await runTask(deps(), taskId);
    await answer(userId, taskId, null, '금액을 바꿔 줘', 'chat');
    await runTask(deps(), taskId);
    expect(await steps(taskId)).toContainEqual(HELD);
  });
});

describe('PC 대기를 이을 때', () => {
  it('PC 호출을 이은 뒤에도 `mustAsk` 가 남는다', async () => {
    const { userId, phone, taskId } = await setup([USE, ASK, RUN, PAY], { onPc: true });
    await runTask(deps(), taskId);
    await answer(userId, taskId, null, '금액을 바꿔 줘', 'chat');
    await approveRun(userId, phone, taskId);
    expect(await steps(taskId)).toContainEqual(HELD);
  });

  it('PC 호출을 이은 뒤의 `mustAsk` 는 앞의 답을 따른다', async () => {
    const { userId, phone, taskId } = await setup([USE, ASK, { ...ASK, id: 'a2' }, RUN, PAY], { onPc: true });
    await runTask(deps(), taskId);
    await answer(userId, taskId, null, '금액을 바꿔 줘', 'chat');
    await answer(userId, taskId, 'yes', '네', 'button');
    await approveRun(userId, phone, taskId);
    expect(await steps(taskId)).toContainEqual(PRESSED);
  });

  it('`touched` 를 되살린다', async () => {
    const { userId, taskId } = await setup([USE, ASK, PAY, TAKE, { ...TAKE, id: 'k2' }], { onPc: true });
    await runTask(deps(), taskId);
    await answer(userId, taskId, 'yes', '네', 'button');
    await answer(userId, taskId, null, '됐어', 'chat');
    expect((await resumeOf(taskId)).state.flags).toMatchObject({ permitted: true, touched: true });
  });

  it.each([
    ['`onPc` 없이 남긴 `tasks.resume` 을 잇는다', true, HELD],
    ['`onPc` 를 갖고 남긴 `tasks.resume` 을 잇는다', false, PRESSED],
  ])('%s', async (_, old, label) => {
    const { userId, phone, taskId } = await setup([USE, RUN, PAY], { onPc: true });
    await runTask(deps(), taskId);
    // `onPc` 없는 `tasks.resume` 은 지운 loop 엔진만 남겼다: 체크포인트를 그 꼴로 옮겨 놓는다.
    if (old) {
      const resume = await resumeOf(taskId);
      delete resume.state.onPc;
      await e.t.db.execute(sql`delete from checkpoints where thread_id = ${taskId}`);
      await e.t.db.update(tasks).set({ resume, engine: 'loop' }).where(eq(tasks.id, taskId));
    }
    await approveRun(userId, phone, taskId);
    expect(await steps(taskId)).toContainEqual(label);
  });
});
