// 작업 상세·취소와 「한 일」(명세 16 §5).
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifacts, cards, messages, pendingActions, permissionRequests, phoneCalls, schedules, scheduleRuns, tasks, taskSteps } from '@pickle/db';
import { createPermissionCardTx, insertCard, transitionTask } from '@pickle/events';
import { TASK_CARD_REF, type HistoryPage, type TaskDetail } from '@pickle/protocol';
import { cutGrants } from '../src/password/cut.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const OPTIONS = [{ id: 'yes', label: '주문', style: 'primary' as const }, { id: 'no', label: '하지 마', style: 'secondary' as const }];

describe('작업 API', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => h.close());

  const user = async () => {
    const s = await newSession(h);
    const call = (method: 'GET' | 'POST', url: string) => h.app.inject({ method, url, headers: bearer(s) });
    return {
      session: s,
      id: s.user.id,
      call,
      detail: async (taskId: string) => (await call('GET', `/v1/tasks/${taskId}`)).json() as TaskDetail,
      cancel: async (taskId: string) => (await call('POST', `/v1/tasks/${taskId}/cancel`)).statusCode,
      history: async (before?: string) => (await call('GET', `/v1/history${before ? `?before=${encodeURIComponent(before)}` : ''}`)).json() as HistoryPage,
    };
  };
  const made = async (userId: string, status: string, over: Partial<typeof tasks.$inferInsert> = {}) => (await h.t.db.insert(tasks).values({ userId, title: '귤 주문', status, ...over }).returning())[0]!;
  const row = async (id: string) => (await h.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;

  it('대기·허락 대기·도는 작업·PC 작업을 취소한다. 두 번 불러도, 겹쳐 불러도 204 다', async () => {
    const me = await user();
    const queued = await made(me.id, 'queued');
    expect(await Promise.all([me.cancel(queued.id), me.cancel(queued.id)])).toEqual([204, 204]);
    expect(await me.cancel(queued.id)).toBe(204);
    expect(await row(queued.id)).toMatchObject({ status: 'succeeded', cancelRequestedAt: expect.any(Date), cancelledAt: expect.any(Date) });
    expect((await me.detail(queued.id)).status).toBe('cancelled');

    const asking = await made(me.id, 'awaiting_permission', { pcTask: true });
    const [req] = await h.t.db.insert(permissionRequests).values({ userId: me.id, taskId: asking.id, callId: 'c1', emoji: '🛒', title: '주문할까요?', rows: [], options: OPTIONS, holdUntil: new Date() }).returning();
    await h.t.db.transaction((tx) => createPermissionCardTx(tx, { userId: me.id, taskId: asking.id, requestId: req!.id, state: { requestId: req!.id, emoji: '🛒', title: '주문할까요?', rows: [], options: OPTIONS, status: 'open', answerText: null, answeredBy: null } }));
    expect(await me.cancel(asking.id)).toBe(204);
    expect((await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, req!.id)))[0]!.status).toBe('answered');
    expect((await me.detail(asking.id)).status).toBe('cancelled');

    const running = await made(me.id, 'running');
    expect(await me.cancel(running.id)).toBe(204);
    expect(await row(running.id)).toMatchObject({ interrupt: { kind: 'cancel' }, cancelledAt: null });
    expect((await me.detail(running.id)).status).toBe('cancelling');
    // 작업 job 이 말을 가져가 봉인한 뒤에도 같다. 닫힐 때 취소로 닫은 때를 적는다.
    await h.t.db.update(tasks).set({ interrupt: { kind: 'sealed' } }).where(eq(tasks.id, running.id));
    expect(await me.cancel(running.id)).toBe(204);
    await transitionTask(h.t.db, running.id, 'succeeded', { finishedAt: new Date() });
    expect((await me.detail(running.id)).status).toBe('cancelled');
  });

  it('취소 요청 없이 끝났거나 끝나는 중이면 409 다. 시스템이 닫은 작업은 완료로 남고, 비밀번호 재설정은 취소다', async () => {
    const me = await user();
    const done = await made(me.id, 'succeeded', { finishedAt: new Date() });
    const sealed = await made(me.id, 'running', { interrupt: { kind: 'sealed' } });
    for (const t of [done, sealed]) {
      const res = await me.call('POST', `/v1/tasks/${t.id}/cancel`);
      expect([res.statusCode, res.json().error.message]).toEqual([409, '이미 끝나서 취소하지 못했어요.']);
    }
    const stopped = await made(me.id, 'running', { interrupt: { kind: 'cancel', texts: [] } });
    await transitionTask(h.t.db, stopped.id, 'succeeded', { finishedAt: new Date() });
    expect((await me.detail(stopped.id)).status).toBe('done');
    const queued = await made(me.id, 'queued');
    await h.t.db.transaction((tx) => cutGrants(tx, me.id, new Date()));
    expect((await me.detail(queued.id)).status).toBe('cancelling');
  });

  it('그만두라는 답으로 끝난 일은 「한 일」에서 취소로 보이고, 결제를 그만뒀으면 결제하지 않았다는 줄이 남는다', async () => {
    const me = await user();
    const declinedTask = async (vaultForm: string | null, over: Partial<typeof permissionRequests.$inferInsert> = {}) => {
      const t = await made(me.id, 'succeeded', { finishedAt: new Date() });
      await h.t.db.insert(cards).values({ userId: me.id, taskId: t.id, bundleRef: TASK_CARD_REF, state: { declined: true } });
      if (vaultForm) await h.t.db.insert(permissionRequests).values({ userId: me.id, taskId: t.id, callId: 'c', emoji: '🔐', title: '확인', rows: [], options: [], status: 'answered', kind: 'vault', vault: { form: vaultForm, site: 'pay.example', label: null, once: false, result: 'dismissed' }, holdUntil: new Date(), ...over });
      return t;
    };
    const card = await declinedTask('card_site');
    const login = await declinedTask('login');
    const pressed = await declinedTask('card_site', { spentAt: new Date() });
    const lines = async (id: string) => (await me.detail(id)).steps.map((s) => s.label);
    for (const t of [card, login, pressed]) expect((await me.detail(t.id)).status).toBe('cancelled');
    expect(await lines(card.id)).toEqual(['결제하지 않았어요']);
    expect([await lines(login.id), await lines(pressed.id)]).toEqual([[], []]);
    expect((await me.history()).items.map((i) => i.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
    // 막혀서 못 한 것은 그만둔 것이 아니다.
    await h.t.db.update(cards).set({ state: { declined: true, unable: true } }).where(eq(cards.taskId, login.id));
    expect((await me.detail(login.id)).status).toBe('failed');
  });

  it('남의 작업은 상세·취소·한 일 어디에도 없다', async () => {
    const [me, other] = [await user(), await user()];
    const t = await made(me.id, 'queued');
    expect((await other.call('GET', `/v1/tasks/${t.id}`)).statusCode).toBe(404);
    expect(await other.cancel(t.id)).toBe(404);
    expect(await other.history()).toEqual({ items: [], next: null });
    expect((await row(t.id)).cancelRequestedAt).toBeNull();
  });

  it('상세는 단계 이름과 결과·파일·까닭·시작한 곳을 준다. 단계의 입력값은 싣지 않는다', async () => {
    const me = await user();
    const [schedule] = await h.t.db.insert(schedules).values({ userId: me.id, kind: 'task', madeBy: 'user', title: '아침 뉴스', rule: {} }).returning();
    const [run] = await h.t.db.insert(scheduleRuns).values({ scheduleId: schedule!.id, slot: new Date(), status: 'succeeded' }).returning();
    const t = await made(me.id, 'failed', { scheduleRunId: run!.id, finishedAt: new Date() });
    await h.t.db.insert(taskSteps).values({ taskId: t.id, seq: 1, tool: 'browser_type', label: '검색어를 입력', input: { text: '비밀' } });
    await h.t.db.insert(messages).values({ userId: me.id, role: 'pickle', kind: 'text', clientId: `task-failed:${t.id}`, body: { text: '페이지를 열지 못했어요' } });
    await h.t.db.insert(artifacts).values({ userId: me.id, taskId: t.id, name: '요약.md', mime: 'text/markdown', size: 1, objectKey: `k/${t.id}` });
    const [action] = await h.t.db.insert(pendingActions).values({ userId: me.id, kind: 'phone_call', payload: {}, taskId: t.id }).returning();
    expect(action).toBeDefined();
    const res = await me.call('GET', `/v1/tasks/${t.id}`);
    expect(res.body).not.toContain('비밀');
    expect(res.json()).toMatchObject({ status: 'failed', origin: { kind: 'schedule', name: '아침 뉴스' }, steps: [{ label: '검색어를 입력' }], resultCardId: null, files: [{ name: '요약.md' }], reason: '페이지를 열지 못했어요', keepsCall: false });

    const open = await made(me.id, 'running');
    const [p] = await h.t.db.insert(phoneCalls).values({ userId: me.id, label: '치과', purpose: '묻기', status: 'awaiting_approval' }).returning();
    await h.t.db.insert(pendingActions).values({ userId: me.id, kind: 'phone_call', payload: { phoneCallId: p!.id }, taskId: open.id });
    await h.t.db.transaction((tx) => insertCard(tx, { userId: me.id, taskId: open.id, bundleRef: TASK_CARD_REF, state: {} }));
    await h.t.db.insert(messages).values({ userId: me.id, role: 'pickle', kind: 'text', clientId: `task-final:${open.id}`, body: { text: '카드를 올렸어요' } });
    const card = (await h.t.db.select({ id: cards.id }).from(cards).where(eq(cards.taskId, open.id)))[0]!;
    expect(await me.detail(open.id)).toMatchObject({ keepsCall: true, resultCardId: card.id });
  });

  it('하지 못했거나 일부만 끝난 작업은 완료로 보이지 않는다', async () => {
    const me = await user();
    for (const [errorCode, reason] of [['unable', '하지 못했어요'], ['partial', '일부만 끝냈어요']] as const) {
      const t = await made(me.id, 'succeeded', { errorCode, finishedAt: new Date() });
      expect(await me.detail(t.id)).toMatchObject({ status: 'failed', reason });
    }
    expect((await me.history()).items.map((i) => i.status)).toEqual(['failed', 'failed']);
  });

  it('영어 화면이면 「한 일」의 결과와 대화 목록의 통화 용건도 그 언어다', async () => {
    const me = await user();
    await h.t.db.insert(phoneCalls).values({ userId: me.id, label: '카페', purpose: '영업 시작 시간을 묻기', terms: { shown: 'Ask what time the cafe opens.' }, status: 'no_answer', calledAt: new Date(Date.UTC(2026, 0, 1)) });
    const headers = { ...bearer(me.session), 'accept-language': 'en' };
    const [history, conversations] = await Promise.all(['/v1/history', '/v1/conversations'].map(async (url) => (await h.app.inject({ method: 'GET', url, headers })).json()));
    expect(history.items[0].resultLabel).toBe('No answer');
    expect(conversations.items[0].title).toBe('Ask what time the cafe opens.');
  });

  it('「한 일」은 작업과 전화를 새것부터 30개씩 준다. 카드에서 멈춘 전화는 없다', async () => {
    const me = await user();
    const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n));
    await h.t.db.insert(tasks).values(Array.from({ length: 30 }, (_, n) => ({ userId: me.id, title: `일 ${n}`, status: 'succeeded', queuedAt: at(n) })));
    await h.t.db.insert(phoneCalls).values([
      { userId: me.id, label: '치과', purpose: '묻기', status: 'completed', calledAt: at(40) },
      { userId: me.id, label: '미용실', purpose: '묻기', status: 'awaiting_approval', createdAt: at(41) },
    ]);
    const first = await me.history();
    expect(first.items).toHaveLength(30);
    expect(first.items[0]).toMatchObject({ kind: 'phone', title: '치과', status: 'completed' });
    expect(first.items[1]).toMatchObject({ kind: 'task', title: '일 29', status: 'done' });
    const rest = await me.history(first.next!);
    expect(rest).toMatchObject({ items: [{ title: '일 0' }], next: null });
    expect((await me.call('GET', '/v1/history?before=x')).statusCode).toBe(400);
    expect((await me.call('GET', '/v1/tasks')).json().items.map((i: { kind: string }) => i.kind)).toEqual(Array.from({ length: 30 }, () => 'task'));
  });
});
