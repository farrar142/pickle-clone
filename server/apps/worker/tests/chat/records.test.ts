import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { permissionRequests, tasks, taskSteps, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { doneWork, DONE_LIMIT } from '@pickle/core/chat/promptState.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
const scripted = scriptedRouter(() => textReply('네'));

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

/** 끝난 작업 하나: 허락 답과 결과 답까지. */
async function doneTask(userId: string, title: string, answer: { by: 'button' | 'chat'; text: string; optionId: string | null }, result: string) {
  const [task] = await e.t.db.insert(tasks).values({ userId, title, status: 'succeeded' }).returning({ id: tasks.id });
  await e.t.db.insert(permissionRequests).values({
    userId,
    taskId: task!.id,
    callId: 'c',
    emoji: '🛒',
    title: `${title}할까요?`,
    rows: [],
    options: [{ id: 'o1', label: '주문하기' }, { id: 'o2', label: '주문하지 않기' }],
    status: 'answered',
    optionId: answer.optionId,
    answerText: answer.text,
    answeredBy: answer.by,
    answeredAt: new Date(),
    holdUntil: new Date(),
  });
  await postMessage(e.t.db, e.redis, { userId, role: 'pickle', kind: 'text', body: { text: result }, clientId: `task-final:${task!.id}` });
}

describe('한 일 목록', () => {
  it('말이 30개를 넘게 쌓여도 첫 주문과 주문 번호가 문맥에 있고, 답한 방식이 갈린다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    await doneTask(userId, '차 주문', { by: 'button', text: '주문하기', optionId: 'o1' }, `주문했어요. ${'설명 '.repeat(60)}주문 번호 A-1001`);
    await doneTask(userId, '컵 주문', { by: 'chat', text: '차로 바꿔 줘', optionId: null }, '바꿨어요');
    await doneTask(userId, '귤 주문', { by: 'chat', text: '아니 하지 마', optionId: 'o2' }, '안 했어요');
    await doneTask(userId, '배 주문', { by: 'button', text: '주문하지 않기', optionId: 'o2' }, '안 했어요');
    for (let i = 0; i < 40; i++) await postMessage(e.t.db, e.redis, { userId, role: i % 2 ? 'pickle' : 'user', kind: 'text', body: { text: `잡담 ${i}` }, clientId: `chat-${i}` });
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '아까 뭐 주문했지?' }, clientId: 'ask' });
    await createTurnRunner(scripted.router)({ db: e.t.db, redis: e.redis }, userId, message.id);

    const system = scripted.seen.at(-1)!.system;
    expect(system).toContain('주문 번호 A-1001');
    expect(system).toContain('「차 주문」 완료 · 허락 「차 주문할까요?」 버튼 답: 「주문하기」');
    expect(system).toContain('말로 내용을 바꾸거나 조건을 달아 카드가 닫힘): 「차로 바꿔 줘」');
    expect(system).toContain('「아니 하지 마」 = 선택지 「주문하지 않기」의 뜻');
    expect(system).toContain('버튼 답: 「주문하지 않기」');
    expect(system).not.toContain('여기에 보이지 않는다');
  });

  it('담지 못한 앞의 일은 수를 알린다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(tasks).values(Array.from({ length: DONE_LIMIT + 2 }, (_, i) => ({ userId, title: `일 ${i}`, status: 'succeeded' as const })));
    await e.t.db.insert(tasks).values({ userId, title: '어제 앞의 일', status: 'succeeded', queuedAt: new Date(Date.now() - 48 * 60 * 60_000) });
    const done = await doneWork(e.t.db, userId);
    expect(done.lines).toHaveLength(DONE_LIMIT);
    expect(done.hidden).toBe(3);
  });
});

describe('전에 연 주소(#212)', () => {
  it('주소를 말한 말이 이력 창 밖으로 밀리고 하루가 지나도 포트를 붙인 주소가 문맥에 있다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    const old = new Date(Date.now() - 48 * 60 * 60_000);
    const [task] = await e.t.db.insert(tasks).values({ userId, title: '가게 구경', status: 'succeeded', queuedAt: old }).returning({ id: tasks.id });
    await e.t.db.insert(taskSteps).values([
      { taskId: task!.id, seq: 1, tool: 'browser_open', label: 'shop.test 페이지를 읽었어요', input: { url: 'http://shop.test:8080/shop' }, startedAt: old },
      { taskId: task!.id, seq: 2, tool: 'browser_open', label: 'shop.test 페이지를 열지 못했어요', input: { url: 'http://shop.test/shop' }, startedAt: new Date() },
    ]);
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '머그컵 1개 주문해 줘' }, clientId: 'order' });
    await createTurnRunner(scripted.router)({ db: e.t.db, redis: e.redis }, userId, message.id);

    const system = scripted.seen.at(-1)!.system;
    expect(system).toContain('- http://shop.test:8080/shop\n');
    expect(system).not.toContain('- http://shop.test/shop\n');
  });
});

describe('물은 시각과 끝난 시각(#216)', () => {
  it('14:44 에 부탁해 14:58 에 답하고 14:59 에 끝난 일은 세 시각이 뜻과 함께 실린다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    const day = new Date(Date.now() - 60 * 60_000);
    const at = (minute: number) => new Date(Math.floor(day.getTime() / 3_600_000) * 3_600_000 + minute * 60_000 - 60 * 60_000);
    const [task] = await e.t.db.insert(tasks).values({ userId, title: '컵 주문', status: 'succeeded', queuedAt: at(44), finishedAt: at(59) }).returning({ id: tasks.id });
    await e.t.db.insert(permissionRequests).values({ userId, taskId: task!.id, callId: 'c', emoji: '🛒', title: '컵을 주문할까요?', rows: [], options: [{ id: 'o1', label: '주문하기' }], status: 'answered', optionId: 'o1', answerText: '주문하기', answeredBy: 'button', answeredAt: at(58), holdUntil: at(59) });
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '언제 끝났어?' }, clientId: 'when' });
    await createTurnRunner(scripted.router)({ db: e.t.db, redis: e.redis }, userId, message.id);

    const system = scripted.seen.at(-1)!.system;
    expect(system).toMatch(/:44에 부탁 「컵 주문」 완료 · 허락 「컵을 주문할까요\?」 버튼 답: 「주문하기」 \([^)]*:58에 답함\) · [^·\n]*:59에 끝남/);
    expect(system).toContain('말한 그때 맞았던 말');
    expect(system).toContain('사용자의 이름은 「');
    expect(system).toContain('이 목록의 첫 줄이 맨 처음 맡은 일이다.');
  });
});
