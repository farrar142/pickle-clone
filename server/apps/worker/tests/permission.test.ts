import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, messages, permissionRequests, taskSteps, tasks } from '@pickle/db';
import { permissionChannel, type TaskCardState } from '@pickle/events';
import { historyOf } from '../src/turn.js';
import { runTask } from '../src/task.js';
import type { PermissionLimits } from '../src/permission.js';
import { noopPush, type PermissionPush } from '../src/push.js';
import { FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply, type Prompt } from './computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from './helpers.js';

let e: Env;
const computer = new FakeComputer();
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n));

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const ask = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: 'ask_permission',
  input: { emoji: '🛒', title: '귤을 주문할까요?', rows: [{ label: '상품', value: '귤 1상자' }], options: [{ label: '주문하기' }, { label: '그만두기' }], ...over },
});
const pushed: PermissionPush[] = [];
const push = { ...noopPush, sendPermissionRequest: async (p: PermissionPush) => void pushed.push(p) };
const run = (taskId: string, permission: Partial<PermissionLimits> = {}) => runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, permission, push }, taskId);
const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const requestsOf = (taskId: string) => e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId));
const cardsOf = async (taskId: string) => {
  const all = await e.t.db.select().from(cards).where(eq(cards.taskId, taskId));
  return { task: all.find((c) => !c.requestId)!.state as TaskCardState, permission: all.find((c) => c.requestId) };
};
/** 버튼을 누른 것처럼 답을 적고(api 가 하는 일) 기다리는 job 을 깨운다. */
const press = async (taskId: string, label: string, signal = true) => {
  await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: 'o1', answerText: label, answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.taskId, taskId));
  if (signal) await e.redis.publish(permissionChannel(taskId), 'x');
};

/** 작업을 돌려 허락 카드가 뜰 때까지 기다린다. */
const startAndWaitForCard = async (permission: Partial<PermissionLimits> = {}) => {
  const userId = await newSettingUser(e);
  const { taskId } = await seedTask(e, userId, [SEARCH]);
  const c = await collectEvents(e, userId);
  computer.opened.length = computer.closed.length = computer.runs.length = 0;
  const done = run(taskId, permission);
  await c.until(() => c.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@1'));
  return { userId, taskId, c, done };
};

describe('허락 요청', () => {
  it('카드를 띄우고 허락 대기로 멈췄다가, 승인하면 같은 컴퓨터에서 도구 결과를 받아 이어 간다', async () => {
    handler = (p) =>
      p.json.includes('「주문하기」 버튼을 눌렀다') ? (p.json.includes('"t-order"') ? textReply('주문했어요') : toolReply([{ id: 't-order', name: 'browser_click', input: { ref: 'e1' } }])) : toolReply([ask('p1')]);
    pushed.length = 0;
    const w = await startAndWaitForCard();

    expect(await taskRow(w.taskId)).toMatchObject({ status: 'awaiting_permission' });
    expect((await taskRow(w.taskId)).resume).toMatchObject({ state: { seq: 2 } });
    const waitingCards = await cardsOf(w.taskId);
    expect(waitingCards.task).toMatchObject({ status: 'awaiting_permission', currentLabel: '허락을 기다리는 중' });
    expect(waitingCards.permission!.state).toMatchObject({ status: 'open', options: [{ id: 'o1', label: '주문하기' }, { id: 'o2', label: '그만두기' }] });
    expect(computer.closed).toHaveLength(0);

    const [request] = await requestsOf(w.taskId);
    await press(w.taskId, '주문하기');
    await w.done;
    expect(pushed).toEqual([{ userId: w.userId, requestId: request!.id, taskId: w.taskId, cardId: waitingCards.permission!.id, title: '귤을 주문할까요?' }]);
    expect(await taskRow(w.taskId)).toMatchObject({ status: 'succeeded', resume: null });
    expect(computer.opened).toHaveLength(1);
    expect(computer.closed).toHaveLength(1);
    expect(computer.runs.map((r) => r.tool)).toEqual(['browser_open', 'browser_click']);
    const steps = await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, w.taskId)).orderBy(taskSteps.seq);
    expect(steps.map((s) => s.tool)).toEqual(['browser_open', 'ask_permission', 'browser_click']);
    expect(steps[1]!.label).toBe('허락을 여쭤봤어요: 귤을 주문할까요?');
    const history = await historyOf({ db: e.t.db }, await e.t.db.select().from(messages).where(eq(messages.userId, w.userId)).orderBy(messages.seq));
    // 카드 상태는 api 가 닫는다(여기서는 열린 채).
    expect(history.map((h) => h.text)).toContain('[기록] 허락 「귤을 주문할까요?」 — 답을 기다리는 중');
  });

  it('거절하면 그 동작 없이 마무리한다(알림을 놓쳐도 다시 읽어 깨어난다)', async () => {
    handler = (p) => (p.json.includes('「그만두기」 버튼을 눌렀다') ? textReply('주문하지 않았어요') : toolReply([ask('p1')]));
    const w = await startAndWaitForCard({ pollMs: 20 });
    await press(w.taskId, '그만두기', false);
    await w.done;
    expect(await taskRow(w.taskId)).toMatchObject({ status: 'succeeded' });
    expect(computer.runs.map((r) => r.tool)).toEqual(['browser_open']);
  });

  it('다른 도구와 함께 부르면 아무것도 실행하지 않고 오류를 돌려준다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [{ id: 'a', name: 'browser_click', input: { ref: 'e1' } }, ask('p1')]);
    computer.runs.length = 0;
    handler = () => textReply('다시 할게요');
    await run(taskId);
    expect(computer.runs).toHaveLength(0);
    expect(await requestsOf(taskId)).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json.match(/혼자 부른다/g)).toHaveLength(2);
  });

  it('입력이 제한을 벗어나거나 한도를 넘으면 카드 없이 오류를 돌려주고, 한도 오류는 하지 않고 마무리하라고 한다', async () => {
    const userId = await newSettingUser(e);
    const bad = await seedTask(e, userId, [ask('p1', { options: [{ label: '네' }] })]);
    handler = () => textReply('그만할게요');
    await run(bad.taskId);
    expect(scripted.seen.at(-1)!.json).toContain('options 는 2~3개');
    const capped = await seedTask(e, userId, [ask('p1')]);
    await run(capped.taskId, { maxAsksPerTask: 0 });
    expect(scripted.seen.at(-1)!.json).toContain('하지 않고');
    expect(scripted.seen.at(-1)!.json).toContain('마무리');
    expect([...(await requestsOf(bad.taskId)), ...(await requestsOf(capped.taskId))]).toHaveLength(0);
  });
});
