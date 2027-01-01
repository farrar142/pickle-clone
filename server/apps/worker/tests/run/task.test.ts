import { PageStalledError } from '@pickle/computer';
import { ModelTimeoutError } from '@pickle/agent';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cards, messages, pickles, taskSteps, tasks, users } from '@pickle/db';
import { postMessage, type Envelope, type TaskCardState } from '@pickle/events';
import { doneWork } from '@pickle/core/chat/promptState.js';
import { runTask } from '../../src/run/task.js';
import { closeStaleTasks, STALE_TASK_MS } from '../../src/run/recovery.js';
import { START_STALLED_TEXT } from '@pickle/core/base/texts.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { startWorkers, type Workers } from '../../src/workers.js';
import { breakCardClose, deferred, FakeComputer, scriptedRouter, SEARCH, seedTask as seed, textReply, toolReply, truncatedToolReply, type Prompt } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
const computer = new FakeComputer();
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n));
let workers: Workers;

beforeAll(async () => {
  e = await createEnv();
  workers = startWorkers({
    db: e.t.db,
    redis: e.redis,
    prefix: e.prefix,
    router: scripted.router,
    computer,
    runTurn: createTurnRunner(scripted.router, { computerQueue: e.queues.computerQueue }),
    busyRetryMs: 20,
  });
});
afterAll(async () => {
  await workers.close();
  await e.close();
});

const readyUser = async () => {
  const id = await newSettingUser(e, '지은');
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, id));
  return id;
};
const userSays = async (userId: string, text: string, clientId: string) => (await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId })).message;
const types = (got: Envelope[]) => got.map((g) => g.type);
const patchesOf = (got: Envelope[]) => got.filter((g) => g.type === 'card.patch').map((g) => (g.payload as { ops: Array<{ op: string; path: string; value?: unknown }> }).ops);
const pickleTexts = (got: Envelope[]) =>
  got.filter((g) => g.type === 'message.created').map((g) => (g.payload as { message: { role: string; kind: string; body: { text?: string } } }).message).filter((m) => m.role === 'pickle' && m.kind === 'text').map((m) => m.body.text);

const seedTask = (userId: string, calls?: Parameters<typeof seed>[2]) => seed(e, userId, calls);
const run = (taskId: string, over: { stallMs?: number; maxSteps?: number; maxModelCalls?: number } = {}) => runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, ...over }, taskId);
const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const cardState = async (taskId: string) => (await e.t.db.select().from(cards).where(eq(cards.taskId, taskId)))[0]!;

describe('도구 없이 끝나는 차례', () => {
  it('컴퓨터 도구를 안 부르면 말풍선만 나가고 작업·카드는 생기지 않는다', async () => {
    const userId = await readyUser();
    handler = () => textReply('안녕하세요, 지은님!');
    const c = await collectEvents(e, userId);
    const msg = await userSays(userId, '안녕', 'c1');
    await e.queues.chatQueue.enqueueTurn(userId, msg.id);
    await c.until(() => pickleTexts(c.got).includes('안녕하세요, 지은님!'));
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, userId))).toHaveLength(0);
    expect(types(c.got)).not.toContain('card.created');
  });
});

describe('작업 넘김부터 완료까지', () => {
  it('첫 컴퓨터 도구 호출에서 차례가 끝나고 카드가 생기며, 단계마다 task_steps·card.patch 가 쌓이고 최종 답으로 끝난다', async () => {
    const userId = await readyUser();
    computer.opened.length = computer.closed.length = computer.runs.length = 0;
    handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('서울 맛집 세 곳을 찾았어요.') : toolReply([SEARCH], '찾아볼게요.'));
    const c = await collectEvents(e, userId);
    const msg = await userSays(userId, '서울 맛집 찾아줘', 'c1');
    await e.queues.chatQueue.enqueueTurn(userId, msg.id);

    await c.until(() => pickleTexts(c.got).includes('서울 맛집 세 곳을 찾았어요.'));
    await c.until(() => patchesOf(c.got).some((ops) => ops.some((o) => o.path === '/finishedAt')));

    // 도구를 부른 뒤의 호출은 도구 결과로 끝난다: 맨 끝의 「[지금]」 줄은 새로 온 말로 보여 모델이 그 줄에 답한다.
    expect(scripted.seen.at(-1)!.rawLast).not.toContain('[지금]');
    // 이벤트 순서: 첫 한마디 → 카드 말풍선 → card.created → 준비·진행·단계·완료 패치 → 최종 답
    const seq = c.got.filter((g) => g.id !== undefined).map((g) => g.id!);
    expect(seq).toEqual([...seq].sort((a, b) => a - b)); // 번호는 순서대로
    expect(types(c.got).filter((t) => t !== 'status.changed' && t !== 'message.receipt')).toEqual(['message.created', 'message.created', 'message.created', 'card.created', 'card.patch', 'card.patch', 'card.patch', 'message.created', 'card.patch']);
    expect(pickleTexts(c.got)).toEqual(['찾아볼게요.', '서울 맛집 세 곳을 찾았어요.']);
    const created = c.got.find((g) => g.type === 'card.created')!.payload as { bundleRef: string; state: TaskCardState };
    expect(created).toMatchObject({ bundleRef: 'task-card@5', state: { title: '데이트 코스 조사', status: 'queued', steps: [] } });
    const ops = patchesOf(c.got);
    expect(ops[0]).toEqual([{ op: 'replace', path: '/status', value: 'provisioning' }]);
    expect(ops[1]!.map((o) => [o.path, o.value === undefined ? undefined : typeof o.value])).toEqual([['/status', 'string'], ['/startedAt', 'string'], ['/currentLabel', 'string']]);
    expect(ops[2]).toEqual([{ op: 'add', path: '/steps/-', value: { seq: 1, tool: 'browser_open', label: 'browser_open 했어요' } }, { op: 'replace', path: '/currentLabel', value: 'browser_open 했어요' }]);
    expect(ops[3]!.map((o) => o.path)).toEqual(['/status', '/finishedAt']);

    const [t] = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect(t).toMatchObject({ status: 'succeeded', title: '데이트 코스 조사', errorCode: null, handoff: null });
    expect(t!.startedAt).not.toBeNull();
    expect(t!.finishedAt).not.toBeNull();
    const steps = await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, t!.id));
    expect(steps).toMatchObject([{ seq: 1, tool: 'browser_open', label: 'browser_open 했어요', input: SEARCH.input }]);
    // 카드 행: 스냅샷이 마지막 패치 번호까지 반영
    const card = await cardState(t!.id);
    expect(card.eventSeq).toBe(Math.max(...seq.filter((_, i) => c.got.filter((g) => g.id !== undefined)[i]!.type.startsWith('card.'))));
    expect(card.state).toMatchObject({ status: 'succeeded', currentLabel: 'browser_open 했어요', steps: [{ seq: 1 }] });
    // 컴퓨터는 끝나고 바로 내려갔고, 대기 중이던 호출이 먼저 실행됐다
    expect(computer.closed).toEqual([t!.id]);
    expect(computer.runs).toEqual([{ taskId: t!.id, tool: 'browser_open', input: SEARCH.input }]);
    // 모델은 도구 결과를 받아 다음 호출을 했다
    const last = scripted.seen.at(-1)!;
    expect(last.roles.at(-1)).toBe('tool');
    expect(last.system).toContain('browser_open');
  });

  it('같은 말을 다시 처리해도 작업은 하나', async () => {
    const userId = await readyUser();
    handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('끝') : toolReply([SEARCH]));
    const msg = await userSays(userId, '찾아줘', 'c1');
    const turn = createTurnRunner(scripted.router, { computerQueue: { enqueue: async () => {} } });
    await turn({ db: e.t.db, redis: e.redis }, userId, msg.id);
    await turn({ db: e.t.db, redis: e.redis }, userId, msg.id);
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, userId))).toHaveLength(1);
    expect(await e.t.db.select().from(cards).innerJoin(tasks, eq(tasks.id, cards.taskId)).where(eq(tasks.userId, userId))).toHaveLength(1);
  });

  it('먼저 한마디 하고 일을 시작해도 제목 모델이 빈 글을 내면 사용자 말로 짓는다(F15)', async () => {
    const userId = await readyUser();
    const own = scriptedRouter(() => toolReply([SEARCH], '2027년 공휴일부터 웹에서 찾아볼게요.'), '');
    const msg = await userSays(userId, '2027년 한국 공휴일과 대체공휴일 전체를 웹에서 찾아서 표 여러 개로 길게 정리해줘.', 'c1');
    await createTurnRunner(own.router, { computerQueue: { enqueue: async () => {} } })({ db: e.t.db, redis: e.redis }, userId, msg.id);
    const [t] = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect(t!.title).toBe('🔎 2027년 한국 공휴일…');
    expect((await cardState(t!.id)).state).toMatchObject({ title: '🔎 2027년 한국 공휴일…' });
  });

  it('큐에 못 넣으면 그 자리에서 실패로 닫고 안내한다', async () => {
    const userId = await readyUser();
    handler = () => toolReply([SEARCH]);
    const msg = await userSays(userId, '찾아줘', 'c1');
    const turn = createTurnRunner(scripted.router, { computerQueue: { enqueue: async () => Promise.reject(new Error('redis 끊김')) } });
    await turn({ db: e.t.db, redis: e.redis }, userId, msg.id);
    const [t] = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect(t).toMatchObject({ status: 'failed', errorCode: 'queue_error', handoff: null });
    expect((await cardState(t!.id)).state).toMatchObject({ status: 'failed' });
  });
});

describe('작업 중 새 말', () => {
  it('작업이 도는 동안 새 말에는 진행 중 작업을 알고 바로 답한다', async () => {
    const userId = await readyUser();
    const gate = deferred();
    computer.gates = new Map();
    handler = (p) => {
      if (p.roles.at(-1) === 'tool') return textReply('작업 끝');
      if (p.system.includes('진행 중인 작업')) return textReply('지금 맛집을 찾고 있어요. 곧 알려 드릴게요.');
      return toolReply([SEARCH]);
    };
    const c = await collectEvents(e, userId);
    const first = await userSays(userId, '서울 맛집 찾아줘', 'c1');
    await e.queues.chatQueue.enqueueTurn(userId, first.id);
    // 카드가 만들어지면(작업 행이 생기면) 그 작업의 컴퓨터 실행을 붙잡는다.
    await c.until(() => c.got.find((g) => g.type === 'card.created'));
    const [{ id: taskId }] = (await e.t.db.select({ id: tasks.id }).from(tasks).where(eq(tasks.userId, userId))) as [{ id: string }];
    computer.gates.set(taskId, gate);
    await c.until(() => patchesOf(c.got).some((ops) => ops.some((o) => o.path === '/startedAt')));

    const second = await userSays(userId, '어떻게 돼가?', 'c2');
    await e.queues.chatQueue.enqueueTurn(userId, second.id);
    await c.until(() => pickleTexts(c.got).includes('지금 맛집을 찾고 있어요. 곧 알려 드릴게요.'));
    const sys = scripted.seen.find((p) => p.roles.at(-1) === 'user' && p.system.includes('진행 중인 작업'))!.system;
    expect(sys).toContain('- 데이트 코스 조사');
    expect((await taskRow(taskId)).status).toBe('running'); // 답이 나가는 동안에도 작업은 그대로

    gate.resolve();
    await c.until(() => patchesOf(c.got).some((ops) => ops.some((o) => o.path === '/finishedAt')));
    expect(pickleTexts(c.got)).toContain('작업 끝');
    expect((await taskRow(taskId)).status).toBe('succeeded');
  });
});

describe('실패·멈춤', () => {
  it('끝낼 때 카드를 못 쓰면 작업도 끝나지 않고, 끊긴 작업 정리가 둘을 함께 닫는다', async () => {
    const userId = await readyUser();
    handler = () => textReply('찾았어요.');
    const { taskId } = await seedTask(userId);
    const restore = await breakCardClose(e, taskId);
    await expect(run(taskId)).rejects.toThrow();
    expect(await taskRow(taskId)).toMatchObject({ status: 'running', finishedAt: null });
    expect((await cardState(taskId)).state).toMatchObject({ status: 'running' });
    await restore();
    expect(await closeStaleTasks({ db: e.t.db, redis: e.redis, now: () => new Date(Date.now() + STALE_TASK_MS + 5_000) })).toContain(taskId);
    expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'interrupted' });
    expect((await cardState(taskId)).state).toMatchObject({ status: 'failed' });
  });

  it('단계를 한 뒤 도구 실행이 멈추면(5분 → 시험에서는 당겨서) 다시 하지 않고 stalled 로 닫는다', async () => {
    const userId = await readyUser();
    const { taskId, cardId } = await seedTask(userId, [SEARCH, { ...SEARCH, id: 'c2' }]);
    computer.opened.length = computer.closed.length = 0;
    const realOutcome = computer.outcome;
    computer.outcome = (tool, input) => ((computer.hang = true), realOutcome(tool, input));
    try {
      await run(taskId, { stallMs: 40 });
    } finally {
      computer.outcome = realOutcome;
      computer.hang = false;
    }
    expect(computer.opened).toEqual([taskId]);
    expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'stalled', handoff: null });
    expect((await cardState(taskId)).state).toMatchObject({ status: 'failed' });
    expect(computer.closed).toEqual([taskId]);
    const texts = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).map((m) => (m.body as { text?: string }).text);
    expect(texts).toContain('작업이 5분 넘게 멈춰서 중단했어요. 다시 부탁해 주세요.');
    expect(cardId).toBeTruthy();
  });

  it('첫 단계 앞에서 도구가 돌아오지 않으면 새 컨테이너에서 한 번 더 해 끝낸다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    computer.opened.length = computer.closed.length = computer.runs.length = 0;
    computer.hangNext = 1;
    await run(taskId, { stallMs: 40 });
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', errorCode: null });
    expect(computer.opened).toEqual([taskId, taskId]);
    expect(computer.closed).toEqual([taskId, taskId]);
    expect(computer.runs).toHaveLength(2);
    expect(await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId))).toHaveLength(1);
  });

  it('첫 단계에서 값을 가리려고 물은 것이 돌아오지 않으면 새 컨테이너에서 다시 하고, 어느 호출이었는지 남긴다(#337)', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    computer.opened.length = 0;
    computer.failNext = new PageStalledError('password_fields');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await run(taskId);
      expect(log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('"at":"tool:browser_open:redact:password_fields"'))).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', errorCode: null });
    expect(computer.opened).toEqual([taskId, taskId]);
  });

  it('두 번째도 멈추면 「하지 못했어요」로 끝나고 컨테이너가 남지 않으며, 로그에 멈춘 자리가 남는다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    computer.opened.length = computer.closed.length = 0;
    computer.hangNext = 2;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await run(taskId, { stallMs: 40 });
      expect(log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('"at":"tool:browser_open"'))).toHaveLength(2);
    } finally {
      log.mockRestore();
    }
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', errorCode: 'stalled', handoff: null });
    expect((await cardState(taskId)).state).toMatchObject({ status: 'succeeded', declined: true, unable: true });
    expect(computer.opened).toEqual([taskId, taskId]);
    expect(computer.closed).toEqual([taskId, taskId]);
    const texts = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).map((m) => (m.body as { text?: string }).text);
    expect(texts).toContain(START_STALLED_TEXT);
  });

  it('첫 호출이 누르기면 멈춰도 다시 하지 않는다(두 번 나갈 수 있다)', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId, [{ id: 'c1', name: 'browser_click', input: { ref: 'e1' } }]);
    computer.opened.length = 0;
    computer.hangNext = 1;
    await run(taskId, { stallMs: 40 });
    expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'stalled' });
    expect(computer.opened).toEqual([taskId]);
  });

  it('모델 호출이 멈춰도 stalled', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    handler = () => new Promise(() => {}) as never;
    await run(taskId, { stallMs: 40 });
    expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'stalled' });
  });

  it.each([
    ['browser_open', { url: 'https://example.com' }, 'AI 응답이 오지 않아 중단했어요. 주문이나 전송은 하지 않았어요. 다시 부탁해 주세요.'],
    ['browser_click', { ref: 'e1' }, 'AI 응답이 오지 않아 중단했어요. 일부는 이미 실행됐을 수 있으니 확인한 뒤 다시 부탁해 주세요.'],
  ])('모델 응답이 끝내 오지 않으면 model_timeout 이고, 나간 것이 있을 수 있는지 말한다(%s 뒤)', async (name, input, text) => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId, [{ id: 'c1', name, input }]);
    handler = () => {
      throw new ModelTimeoutError('x');
    };
    await run(taskId);
    expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'model_timeout' });
    const texts = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).map((m) => (m.body as { text?: string }).text);
    expect(texts).toContain(text);
  });

  it('모델 오류는 error 로, 컴퓨터를 못 열면 computer_unavailable 로 닫는다', async () => {
    const userId = await readyUser();
    const a = await seedTask(userId);
    handler = () => new Error('모델 500');
    await run(a.taskId);
    expect(await taskRow(a.taskId)).toMatchObject({ status: 'failed', errorCode: 'error' });

    const b = await seedTask(userId);
    computer.openError = new Error('launcher 꺼짐');
    try {
      await run(b.taskId);
    } finally {
      computer.openError = null;
    }
    expect(await taskRow(b.taskId)).toMatchObject({ status: 'failed', errorCode: 'computer_unavailable' });
    expect((await cardState(b.taskId)).state).toMatchObject({ status: 'failed' });
  });

  it('도구 호출이 상한을 넘으면 step_limit 으로 멈춘다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    let n = 0;
    handler = () => toolReply([{ id: `x${++n}`, name: 'browser_read', input: {} }]);
    await run(taskId, { maxSteps: 3 });
    expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'step_limit' });
    expect(await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId))).toHaveLength(3);
  });

  it('사용자가 바꿔 말하면 상한을 다시 센다. 말이 없으면 그대로 멈춘다(#306)', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    let n = 0;
    handler = async () => {
      if (++n === 2) await e.t.db.update(tasks).set({ interrupt: { kind: 'change', texts: ['차로 해 줘'] } }).where(eq(tasks.id, taskId));
      return toolReply([{ id: `y${n}`, name: 'browser_read', input: {} }]);
    };
    await run(taskId, { maxSteps: 3 });
    expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'step_limit' });
    // 바꾸는 말 앞의 2번 + 그 뒤의 3번.
    expect(await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId))).toHaveLength(5);
  });

  it('하지 않는다고만 거듭 알리면 두 번째에서 정한 말로 끝낸다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    let n = 0;
    handler = () => toolReply([{ id: `d${++n}`, name: 'end_declined', input: {} }]);
    await run(taskId);
    expect(n).toBeLessThanOrEqual(2);
    expect((await cardState(taskId)).state).toMatchObject({ status: 'succeeded', declined: true });
    const [said] = await e.t.db.select().from(messages).where(eq(messages.clientId, `task-final:${taskId}`));
    expect((said!.body as { text: string }).text).toBe('하지 못했어요');
  });

  it('단계로 세지 않는 같은 호출이 이어지면 일찍 멈춘다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    let n = 0;
    handler = () => toolReply([{ id: `r${++n}`, name: 'report_progress', input: { done: 1 } }]);
    await run(taskId);
    expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'step_limit' });
    expect(n).toBeLessThan(10);
  });

  it('입력을 바꿔 가며 불러도 모델 호출 상한에서 멈춘다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    let n = 0;
    handler = () => toolReply([{ id: `m${++n}`, name: 'report_progress', input: { done: n } }]);
    await run(taskId, { maxModelCalls: 4 });
    expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'step_limit' });
    expect(n).toBeLessThanOrEqual(5);
  });

  it('이미 닫힌 작업은 다시 돌리지 않는다(상태 조건)', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    await e.t.db.update(tasks).set({ status: 'failed' }).where(eq(tasks.id, taskId));
    computer.opened.length = 0;
    await run(taskId);
    expect(computer.opened).toEqual([]);
  });

  it('모르는 도구·빈 답은 모델이 고치거나 실패로 닫힌다', async () => {
    const userId = await readyUser();
    const a = await seedTask(userId, [{ id: 'u1', name: 'rm_rf', input: {} }]);
    handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('알겠어요') : textReply(''));
    await run(a.taskId);
    expect(await taskRow(a.taskId)).toMatchObject({ status: 'succeeded' });
    expect(await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, a.taskId))).toMatchObject([{ tool: 'rm_rf' }]);
    const b = await seedTask(userId);
    handler = () => textReply('');
    await run(b.taskId);
    expect(await taskRow(b.taskId)).toMatchObject({ status: 'failed', errorCode: 'error' });
  });

  it('파일을 쓰려다 하나도 못 쓰고 끝나면 완료가 아니라 file_not_saved 로 닫고, 단계 줄도 「쓰지 못했어요」(F1)', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    const write = { id: 'w1', name: 'file_write', input: { path: '공휴일.md' } };
    computer.outcome = (tool, input) =>
      tool === 'file_write' ? { ok: false, label: '공휴일.md 파일을 쓰지 못했어요', text: 'content 는 문자열이어야 한다' } : { ok: true, label: `${tool} 했어요`, text: `결과 ${JSON.stringify(input)}` };
    try {
      handler = (p) => (p.json.includes('"w1"') ? textReply('문서를 저장하지 못했어요') : toolReply([write]));
      await run(taskId);
      expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'file_not_saved' });
      expect((await cardState(taskId)).state).toMatchObject({ status: 'failed', currentLabel: '공휴일.md 파일을 쓰지 못했어요' });
      // 모델이 이미 사정을 말했으니 고정 실패 문구는 겹쳐 붙이지 않는다(S13). 카드의 「실패」로 충분하다.
      const said = await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq);
      expect(said.filter((m) => m.role === 'pickle' && m.kind === 'text').map((m) => (m.body as { text?: string }).text)).toEqual(['문서를 저장하지 못했어요']);
    } finally {
      computer.outcome = (tool, input) => ({ ok: true, label: `${tool} 했어요`, text: `결과 ${JSON.stringify(input)}` });
    }
  });

  it('파일 시도도 없이 마지막 도구가 실패한 채 말로만 끝나면 완료가 아니라 no_result 로 닫는다(F1′)', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    computer.outcome = (tool) => ({ ok: false, label: '페이지를 열지 못했어요', text: `${tool}: ERR_NAME_NOT_RESOLVED` });
    try {
      handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('페이지를 열지 못해서 문서를 쓰지 않았어요') : textReply(''));
      await run(taskId);
      expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'no_result' });
      expect((await cardState(taskId)).state).toMatchObject({ status: 'failed' });
    } finally {
      computer.outcome = (tool, input) => ({ ok: true, label: `${tool} 했어요`, text: `결과 ${JSON.stringify(input)}` });
    }
  });

  it('작업의 답 언어는 뒤에 온 말이 아니라 맡긴 말을 따른다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    const say = async (text: string) => (await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: text })).message;
    const asked = await say('Compare desk lamps under 30,000 won');
    await e.t.db.update(tasks).set({ messageId: asked.id }).where(eq(tasks.id, taskId));
    await say('고마워');
    let english = false;
    handler = (p) => ((english ||= p.json.includes('Reply in English only')), textReply('Done'));
    await run(taskId);
    expect(english).toBe(true);
  });

  it('페이지를 읽어 답까지 낸 뒤 마지막 도구만 실패하면 「실패」가 아니라 일부만이다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    computer.outcome = (tool) => (tool === 'browser_open' ? { ok: false, label: '페이지를 열지 못했어요', text: 'ERR_NAME_NOT_RESOLVED' } : { ok: true, label: `${tool} 했어요`, text: '가격 비교 — http://shop.invalid\n스탠드 2만 원' });
    try {
      handler = (p) => (p.json.includes('"o1"') ? textReply('2만 원짜리가 가장 쌌어요') : p.json.includes('"r1"') ? toolReply([{ id: 'o1', name: 'browser_open', input: { url: 'http://x.invalid' } }]) : toolReply([{ id: 'r1', name: 'browser_read', input: {} }]));
      await run(taskId);
      expect((await taskRow(taskId)).status).not.toBe('failed');
      expect((await cardState(taskId)).state).not.toMatchObject({ status: 'failed' });
    } finally {
      computer.outcome = (tool, input) => ({ ok: true, label: `${tool} 했어요`, text: `결과 ${JSON.stringify(input)}` });
    }
  });

  it('문서를 쓴 뒤 마지막 도구가 실패하고 말로만 끝나면 완료가 아니다(S17)', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    computer.outcome = (tool, input) => (tool === 'browser_open' ? { ok: false, label: '페이지를 열지 못했어요', text: 'ERR_NAME_NOT_RESOLVED' } : { ok: true, label: `${tool} 했어요`, text: `결과 ${JSON.stringify(input)}` });
    try {
      handler = (p) =>
        p.json.includes('"o1"') ? textReply('페이지는 열지 못했어요') : p.json.includes('"w1"') ? toolReply([{ id: 'o1', name: 'browser_open', input: { url: 'http://x.invalid' } }]) : toolReply([{ id: 'w1', name: 'file_write', input: { path: '링크_메모.md', content: '조사 시작' } }]);
      await run(taskId);
      expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'no_result' });
      expect((await cardState(taskId)).state).toMatchObject({ status: 'failed' });
    } finally {
      computer.outcome = (tool, input) => ({ ok: true, label: `${tool} 했어요`, text: `결과 ${JSON.stringify(input)}` });
    }
  });

  it('중간에 도구가 한 번 실패해도 뒤 단계가 성공했으면 답만으로 완료다(F1′ 경계)', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    let n = 0;
    computer.outcome = (tool) => (n++ === 0 ? { ok: false, label: '페이지를 열지 못했어요', text: 'x' } : { ok: true, label: `${tool} 했어요`, text: 'ok' });
    try {
      handler = (p) => (p.json.includes('"r2"') ? textReply('다른 곳에서 찾았어요') : toolReply([{ id: 'r2', name: 'browser_read', input: {} }]));
      await run(taskId);
      expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    } finally {
      computer.outcome = (tool, input) => ({ ok: true, label: `${tool} 했어요`, text: `결과 ${JSON.stringify(input)}` });
    }
  });

  it('잘린 응답에 호출이 여럿이면 마지막(잘린 것)만 버리고 앞의 온전한 호출은 실행한다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    computer.runs.length = 0;
    handler = (p) =>
      p.json.includes('"m2"')
        ? textReply('나눠서 저장했어요')
        : truncatedToolReply([
            { id: 'm1', name: 'file_write', input: { path: '1부.md', content: '# 1부' } },
            { id: 'm2', name: 'file_write', input: { path: '2부.md' } },
          ]);
    await run(taskId);
    expect(computer.runs.filter((r) => r.taskId === taskId).map((r) => r.tool)).toEqual(['browser_open', 'file_write']);
    expect(computer.runs.find((r) => r.taskId === taskId && r.tool === 'file_write')!.input).toMatchObject({ path: '1부.md' });
    expect(scripted.seen.at(-1)!.json).toContain('append: true');
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
  });

  it('작업이 실패한 뒤의 차례는 이력에서 그 작업의 실패를 본다 — 「안녕」이 맡기지 않은 일을 다시 시작하지 않게(F12)', async () => {
    // 같은 파일의 다른 시험이 남긴 배경 작업이 공용 목 모델을 부를 수 있어, 이 시험은 자기 목 모델을 쓴다.
    let reply: (p: Prompt) => unknown = () => new Error('모델 오류');
    const own = scriptedRouter((p) => reply(p), '📅 2027년 공휴일 정리');
    const userId = await readyUser();
    await userSays(userId, '2027년 공휴일 정리해줘', 'c1');
    const { taskId } = await seedTask(userId);
    const err = console.error;
    console.error = () => {};
    try {
      await runTask({ db: e.t.db, redis: e.redis, router: own.router, computer }, taskId);
    } finally {
      console.error = err;
    }
    expect(await taskRow(taskId)).toMatchObject({ status: 'failed' });
    reply = () => textReply('안녕하세요!');
    const hello = await userSays(userId, '안녕', 'c2');
    await createTurnRunner(own.router, { computerQueue: e.queues.computerQueue })({ db: e.t.db, redis: e.redis }, userId, hello.id);
    const prompt = own.seen.at(-1)!;
    expect(prompt.roles).toEqual(['user', 'assistant', 'user']);
    expect(prompt.json).toContain('[기록] 작업 「');
    expect(prompt.json).toContain('— 실패');
    expect(prompt.json).toContain('[기록] 작업이 끝나지 못했다');
    expect(prompt.system).toContain('다시 부탁하기 전에는 다시 시작하지 않습니다');
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, userId))).toHaveLength(1);
  });

  it('출력 상한에 걸려 잘린 도구 호출은 실행하지 않고, 나눠 쓰라고 모델에 돌려준다(F1)', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    computer.runs.length = 0;
    handler = (p) =>
      p.json.includes('"t2"') ? textReply('나눠서 저장했어요') : p.json.includes('"t1"') ? toolReply([{ id: 't2', name: 'file_write', input: { path: '1부.md', content: '# 1부' } }]) : truncatedToolReply([{ id: 't1', name: 'file_write', input: { path: '긴문서.md' } }]);
    await run(taskId);
    expect(scripted.seen.at(-2)!.json).toContain('출력 길이 한도에 걸려');
    expect(computer.runs.filter((r) => r.taskId === taskId).map((r) => r.tool)).toEqual(['browser_open', 'file_write']);
    const steps = await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(taskSteps.seq);
    expect(steps.map((s) => s.label)).toEqual(['browser_open 했어요', '긴문서.md 파일을 쓰지 못했어요', 'file_write 했어요']);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    // 돌리는 동안 소식(heartbeat)이 남는다 — 시작 정리가 남의 작업을 닫지 않게 하는 근거.
    expect((await taskRow(taskId)).heartbeatAt).toBeInstanceOf(Date);
  });
});

describe('완료 번호와 하지 못한 일(#269)', () => {
  const click = { id: 'k1', name: 'browser_click', input: { ref: 'e1' } };

  it('완료 화면의 번호를 완료 글·카드에 남기고, 다음 대화의 한 일 목록에 싣는다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId, [click]);
    computer.outcome = () => ({ ok: true, label: '페이지의 버튼을 눌렀어요', text: '눌렀다', receipts: ['주문 번호 P-1A2B3C4D'] });
    try {
      handler = () => textReply('주문했어요.');
      await run(taskId);
    } finally {
      computer.outcome = (tool, input) => ({ ok: true, label: `${tool} 했어요`, text: `결과 ${JSON.stringify(input)}` });
    }
    expect((await cardState(taskId)).state).toMatchObject({ receipts: ['주문 번호 P-1A2B3C4D'] });
    const [said] = await e.t.db.select().from(messages).where(eq(messages.clientId, `task-final:${taskId}`));
    expect((said!.body as { text: string }).text).toBe('주문했어요.\n\n주문 번호 P-1A2B3C4D');
    expect((await doneWork(e.t.db, userId)).lines.join('\n')).toContain('주문 번호 P-1A2B3C4D');
  });

  it('허락 답도 바꾼 말도 없이 하지 않고 끝나면 「그만뒀어요」가 아니라 「하지 못했어요」', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    handler = (p) => (p.json.includes('"d1"') ? textReply('홍차는 이 가게에 없어요.') : toolReply([{ id: 'd1', name: 'end_declined', input: {} }]));
    await run(taskId);
    expect((await cardState(taskId)).state).toMatchObject({ status: 'succeeded', declined: true, unable: true });
    expect((await doneWork(e.t.db, userId)).lines.join('\n')).toContain('하지 못했어요(하지 않음)');
  });

  it('`report_progress` 는 카드에 구간을 적고 단계 줄은 남기지 않으며, 2~5 밖은 받지 않는다(명세 20 §4)', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId, [{ id: 'p1', name: 'report_progress', input: { plan: ['찾기', '담기', '주문'] } }]);
    let guided = false;
    handler = (p) => {
      guided ||= p.json.includes('진행 단계(report_progress)');
      if (p.json.includes('"p3"')) return textReply('여기까지 했어요.');
      return toolReply([{ id: 'p2', name: 'report_progress', input: { done: 1, plan: [] } }, { id: 'p3', name: 'report_progress', input: { plan: ['a', 'b', 'c', 'd', 'e'] } }]);
    };
    await run(taskId);
    expect((await cardState(taskId)).state).toMatchObject({ plan: { segments: [33, 33, 34], done: 1 }, steps: [] });
    expect(guided).toBe(true);
  });

  it('단계를 나눠 놓고 done 없이 도구를 부르면 한 번만 일러 준다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId, [{ id: 'p1', name: 'report_progress', input: { plan: ['찾기', '담기'] } }]);
    const noted: boolean[] = [];
    handler = (p) => {
      // 안내는 그 호출에만 붙고 이력에 남지 않는다.
      noted.push(p.json.includes('끝난 단계가 있으면'));
      return noted.length > 6 ? textReply('여기까지 했어요.') : toolReply([{ id: `b${noted.length}`, name: 'browser_read', input: {} }]);
    };
    await run(taskId);
    expect(noted).toEqual([false, false, false, false, true, false, false]);
  });
});

describe('끝내지 못한 일', () => {
  const answered = async (text: string, calls: Parameters<typeof seed>[2] = []) => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId, calls);
    handler = () => textReply(text);
    await run(taskId);
    return { userId, row: await taskRow(taskId), card: (await cardState(taskId)).state };
  };

  it('날짜 줄에 대답하거나 다음 할 일만 묻는 답은 다시 묻고, 또 그러면 「하지 못했어요」', async () => {
    const chatter = 'Thanks, I have today’s date. What would you like me to do next?';
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    let calls = 0;
    handler = () => textReply(++calls === 1 ? chatter : '값은 19,000원이에요.');
    await run(taskId);
    expect((await taskRow(taskId)).errorCode).toBeNull();
    expect(calls).toBe(2);

    const again = await answered(chatter);
    expect(again.card).toMatchObject({ status: 'succeeded', declined: true, unable: true });
    expect(again.row).toMatchObject({ errorCode: 'unable' });
  });

  it('답이 끝내지 못했다고 하면 문서가 없으면 「하지 못했어요」, 있으면 「일부만 끝냈어요」', async () => {
    const none = await answered('조사가 아직 끝나지 않았어요. 조금 더 걸려요.');
    expect(none.card).toMatchObject({ status: 'succeeded', declined: true, unable: true });
    expect(none.row).toMatchObject({ status: 'succeeded', errorCode: 'unable' });

    const some = await answered('두 곳은 적었지만 비교는 아직 끝내지 못했어요.\n작업은 다 마치지 못했어요.', [{ id: 'w1', name: 'file_write', input: { path: '요약.md', content: '두 곳' } }]);
    expect(some.card).toMatchObject({ status: 'succeeded', declined: true, declinedText: '일부만 끝냈어요' });
    expect(some.card).not.toHaveProperty('unable');
    expect(some.row.errorCode).toBe('partial');
    expect((await doneWork(e.t.db, some.userId)).lines.join('\n')).toContain('일부만 끝냈어요');

    // 남의 일이 안 끝났다는 말은 끝낸 일이다.
    expect((await answered('배송은 아직 끝나지 않았어요. 내일 도착한대요.')).row.errorCode).toBeNull();
  });
});

describe('자율 수준', () => {
  it('작업 중에 바뀌면 다음 모델 호출의 시스템 프롬프트부터 반영된다', async () => {
    const userId = await readyUser();
    await e.t.db.insert(pickles).values({ userId, name: '피클이', autonomy: 'ask_when_needed' }).onConflictDoUpdate({ target: pickles.userId, set: { autonomy: 'ask_when_needed' } });
    const { taskId } = await seedTask(userId);
    const systems: string[] = [];
    handler = async (prompt) => {
      systems.push(prompt.system);
      if (systems.length > 1) return textReply('끝');
      await e.t.db.update(pickles).set({ autonomy: 'ask_always' }).where(eq(pickles.userId, userId));
      return toolReply([SEARCH]);
    };
    await run(taskId);
    expect(systems[0]).toContain('(ask_when_needed)');
    expect(systems[1]).toContain('(ask_always)');
  });

  it('화면에서 막혀 `unable` 로 끝낸 작업은 마지막 도구가 실패여도 「하지 못했어요」(#337)', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(userId);
    const realOutcome = computer.outcome;
    computer.outcome = () => ({ ok: false, label: '누르지 못했어요', text: '못 눌렀다' });
    handler = (p) => (p.json.includes('「하지 못했어요」로 남긴다') ? textReply('필요한 것을 찾지 못해 멈췄어요.') : toolReply([{ id: 'd1', name: 'end_declined', input: { unable: true } }]));
    try {
      await run(taskId);
    } finally {
      computer.outcome = realOutcome;
    }
    expect((await cardState(taskId)).state).toMatchObject({ status: 'succeeded', declined: true, unable: true });
  });
});
