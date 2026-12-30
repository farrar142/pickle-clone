import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, messages, permissionRequests, tasks, users } from '@pickle/db';
import { applyPermissionAnswerTx, clearPending, createPermissionCardTx, createTaskCard, markPending, permissionChannel } from '@pickle/events';
import { createHarness, newSession, type Harness, type Session } from './helpers.js';
import { TestWs } from './wsClient.js';

let h: Harness;
let base: string;
const open: TestWs[] = [];

beforeAll(async () => {
  h = await createHarness();
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = h.app.server.address();
  base = `ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterAll(async () => {
  for (const c of open) if (c.ws.readyState === c.ws.OPEN) c.ws.terminate();
  await h.close();
});

const connect = async (s: Session, after = 0): Promise<TestWs> => {
  const c = await TestWs.connect(`${base}/v1/ws?after=${after}`, s.accessToken);
  open.push(c);
  await c.waitForFrame('hello');
  return c;
};

const OPTIONS = [{ id: 'o1', label: '주문하기' }, { id: 'o2', label: '그만두기', declines: true }];

/** 허락을 기다리는 작업 하나(작업 카드 + 허락 카드). */
const waiting = async () => {
  const s = await newSession(h);
  await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, s.user.id));
  const [task] = await h.t.db.insert(tasks).values({ userId: s.user.id, title: '🛒 귤 주문', status: 'awaiting_permission' }).returning({ id: tasks.id });
  const taskCard = await createTaskCard(h.t.db, h.redis, { userId: s.user.id, taskId: task!.id, state: { title: '🛒 귤 주문', status: 'awaiting_permission', currentLabel: '허락을 기다리는 중', startedAt: null, finishedAt: null, steps: [] } });
  const [req] = await h.t.db.insert(permissionRequests).values({ userId: s.user.id, taskId: task!.id, callId: 'call-1', emoji: '🛒', title: '주문할까요?', rows: [{ label: '상품', value: '귤 1개' }], options: OPTIONS, holdUntil: new Date() }).returning({ id: permissionRequests.id });
  const { card } = await h.t.db.transaction((tx) =>
    createPermissionCardTx(tx, { userId: s.user.id, taskId: task!.id, requestId: req!.id, state: { requestId: req!.id, emoji: '🛒', title: '주문할까요?', rows: [], options: OPTIONS, status: 'open', answerText: null, answeredBy: null } }),
  );
  return { s, taskId: task!.id, requestId: req!.id, cardId: card.cardId, taskCardId: taskCard.cardId };
};
const stateOf = async (cardId: string) => (await h.t.db.select().from(cards).where(eq(cards.id, cardId)))[0]!.state as Record<string, unknown>;
const bubbles = (userId: string) => h.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'user')));
const patched = (c: TestWs, cardId: string) => c.frames.filter((f) => f.type === 'card.patch' && f.payload.cardId === cardId);

describe('permission.answer', () => {
  it('직접 조작 요청은 버튼으로도 채팅 승인으로도 확정하지 않고, 그만두는 말만 cancelled 로 닫는다', async () => {
    const w = await waiting();
    await h.t.db.update(permissionRequests).set({ kind: 'takeover', takeover: { host: 'shop.example', reason: '캡차', openedAt: null, capAt: new Date().toISOString(), session: 0, result: null } }).where(eq(permissionRequests.id, w.requestId));
    const c = await connect(w.s);
    c.send('permission.answer', { requestId: w.requestId, optionId: 'o1' });
    expect((await c.waitForFrame('error')).payload).toEqual({ code: 'permission_not_found', requestId: w.requestId });
    const answer = (o: { declined?: boolean }) =>
      h.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId: w.s.user.id, requestId: w.requestId, taskId: w.taskId, optionId: null, answerText: '다 했어', answeredBy: 'chat', at: new Date(), ...o }, async () => null));
    await expect(answer({})).rejects.toThrow('직접 조작');
    await answer({ declined: true });
    const [r] = await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, w.requestId));
    expect(r).toMatchObject({ status: 'answered', answeredBy: 'chat', optionId: null, takeover: { result: 'cancelled' } });
  });

  it('확정하고 내 말풍선·카드 패치를 남기고 기다리는 job 을 깨우며, 재접속하면 닫힌 카드가 재생된다', async () => {
    const w = await waiting();
    const sub = h.redis.duplicate();
    const woken = new Promise<string>((resolve) => sub.on('message', (_c, m) => resolve(m)));
    await sub.subscribe(permissionChannel(w.taskId));
    const c = await connect(w.s);
    c.send('permission.answer', { requestId: w.requestId, optionId: 'o1' });
    expect(await woken).toBe(w.requestId);
    sub.disconnect();

    expect(await stateOf(w.cardId)).toMatchObject({ status: 'answered', answerText: '주문하기', answeredBy: 'button' });
    expect(await stateOf(w.taskCardId)).toMatchObject({ currentLabel: '답을 받았어요' });
    const [bubble] = await bubbles(w.s.user.id);
    expect(bubble).toMatchObject({ clientId: `perm:${w.requestId}`, body: { text: '주문하기 · 귤 1개', permission: { requestId: w.requestId, optionId: 'o1' } } });
    expect(h.chatJobs.filter((j) => j.userId === w.s.user.id)).toHaveLength(0);

    const again = await connect(w.s);
    await again.waitForEvents(c.frames.filter((f) => f.id !== undefined).length);
    expect(patched(again, w.cardId)).toHaveLength(1);
  });

  it('로그인 방법 고르기의 답은 허락 표시 없는 말풍선이다', async () => {
    const w = await waiting();
    await h.t.db.update(permissionRequests).set({ choice: true }).where(eq(permissionRequests.id, w.requestId));
    const c = await connect(w.s);
    c.send('permission.answer', { requestId: w.requestId, optionId: 'o1' });
    await c.until(() => patched(c, w.cardId).length > 0);
    const [bubble] = await bubbles(w.s.user.id);
    expect(bubble!.body).toEqual({ text: '주문하기' });
  });

  it('거절 선택지를 누르면 카드에 declined 를 남긴다', async () => {
    const w = await waiting();
    const c = await connect(w.s);
    c.send('permission.answer', { requestId: w.requestId, optionId: 'o2' });
    await c.until(() => patched(c, w.cardId).length > 0);
    expect(await stateOf(w.cardId)).toMatchObject({ status: 'answered', answerText: '그만두기', declined: true });
  });

  it('두 번 누르기는 조용히 성공, 다른 선택지는 permission_closed, 두 기기가 동시에 누르면 한쪽만 이긴다', async () => {
    const w = await waiting();
    const [a, b] = [await connect(w.s), await connect(w.s)];
    a.send('permission.answer', { requestId: w.requestId, optionId: 'o1' });
    b.send('permission.answer', { requestId: w.requestId, optionId: 'o2' });
    const rejected = await Promise.race([a.waitForFrame('error'), b.waitForFrame('error')]);
    expect(rejected.payload).toEqual({ code: 'permission_closed', requestId: w.requestId });
    expect(await bubbles(w.s.user.id)).toHaveLength(1);
    const [r] = await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, w.requestId));
    const winner = r!.optionId === 'o1' ? a : b;
    const loser = winner === a ? b : a;
    // 이긴 선택지의 재전송은 오류 없이 지나가고, 그 뒤의 다른 선택지는 거부된다.
    winner.send('permission.answer', { requestId: w.requestId, optionId: r!.optionId });
    winner.send('permission.answer', { requestId: w.requestId, optionId: loser === b ? 'o2' : 'o1' });
    expect((await winner.waitForFrame('error')).payload).toMatchObject({ code: 'permission_closed' });
    expect(winner.frames.filter((f) => f.type === 'error')).toHaveLength(1);
  });

  it('남의 요청과 없는 요청은 같은 응답이고, 서버에 없는 선택지는 1008', async () => {
    const w = await waiting();
    const other = await waiting();
    const c = await connect(other.s);
    c.send('permission.answer', { requestId: w.requestId, optionId: 'o1' });
    expect((await c.waitForFrame('error')).payload).toEqual({ code: 'permission_not_found', requestId: w.requestId });
    const missing = '00000000-0000-4000-8000-00000000abcd';
    const d = await connect(other.s);
    d.send('permission.answer', { requestId: missing, optionId: 'o1' });
    expect((await d.waitForFrame('error')).payload).toEqual({ code: 'permission_not_found', requestId: missing });
    d.send('permission.answer', { requestId: other.requestId, optionId: 'o9' });
    expect(await d.waitClosed()).toMatchObject({ code: 1008 });
    expect(await stateOf(w.cardId)).toMatchObject({ status: 'open' });
  });

  it('채팅 말로 닫힌 카드(선택지 없음)의 늦은 버튼 답은 받지 않는다', async () => {
    const w = await waiting();
    await h.t.db.update(permissionRequests).set({ status: 'answered', optionId: null, answerText: '3개로 바꿔서 해 줘', answeredBy: 'chat', answeredAt: new Date() }).where(eq(permissionRequests.id, w.requestId));
    const c = await connect(w.s);
    c.send('permission.answer', { requestId: w.requestId, optionId: 'o1' });
    expect((await c.waitForFrame('error')).payload).toEqual({ code: 'permission_closed', requestId: w.requestId });
    expect(await bubbles(w.s.user.id)).toHaveLength(0);
  });

  it('사용자당 분당 30회를 넘으면 rate_limited', async () => {
    const w = await waiting();
    await h.redis.set(`pickle:rate:perm:${w.s.user.id}:${Math.floor(h.clock.now / 60_000)}`, '30', 'EX', 120);
    const c = await connect(w.s);
    c.send('permission.answer', { requestId: w.requestId, optionId: 'o1' });
    expect((await c.waitForFrame('error')).payload).toEqual({ code: 'rate_limited', requestId: w.requestId });
  });
});

describe('새 말을 판정하는 동안의 버튼 답', () => {
  /** 말을 보내고 곧바로 버튼을 누른다. api 가 버튼 답을 잡아 둔 때에 돌아온다. */
  const sayThenTap = async (w: Awaited<ReturnType<typeof waiting>>) => {
    const c = await connect(w.s);
    c.send('message.send', { clientId: randomUUID(), text: '하나 더 추가해서 해 줘' });
    c.send('permission.answer', { requestId: w.requestId, optionId: 'o1' });
    const messageId = (await c.waitForFrame('message.ack')).payload.messageId as string;
    while ((await h.redis.zcard(`pickle:pending:held:${w.s.user.id}`)) === 0) await new Promise((r) => setImmediate(r));
    const [r] = await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, w.requestId));
    expect(r!.status).toBe('open');
    return { c, messageId };
  };

  it('바꾸는 말로 먼저 닫히면 옛 내용으로 확정하지 않고 permission_closed', async () => {
    const w = await waiting();
    const { c, messageId } = await sayThenTap(w);
    await h.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId: w.s.user.id, requestId: w.requestId, taskId: w.taskId, optionId: null, answerText: '하나 더 추가해서 해 줘', answeredBy: 'chat', superseded: true, at: new Date() }, async () => null));
    await clearPending(h.redis, 'judging', w.s.user.id, messageId);
    expect((await c.waitForFrame('error')).payload).toEqual({ code: 'permission_closed', requestId: w.requestId });
    // 밀려난 눌림은 카드에 남는다. 같은 눌림을 다시 보내도 패치는 늘지 않는다.
    await c.until(() => patched(c, w.cardId).length > 0);
    expect(await stateOf(w.cardId)).toMatchObject({ answeredBy: 'chat', superseded: true, ignoredTap: '주문하기' });
    const again = await connect(w.s);
    again.send('permission.answer', { requestId: w.requestId, optionId: 'o1' });
    await again.waitForFrame('error');
    expect(again.frames.filter((f) => f.type === 'card.patch' && f.payload.cardId === w.cardId && JSON.stringify(f.payload).includes('ignoredTap'))).toHaveLength(1);
  });

  it('상관없는 말이면 판정이 끝난 뒤 버튼 답이 그대로 먹힌다', async () => {
    const w = await waiting();
    const { c, messageId } = await sayThenTap(w);
    await clearPending(h.redis, 'judging', w.s.user.id, messageId);
    await c.until(() => patched(c, w.cardId).length > 0);
    expect(await stateOf(w.cardId)).toMatchObject({ status: 'answered', answerText: '주문하기', answeredBy: 'button' });
  });

  it.each([
    ['승인', 'o1', { answerText: '주문하기' }],
    ['거절', 'o2', { answerText: '그만두기', declined: true }],
  ])('늦는 차례에서 %s: 붙들기 전에 받았다고 알리고, 판정이 끝나면 확정한다', async (_, optionId, expected) => {
    const w = await waiting();
    await markPending(h.redis, 'judging', w.s.user.id, 'slow', 60_000);
    const c = await connect(w.s);
    c.send('permission.answer', { requestId: w.requestId, optionId });
    expect((await c.waitForFrame('permission.received')).payload).toEqual({ requestId: w.requestId });
    expect(await stateOf(w.cardId)).toMatchObject({ status: 'open' });
    await clearPending(h.redis, 'judging', w.s.user.id, 'slow');
    await c.until(() => patched(c, w.cardId).length > 0);
    expect(await stateOf(w.cardId)).toMatchObject({ status: 'answered', answeredBy: 'button', ...expected });
  });

  it('판정 표시를 아무도 치우지 않아도 수명이 다하면 버튼 답을 확정한다', async () => {
    const w = await waiting();
    await markPending(h.redis, 'judging', w.s.user.id, 'lost', 50);
    const c = await connect(w.s);
    c.send('permission.answer', { requestId: w.requestId, optionId: 'o1' });
    await c.until(() => patched(c, w.cardId).length > 0);
    expect(await stateOf(w.cardId)).toMatchObject({ answeredBy: 'button' });
  });
});
