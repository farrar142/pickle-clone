import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, messages, permissionRequests, taskSteps, tasks } from '@pickle/db';
import { applyPermissionAnswerTx, permissionChannel, type TaskCardState } from '@pickle/events';
import { historyOf } from '@pickle/core/chat/turn.js';
import { promptState } from '@pickle/core/chat/promptState.js';
import { resumeTask, runTask } from '../../src/run/task.js';
import { askPermission, DEFAULT_PERMISSION_LIMITS, isResumable, releaseContainer, type PermissionLimits } from '@pickle/core/task/permission.js';
import { startWorkers } from '../../src/workers.js';
import { noopPush, type PermissionPush } from '@pickle/core/notify/push.js';
import { LIMIT_BLOCKED_TEXT, LIMIT_STOPPED_TEXT } from '@pickle/core/purchase/purchase.js';
import { FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply, type Prompt, savedState } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
const computer = new FakeComputer();
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
/** 가벼운 모델(제목)이 받은 입력. */
const retitled: string[] = [];
const scripted = scriptedRouter(
  (p, n) => handler(p, n),
  (p) => (retitled.push(p), p.includes('마친 뒤 보고') ? '🍵 차 1개 주문' : '🍵 차 주문'),
);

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
const deps = (permission: Partial<PermissionLimits> = {}) => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, permission: { maxHolding: 100, slots: 101, ...permission }, push });
const run = (taskId: string, permission: Partial<PermissionLimits> = {}) => runTask(deps(permission), taskId);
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
  await c.until(() => c.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@2'));
  return { userId, taskId, c, done };
};

/** 도구 결과에 붙는 「어느 카드에 한 답인지」. */
const answeredCard = async (taskId: string) => {
  const [r] = await requestsOf(taskId);
  return `답한 카드: 「${r!.title}」(${(r!.rows as Array<{ label: string; value: string }>).map((x) => `${x.label}: ${x.value}`).join(' · ')})`;
};

describe('허락 요청', () => {
  it('카드를 띄우고 허락 대기로 멈췄다가, 승인하면 같은 컴퓨터에서 도구 결과를 받아 이어 간다', async () => {
    handler = (p) =>
      p.json.includes('「주문하기」 버튼을 눌렀다') ? (p.json.includes('"t-order"') ? textReply('주문했어요') : toolReply([{ id: 't-order', name: 'browser_click', input: { ref: 'e1' } }])) : toolReply([ask('p1')]);
    pushed.length = 0;
    const w = await startAndWaitForCard();

    expect(await taskRow(w.taskId)).toMatchObject({ status: 'awaiting_permission' });
    expect(await savedState(e.t.db, w.taskId)).toMatchObject({ state: { seq: 2 } });
    const waitingCards = await cardsOf(w.taskId);
    expect(waitingCards.task).toMatchObject({ status: 'awaiting_permission', currentLabel: '허락을 기다리는 중' });
    expect(waitingCards.permission!.state).toMatchObject({ status: 'open', options: [{ id: 'o1', label: '주문하기' }, { id: 'o2', label: '그만두기' }] });
    expect(computer.closed).toHaveLength(0);

    const [request] = await requestsOf(w.taskId);
    await press(w.taskId, '주문하기');
    await w.done;
    // 어느 카드에 한 답인지가 제목·줄과 함께 모델에게 간다(#339).
    expect(scripted.seen.at(-1)!.json).toContain(await answeredCard(w.taskId));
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

  it('채팅 말로 내용을 바꾸면 작업 제목이 카드·작업 끝 알림·이력에서 함께 바뀌고, 버튼 답은 카드의 제목을 둔다', async () => {
    handler = (p) => (p.json.includes('사용자가 채팅으로 답했다') ? (p.json.includes('"t-order"') ? textReply('차 1개를 주문했어요') : toolReply([{ id: 't-order', name: 'browser_click', input: { ref: 'e1' } }])) : p.json.includes('버튼을 눌렀다') ? textReply('주문했어요') : toolReply([ask('p1')]));
    const done: string[] = [];
    const d = { ...deps(), push: { ...push, sendTaskDone: async (p: { title: string }) => void done.push(p.title) } };
    for (const resumed of [false, true]) {
      const userId = await newSettingUser(e);
      // 컨테이너를 쥔 채 기다리는 길과, 컨테이너 없이 묻고 재개하는 길(첫 호출이 허락 요청).
      const { taskId } = await seedTask(e, userId, [resumed ? ask('p1') : SEARCH]);
      const c = await collectEvents(e, userId);
      const first = runTask(d, taskId);
      if (resumed) await first;
      else await c.until(() => c.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@2'));
      await e.t.db.update(permissionRequests).set({ status: 'answered', answerText: '귤 말고 차 1개로 해 줘', answeredBy: 'chat', answeredAt: new Date() }).where(eq(permissionRequests.taskId, taskId));
      if (resumed) await resumeTask(d, taskId, (await requestsOf(taskId))[0]!.id);
      else {
        await e.redis.publish(permissionChannel(taskId), 'x');
        await first;
      }
      expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', title: '🍵 차 1개 주문' });
      expect((await cardsOf(taskId)).task).toMatchObject({ title: '🍵 차 1개 주문' });
      // 닫힌 카드 위의 작업 줄은 끝날 때까지 그대로다(#285).
      const ops = () => c.got.filter((g) => g.type === 'card.patch').map((g) => (g.payload as { ops: Array<{ path: string; value?: unknown }> }).ops);
      await c.until(() => ops().some((o) => o.some((x) => x.value === 'succeeded')));
      const renamed = ops().filter((o) => o.some((x) => x.path === '/title' && String(x.value).includes('차')));
      expect(renamed.length).toBeGreaterThan(0);
      expect(renamed.every((o) => o.some((x) => x.value === 'succeeded'))).toBe(true);
      const history = await historyOf({ db: e.t.db }, await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq));
      expect(history.map((h) => h.text).join('\n')).toContain('[기록] 작업 「🍵 차 1개 주문」');
    }
    expect(done).toEqual(['🍵 차 1개 주문', '🍵 차 1개 주문']);
    expect(retitled.at(-1)).toContain('사용자 말: 귤 말고 차 1개로 해 줘');

    const calls = retitled.length;
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p1')]);
    await runTask(d, taskId);
    await press(taskId, '주문하기', false);
    await resumeTask(d, taskId, (await requestsOf(taskId))[0]!.id);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', title: '🛒 귤 주문' });
    expect(retitled).toHaveLength(calls);
  });

  it('허락을 받은 뒤 막혀 `unable` 로 끝내면 「하지 못했어요」다(#337)', async () => {
    handler = (p) =>
      p.json.includes('「하지 못했어요」로 남긴다') ? textReply('카드를 넣지 못해 결제를 멈췄어요.') : p.json.includes('버튼을 눌렀다') ? toolReply([{ id: 'd1', name: 'end_declined', input: { unable: true } }]) : toolReply([ask('p1')]);
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p1')]);
    await run(taskId);
    await press(taskId, '주문하기', false);
    const done: boolean[] = [];
    await resumeTask({ ...deps(), push: { ...push, sendTaskDone: async (p) => void done.push(p.ok) } }, taskId, (await requestsOf(taskId))[0]!.id);
    expect((await cardsOf(taskId)).task).toMatchObject({ status: 'succeeded', declined: true, unable: true });
    // 끝 알림의 상태는 말이 아니라 값으로 간다.
    expect(done).toEqual([false]);
  });

  it('허락 카드가 뜨면 작업 제목이 첫 단계가 아니라 카드의 일을 말하고, 거절해 끝나도 그대로다(#245)', async () => {
    const calls = retitled.length;
    for (const [card, label, title] of [
      ['차 1개 주문하기', '주문하기', '🛒 차 1개 주문'],
      ['차 2개 주문하기', '그만두기', '🛒 차 2개 주문'],
    ] as const) {
      handler = (p) =>
        p.json.includes('「그만뒀어요」로 남긴다') ? textReply('하지 않았어요') : p.json.includes('「그만두기」 버튼을 눌렀다') ? toolReply([{ id: 'd1', name: 'end_declined', input: {} }]) : p.json.includes('버튼을 눌렀다') ? textReply('주문했어요') : toolReply([ask('p1', { title: card })]);
      const userId = await newSettingUser(e);
      const { taskId } = await seedTask(e, userId, [ask('p1', { title: card })]);
      await run(taskId);
      expect((await cardsOf(taskId)).task).toMatchObject({ title });
      await press(taskId, label, false);
      await resumeTask(deps(), taskId, (await requestsOf(taskId))[0]!.id);
      expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', title });
    }
    expect(retitled).toHaveLength(calls);
  });

  it('채팅으로 그만두라고 한 답은 제목을 다시 짓지 않는다(#298)', async () => {
    handler = (p) => (p.json.includes('end_declined 로') || p.json.includes('사용자가 채팅으로 답했다') ? textReply('하지 않았어요') : toolReply([ask('p1', { title: '차 1개 주문하기' })]));
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p1', { title: '차 1개 주문하기' })]);
    await run(taskId);
    const calls = retitled.length;
    const [request] = await requestsOf(taskId);
    await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: request!.id, taskId, optionId: null, answerText: '그만둬', answeredBy: 'chat', declined: true, at: new Date() }, async () => null));
    await resumeTask(deps(), taskId, request!.id);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', title: '🛒 차 1개 주문' });
    expect(retitled).toHaveLength(calls);
  });

  it('거절하면 그 동작 없이 마무리한다(알림을 놓쳐도 다시 읽어 깨어난다)', async () => {
    handler = (p) => (p.json.includes('「그만두기」 버튼을 눌렀다') ? textReply('주문하지 않았어요') : toolReply([ask('p1')]));
    const w = await startAndWaitForCard({ pollMs: 20 });
    await press(w.taskId, '그만두기', false);
    await w.done;
    expect(await taskRow(w.taskId)).toMatchObject({ status: 'succeeded' });
    expect(computer.runs.map((r) => r.tool)).toEqual(['browser_open']);
  });

  it('거절해서 하지 않았다고 모델이 알리면 카드·이력·작업 끝 알림이 「취소됨」이다(상태는 succeeded)', async () => {
    handler = (p) =>
      p.json.includes('「그만뒀어요」로 남긴다') ? textReply('주문하지 않았어요') : p.json.includes('「그만두기」 버튼을 눌렀다') ? toolReply([{ id: 'd1', name: 'end_declined', input: {} }]) : toolReply([ask('p1')]);
    const done: string[] = [];
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p1')]);
    await runTask({ ...deps(), push: { ...push, sendTaskDone: async (p) => void done.push(p.summary) } }, taskId);
    await press(taskId, '그만두기', false);
    const [request] = await requestsOf(taskId);
    await resumeTask({ ...deps(), push: { ...push, sendTaskDone: async (p) => void done.push(p.summary) } }, taskId, request!.id);

    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect((await cardsOf(taskId)).task).toMatchObject({ status: 'succeeded', declined: true });
    const steps = await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId));
    expect(steps.map((s) => s.tool)).toEqual(['ask_permission']);
    const history = await historyOf({ db: e.t.db }, await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq));
    expect(history.map((h) => h.text).join('\n')).toContain('— 그만뒀어요(하지 않음)');
    expect(done).toEqual(['취소됨 · 주문하지 않았어요']);
  });

  it('페이지를 누른 뒤라도 되묻고 끝냈다고 알리면 「완료」가 아니고 마칠 때 제목을 다시 짓지 않는다(허락 없이 되물어도 같다)', async () => {
    const look = toolReply([{ id: 't-look', name: 'browser_click', input: { ref: 'e1' } }]);
    const backAsk = (p: Prompt) =>
      p.json.includes('「그만뒀어요」로 남긴다') ? textReply('몇 개로 할까요?') : p.json.includes('"t-look"') ? toolReply([{ id: 'd1', name: 'end_declined', input: {} }]) : look;
    for (const asked of [true, false]) {
      handler = (p) => (asked && !p.json.includes('사용자가 채팅으로 답했다') ? toolReply([ask('p1')]) : backAsk(p));
      const userId = await newSettingUser(e);
      const { taskId } = await seedTask(e, userId, [asked ? ask('p1') : SEARCH]);
      await run(taskId);
      if (asked) {
        await e.t.db.update(permissionRequests).set({ status: 'answered', answerText: '아니 차로 해 줘', answeredBy: 'chat', answeredAt: new Date() }).where(eq(permissionRequests.taskId, taskId));
        await resumeTask(deps(), taskId, (await requestsOf(taskId))[0]!.id);
      }
      expect((await cardsOf(taskId)).task).toMatchObject({ status: 'succeeded', declined: true });
      // 마칠 때의 다시 짓기(되묻는 답을 재료로)는 하지 않는다.
      expect(retitled.join('')).not.toContain('마친 뒤 보고: 몇 개로');
    }
  });

  it('선택지와 뜻이 같지 않은 채팅 말을 받고 아무 동작 없이 끝난 작업은 「완료」가 아니다', async () => {
    handler = (p) => (p.json.includes('사용자가 채팅으로 답했다') ? textReply('가격은 이래요') : toolReply([ask('p1')]));
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p1')]);
    await run(taskId);
    await e.t.db.update(permissionRequests).set({ status: 'answered', answerText: '가격 알려 줘', answeredBy: 'chat', answeredAt: new Date() }).where(eq(permissionRequests.taskId, taskId));
    const [request] = await requestsOf(taskId);
    await resumeTask(deps(), taskId, request!.id);
    expect((await cardsOf(taskId)).task).toMatchObject({ status: 'succeeded', declined: true });
    expect(scripted.seen.at(-1)!.json).toContain('카드에 적힌 그대로의 허락이 아니다');
  });

  it('다른 작업에서 받은 허락과 그 뒤에 한 일이 작업과 대화의 문맥에 들어간다', async () => {
    handler = (p) =>
      p.json.includes('「주문하기」 버튼을 눌렀다') ? (p.json.includes('"t-order"') ? textReply('쿠키 1개를 주문했어요') : toolReply([{ id: 't-order', name: 'browser_click', input: { ref: 'e1' } }])) : toolReply([ask('p1')]);
    const userId = await newSettingUser(e);
    const first = await seedTask(e, userId, [ask('p1')]);
    await run(first.taskId);
    await press(first.taskId, '주문하기', false);
    const [request] = await requestsOf(first.taskId);
    await resumeTask(deps(), first.taskId, request!.id);
    handler = () => textReply('확인했어요');
    const second = await seedTask(e, userId);
    await run(second.taskId);

    const [record] = (await promptState(e.t.db, userId)).records;
    expect(record).toMatch(/^「귤을 주문할까요\?」\(상품 귤 1상자\) — 버튼 답: 「주문하기」 \(\d+\/\d+ \d\d:\d\d에 답함\)\. 작업 「🛒 귤 주문」: 완료\. 물을 때 자율 수준: 「매번 허락 받기」\. 답한 뒤 한 일: browser_click 했어요\. 결과 답: 「쿠키 1개를 주문했어요」$/);
    expect(scripted.seen.at(-1)!.system).toContain(record!);
    expect((await promptState(e.t.db, userId, first.taskId)).records).toEqual([]);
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

describe('허락 요청 한도', () => {
  it('채팅으로 바꾸라고 답하면 새로 세고, 버튼 답 뒤에는 이어서 센다(#312)', async () => {
    handler = (p) => (p.json.includes('지금까지의 결과로') ? textReply('여기까지 할게요') : toolReply([ask(`p${p.roles.length}`)]));
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p0')]);
    const openOne = async () => (await requestsOf(taskId)).find((r) => r.status === 'open')!;
    // 컨테이너를 쥐지 않고 카드만 띄우고 나온다.
    const limit = { maxAsksPerTask: 1, maxHolding: 0 };
    await run(taskId, limit);
    for (const answerText of ['차 말고 귤로', '2상자로']) {
      const { id } = await openOne();
      await e.t.db.update(permissionRequests).set({ status: 'answered', answerText, answeredBy: 'chat', answeredAt: new Date() }).where(eq(permissionRequests.id, id));
      await resumeTask(deps(limit), taskId, id);
      expect((await openOne()).id).not.toBe(id);
    }
    const { id } = await openOne();
    await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: 'o1', answerText: '주문하기', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.id, id));
    await resumeTask(deps(limit), taskId, id);
    expect(await requestsOf(taskId)).toHaveLength(3);
    expect(scripted.seen.at(-1)!.json).toContain('지금까지의 결과로');
  });
});

describe('대기 작업 상한', () => {
  it('동시에 물어도 넘지 않는다', async () => {
    const userId = await newSettingUser(e);
    const open = async () => {
      const { taskId, cardId } = await seedTask(e, userId, [SEARCH]);
      await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, taskId));
      const { input } = ask('p1');
      return { userId, taskId, taskCardId: cardId, callId: 'p1', seq: 1, now: new Date(), noContainer: true, keep: async () => {}, input };
    };
    const asks = [await open(), await open()];
    const got = await Promise.all(asks.map((a) => askPermission({ db: e.t.db, redis: e.redis }, { ...DEFAULT_PERMISSION_LIMITS, maxWaiting: 1 }, a)));
    expect(got.filter((g) => 'error' in g)).toMatchObject([{ reason: 'waiting_limit', limit: true }]);
  });
});

describe('한도로 거절된 뒤(#327)', () => {
  const click = (id: string) => ({ id, name: 'browser_click', input: { ref: 'e1' } });
  const sayOf = async (taskId: string) => (await e.t.db.select().from(messages).where(eq(messages.clientId, `task-final:${taskId}`)))[0]!.body;

  it('오류를 무시하고 계속 눌러도 사이트는 움직이지 않고, 하지 않은 까닭을 말하며 「하지 못했어요」다', async () => {
    let n = 0;
    handler = () => toolReply([click(`c${n++}`)]);
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p1')]);
    computer.runs.length = 0;
    await run(taskId, { maxWaiting: 0 });
    expect(computer.runs.filter((r) => r.tool === 'browser_click')).toHaveLength(0);
    expect(n).toBe(3);
    expect(await sayOf(taskId)).toMatchObject({ text: LIMIT_STOPPED_TEXT });
    expect((await cardsOf(taskId)).task).toMatchObject({ status: 'succeeded', declined: true, unable: true });
  });

  it('읽기는 되고, 입력은 막는다', async () => {
    const calls = [[{ id: 'r1', name: 'browser_read', input: {} }], [{ id: 't1', name: 'browser_type', input: { ref: 'e1', text: '1' } }]];
    let n = 0;
    handler = () => (n < calls.length ? toolReply(calls[n++]!) : textReply('먼저 열린 카드에 답해 주세요.'));
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p1')]);
    computer.runs.length = 0;
    await run(taskId, { maxAsksPerTask: 0 });
    expect(computer.runs.map((r) => r.tool)).toEqual(['browser_read']);
    expect(scripted.seen.at(-1)!.json).toContain(LIMIT_BLOCKED_TEXT);
  });

  it('도는 중에 바꾸는 말을 하면 풀린다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p1')]);
    const calls = [click('c1'), { id: 'r1', name: 'browser_read', input: {} }, { id: 't1', name: 'browser_type', input: { ref: 'e1', text: '1' } }];
    let n = 0;
    handler = async () => {
      // 첫 클릭은 막히고, 그 뒤에 온 바꾸는 말이 한도를 푼다(함께 온 호출은 말 때문에 실행하지 않는다).
      if (n === 1) await e.t.db.update(tasks).set({ interrupt: { kind: 'change', texts: ['귤로'] } }).where(eq(tasks.id, taskId));
      return n < calls.length ? toolReply([calls[n++]!]) : textReply('담았어요');
    };
    computer.runs.length = 0;
    await run(taskId, { maxAsksPerTask: 0 });
    expect(computer.runs.map((r) => r.tool)).toEqual(['browser_type']);
    expect(await sayOf(taskId)).toMatchObject({ text: '담았어요' });
  });
});

describe('내림과 재개', () => {
  const resetComputer = () => void (computer.opened.length = computer.closed.length = computer.runs.length = 0);
  const answers = (p: Prompt) => (p.json.includes('[재개]') ? textReply('이어서 주문했어요') : toolReply([ask('p1')]));

  it('대기 시간이 지나면 컴퓨터만 내리고 허락 대기로 남았다가, 답이 오면 새 컴퓨터에서 이어 간다', async () => {
    handler = answers;
    const w = await startAndWaitForCard({ holdSeconds: 0.05 });
    await w.done;
    const [request] = await requestsOf(w.taskId);
    expect(request!.containerReleasedAt).not.toBeNull();
    expect(await taskRow(w.taskId)).toMatchObject({ status: 'awaiting_permission' });
    expect(computer.closed).toHaveLength(1);
    expect(await isResumable(e.t.db, w.taskId, request!.id)).toBe(false); // 아직 답이 없다

    await press(w.taskId, '주문하기', false);
    await resumeTask(deps(), w.taskId, request!.id);
    expect(await taskRow(w.taskId)).toMatchObject({ status: 'succeeded', resume: null });
    expect(computer.opened).toHaveLength(2);
    expect(computer.closed).toHaveLength(2);
    const prompt = scripted.seen.at(-1)!.json;
    expect(prompt).toContain('「주문하기」 버튼을 눌렀다');
    expect(prompt).toContain(await answeredCard(w.taskId));
    expect(prompt).toContain('지금까지 한 일: browser_open 했어요 (https://search.naver.com/');
    const steps = await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, w.taskId));
    expect(steps.map((s) => s.seq).sort()).toEqual([1, 2]);
    // 같은 답의 재개가 또 와도 아무것도 하지 않는다.
    await resumeTask(deps(), w.taskId, request!.id);
    expect(computer.opened).toHaveLength(2);
  });

  it('내림과 답은 한쪽만 이긴다', async () => {
    handler = answers;
    const w = await startAndWaitForCard();
    const [request] = await requestsOf(w.taskId);
    await press(w.taskId, '주문하기', false);
    expect(await releaseContainer(e.t.db, request!.id, new Date())).toBe(false);
    await e.redis.publish(permissionChannel(w.taskId), 'x');
    handler = () => textReply('주문했어요');
    await w.done;
    expect(computer.opened).toHaveLength(1);
  });

  it('첫 호출이 허락 요청이면 컴퓨터를 열지 않고 묻는다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p1')]);
    resetComputer();
    handler = answers;
    await run(taskId);
    expect(computer.opened).toHaveLength(0);
    const [request] = await requestsOf(taskId);
    expect(request!.containerReleasedAt).not.toBeNull();
    await press(taskId, '주문하기', false);
    await resumeTask(deps(), taskId, request!.id);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    // 답을 받고도 컴퓨터를 쓰지 않으면 끝까지 열지 않는다.
    expect(computer.opened).toHaveLength(0);
  });

  it('쥔 대기가 상한이면 내린 채 시작하고, 대기 작업 상한을 넘으면 묻지 못한다', async () => {
    handler = answers;
    const userId = await newSettingUser(e);
    const first = await seedTask(e, userId);
    resetComputer();
    await run(first.taskId, { maxHolding: 0 });
    expect((await requestsOf(first.taskId))[0]!.containerReleasedAt).not.toBeNull();
    expect(computer.closed).toHaveLength(1);
    const second = await seedTask(e, userId, [ask('p2')]);
    handler = () => textReply('그만할게요');
    await run(second.taskId, { maxWaiting: 1 });
    expect(await requestsOf(second.taskId)).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json).toContain('답을 기다리는 허락이 이미 1개다');
  });

  it('worker 가 내려가면(SIGTERM) 컴퓨터를 내린다', async () => {
    handler = answers;
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId);
    resetComputer();
    const stop = new AbortController();
    const c = await collectEvents(e, userId);
    const done = runTask({ ...deps(), stop: stop.signal }, taskId);
    await c.until(() => c.got.some((g) => g.type === 'card.created'));
    stop.abort();
    await done;
    expect((await requestsOf(taskId))[0]!.containerReleasedAt).not.toBeNull();
    expect(computer.closed).toEqual([taskId]);
  });

  it('답이 왔는데 컨테이너가 이미 없으면 재개 길로 간다', async () => {
    handler = answers;
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId);
    resetComputer();
    const dead: typeof computer = Object.create(computer);
    dead.open = async (o) => ({ ...(await computer.open(o)), alive: async () => false });
    const c = await collectEvents(e, userId);
    const done = runTask({ ...deps(), computer: dead }, taskId);
    await c.until(() => c.got.some((g) => g.type === 'card.created'));
    await press(taskId, '주문하기');
    await done;
    const [request] = await requestsOf(taskId);
    expect(request!.containerReleasedAt).not.toBeNull();
    expect(await isResumable(e.t.db, taskId, request!.id)).toBe(true);
  });

  it('computer 큐의 재개 job 이 이어 간다', async () => {
    handler = answers;
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p1')]);
    await run(taskId);
    const [request] = await requestsOf(taskId);
    await press(taskId, '주문하기', false);
    const c = await collectEvents(e, userId);
    const workers = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, router: scripted.router, computer });
    try {
      await e.queues.computerQueue.enqueueResume(taskId, userId, request!.id);
      await c.until(() => c.got.some((g) => g.type === 'card.patch' && JSON.stringify(g.payload).includes('"succeeded"')));
    } finally {
      await workers.close();
    }
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
  });
});
