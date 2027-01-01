import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, contacts, messages, peerErrands, peerProposals, permissionRequests, tasks } from '@pickle/db';
import { answerProposal, createPeerTasks, onDisconnected, PEER_TASK_DONE_TEXT, permissionChannel, putPeerCardTx, putPeerResultCardTx, reportPeerTask, runPeer, type PeerDeps, type TaskCardState } from '@pickle/events';
import { historyOf } from '@pickle/core/chat/turn.js';
import { doneWork, promptState } from '@pickle/core/chat/promptState.js';
import { runTask } from '../../src/run/task.js';
import { PEER_BLOCKED_TEXT, peerPress } from '@pickle/core/peer/task.js';
import { noopPush, type PermissionPush, type TaskDonePush } from '@pickle/core/notify/push.js';
import { FakeComputer, scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

const PAGE = '- button "주문하기" [ref=e1]\n- link "상품 보기" [ref=e2]';
let e: Env;
let deps: PeerDeps;
const computer = new FakeComputer();
computer.outcome = (tool) => ({ ok: true, label: `${tool} 했어요`, text: PAGE, pageUrl: 'http://shop.test/cart' });
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n));

beforeAll(async () => {
  e = await createEnv();
  deps = { db: e.t.db, redis: e.redis, now: () => new Date(), transport: { deliver: async () => {} }, tasks: createPeerTasks({ computerQueue: { enqueue: async () => {} } }) };
});
afterAll(async () => {
  await e.close();
});

/** 요청자의 부탁을 응답자가 승인해 작업이 생긴 데까지. */
const approved = async (resultCard = true) => {
  const [requesterId, responderId] = [await newSettingUser(e, '민수'), await newSettingUser(e)];
  await e.t.db.insert(contacts).values([
    { userId: responderId, peerUserId: requesterId, alias: '민수' },
    { userId: requesterId, peerUserId: responderId, alias: '지은' },
  ]);
  const [errand] = await e.t.db.insert(peerErrands).values({ requesterId, responderId, quote: '귤 주문 부탁해', state: 'waiting_owner', turnUserId: responderId }).returning({ id: peerErrands.id });
  const [p] = await e.t.db
    .insert(peerProposals)
    .values({ errandId: errand!.id, version: 1, kind: 'action', targetUserId: responderId, rows: [{ label: '상품', value: '비밀스러운 귤' }], expiresAt: new Date(Date.now() + 60_000) })
    .returning({ id: peerProposals.id });
  if (resultCard) await runPeer(deps, (w) => putPeerResultCardTx(w.tx, requesterId, { errandId: errand!.id, title: '지은', outcome: '맡아서 하기로 했어요', peerText: null, peerSource: null, rows: [] }));
  expect(await answerProposal(deps, responderId, p!.id, { version: 1, approve: true })).toEqual({ result: 'ok' });
  const [task] = await e.t.db.select().from(tasks).where(eq(tasks.userId, responderId));
  return { requesterId, responderId, errandId: errand!.id, taskId: task!.id };
};
const taskCard = async (taskId: string) => (await e.t.db.select().from(cards).where(eq(cards.taskId, taskId))).find((c) => !c.requestId)!.state as TaskCardState & { declined?: boolean };
const outcomeOf = async (userId: string) => ((await e.t.db.select().from(cards).where(eq(cards.userId, userId)))[0]!.state as { outcome: string }).outcome;
const historyText = async (userId: string) => (await historyOf({ db: e.t.db }, await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq))).map((h) => h.text);

describe('부탁 작업', () => {
  it('용건 카드가 결과를 겸했으면 마친 것을 그 카드에 적는다', async () => {
    const { requesterId, errandId, taskId } = await approved(false);
    await runPeer(deps, (w) => putPeerCardTx(w.tx, requesterId, { errandId, title: '지은', firstLine: '', statusText: '맡아서 하기로 했어요', status: 'closed', peerText: null, peerSource: null, rows: [], proposalId: null, version: 0, approveLabel: '', rejectLabel: '' }));
    await e.t.db.update(tasks).set({ status: 'succeeded' }).where(eq(tasks.id, taskId));
    await reportPeerTask({ db: e.t.db, redis: e.redis }, taskId);
    const [card] = await e.t.db.select().from(cards).where(eq(cards.userId, requesterId));
    expect(card!.state).toMatchObject({ statusText: PEER_TASK_DONE_TEXT });
  });

  it('고정 문맥·도구로 돌고, 허락 단추의 승인 없이는 누르지 않으며, 주 대화와 요청자에게는 고정 문구만 남는다', async () => {
    const script = [
      toolReply([{ id: 'o', name: 'browser_open', input: { url: 'http://shop.test/cart' } }]),
      toolReply([{ id: 'c0', name: 'browser_click', input: { ref: 'e1' } }]),
      toolReply([{ id: 'l', name: 'browser_click', input: { ref: 'e2' } }]),
      toolReply([{ id: 'p', name: 'ask_permission', input: { emoji: '🛒', title: '귤을 주문할까요?', rows: [{ label: '부탁', value: '모델이 바꾼 값' }], options: [{ label: '주문하기' }, { label: '그만두기', declines: true }] } }]),
      toolReply([{ id: 'c1', name: 'browser_click', input: { ref: 'e1' } }]),
      toolReply([{ id: 'c2', name: 'browser_click', input: { ref: 'e1' } }]),
      textReply('비밀스러운 귤을 주문했어요'),
    ];
    let step = 0;
    handler = () => script[step++]!;
    const { requesterId, responderId, taskId } = await approved();
    expect(await historyText(responderId)).toEqual(['[기록] 민수님 부탁: 준비 중']);

    const asked: PermissionPush[] = [];
    const done: TaskDonePush[] = [];
    const c = await collectEvents(e, responderId);
    const running = runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, permission: { maxHolding: 100, slots: 101 }, push: { ...noopPush, sendPermissionRequest: async (p) => void asked.push(p), sendTaskDone: async (p) => void done.push(p) } }, taskId);
    await c.until(() => c.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@2'));

    const first = scripted.seen[0]!;
    expect(first.json).toContain('상품: 비밀스러운 귤');
    expect(first.system).toContain('「민수님 부탁」');
    expect(first.system).not.toContain('귤 주문 부탁해');
    expect(first.tools.filter((t) => /request_(login|card|secret|code)|vault/.test(t))).toEqual([]);
    expect(scripted.seen[2]!.json).toContain(PEER_BLOCKED_TEXT);
    const [request] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId));
    expect(request).toMatchObject({ autonomy: 'ask_always' });
    expect((request!.rows as unknown[])[0]).toEqual({ label: '부탁', value: '민수님 부탁' });
    expect(JSON.stringify(request!.rows)).not.toContain('모델이 바꾼 값');
    // 도는 동안 주 대화에는 한 줄뿐이다.
    const state = await promptState(e.t.db, responderId);
    expect(state).toMatchObject({ waiting: [], records: [], addresses: [] });
    expect(await historyText(responderId)).toEqual(['[기록] 민수님 부탁: 허락 대기']);

    await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: 'o1', answerText: '주문하기', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.id, request!.id));
    await e.redis.publish(permissionChannel(taskId), 'x');
    await running;

    // 링크는 그냥, 단추는 승인 하나에 한 번.
    expect(computer.runs.map((r) => [r.tool, (r.input as { ref?: string }).ref])).toEqual([['browser_open', undefined], ['browser_click', 'e2'], ['browser_click', 'e1']]);
    expect(asked.map((p) => p.title)).toEqual(['민수님 부탁']);
    expect(done.map((p) => [p.title, p.summary])).toEqual([['민수님 부탁', PEER_TASK_DONE_TEXT]]);
    expect(await historyText(responderId)).toEqual(['[기록] 민수님 부탁: 완료']);
    expect(JSON.stringify(await doneWork(e.t.db, responderId))).not.toContain('귤');
    expect(await outcomeOf(requesterId)).toBe(PEER_TASK_DONE_TEXT);
  });

  it('연락처를 지우면 맡은 부탁 작업을 그만두고 요청자에게는 아무것도 더 내지 않는다', async () => {
    const { requesterId, responderId, taskId } = await approved();
    await runPeer(deps, async (w) => {
      await w.tx.delete(contacts).where(and(eq(contacts.userId, responderId), eq(contacts.peerUserId, requesterId)));
      await onDisconnected(w, responderId, requesterId, { blocked: false });
    });
    expect(await taskCard(taskId)).toMatchObject({ status: 'succeeded', declined: true });
    expect(await outcomeOf(requesterId)).toBe('맡아서 하기로 했어요');
  });

  it.each([
    ['browser_click', { ref: 'e1' }, '- link "상품 보기" [ref=e1]', 'free'],
    ['browser_click', { ref: 'e1' }, '- button "다음" [ref=e1]', 'needs'],
    ['browser_click', { ref: 'e9' }, '- link "상품 보기" [ref=e1]', 'spends'],
    ['browser_click', { ref: 'e1' }, '- link "회원 탈퇴" [ref=e1]', 'spends'],
    ['browser_download', { ref: 'e1' }, '- button "다음" [ref=e1]', 'needs'],
    ['browser_download', { ref: 'e1' }, '- button "결제하기" [ref=e1]', 'spends'],
    ['browser_type', { ref: 'e1', text: '귤' }, '- textbox "검색" [ref=e1]', 'free'],
    ['browser_type', { ref: 'e1', text: '귤', submit: true }, '- textbox "검색" [ref=e1]', 'needs'],
  ])('관문: %s %o %s → %s', (tool, input, seen, press) => {
    expect(peerPress(tool, input, seen)).toBe(press);
  });
});
