/** 도는 작업의 취소·변경(둘째 조각 명세 §4, #246). */
import { eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cards, messages, permissionRequests, tasks, users } from '@pickle/db';
import { clearPending, markPending, postMessage, type PermissionCardState, type TaskCardState } from '@pickle/events';
import type { ModelRouter } from '@pickle/agent';
import { TURN_FAILED_TEXT } from '@pickle/agent';
import { interruptTask, sealTask } from '@pickle/core/task/interrupt.js';
import { runTask } from '../../src/run/task.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { deferred, FakeComputer, SEARCH, seedTask, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let computer: FakeComputer;
/** 대화 차례의 모델. 카드 도구를 부르거나 말한다. */
let chat: (prompt: string) => unknown;
/** 작업의 모델. */
let main: (prompt: string, n: number) => unknown;
let calls: string[] = [];
let chatSaw: string[] = [];
/** 가벼운 모델(제목)이 받은 입력. */
let titleSaw: string[] = [];

const router: ModelRouter = {
  model: (role) =>
    role === 'main'
      ? new MockLanguageModelV4({
          doGenerate: async (o) => {
            const prompt = JSON.stringify(o.prompt);
            // 대화 차례만 설정 도구를 받는다.
            if ((o.tools ?? []).some((t) => t.name === 'set_autonomy_level')) {
              chatSaw.push(prompt);
              return (await chat(prompt)) as never;
            }
            calls.push(prompt);
            return (await main(prompt, calls.length)) as never;
          },
        })
      : new MockLanguageModelV4({
          doGenerate: async (o) => {
            titleSaw.push(JSON.stringify(o.prompt));
            return textReply('제목') as never;
          },
        }),
};

const CLICK = { id: 'c2', name: 'browser_click', input: { ref: 'e1' } };
const ASK = { id: 'p1', name: 'ask_permission', input: { emoji: '🛒', title: '차 주문', rows: [{ label: '수량', value: '1' }], options: [{ label: '주문하기' }, { label: '그만두기', declines: true }] } };
const card = (name: string, input: Record<string, unknown>) => toolReply([{ id: `card-${chatSaw.length}`, name, input }]);
const cancels = (quote: string, ...ids: string[]) => () => card('cancel_work', ids.length > 0 ? { ids, quote } : { all: true, quote });
const changes = (quote: string, id: string) => () => card('change_work', { id, instruction: quote, quote });
const says = (text: string) => () => textReply(text);

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});
beforeEach(() => {
  computer = new FakeComputer();
  calls = [];
  chatSaw = [];
  titleSaw = [];
  chat = says('네.');
  main = () => textReply('다 했어요.');
});

const readyUser = async () => {
  const id = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, id));
  return id;
};
const run = (taskId: string) => runTask({ db: e.t.db, redis: e.redis, router, computer, permission: { holdSeconds: 0 } }, taskId);
/** 도구 실행을 붙잡는다. `started` 는 도구가 시작하면 풀린다. */
function gate(taskId: string) {
  const started = deferred();
  const release = deferred();
  computer.gates.set(taskId, {
    get promise() {
      started.resolve();
      return release.promise;
    },
    resolve: release.resolve,
  });
  return { started: started.promise, release: () => release.resolve() };
}
async function say(userId: string, text: string) {
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `say-${text}` });
  return message.id;
}
const turn = (userId: string, messageId: string) => createTurnRunner(router)({ db: e.t.db, redis: e.redis }, userId, messageId);
const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const requestsOf = (id: string) => e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, id));
const taskCard = async (id: string) => (await e.t.db.select().from(cards).where(eq(cards.taskId, id))).find((c) => !c.requestId)!.state as TaskCardState & { declined?: boolean };
const pickleTexts = async (userId: string) =>
  (await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq)).filter((m) => m.role === 'pickle' && m.kind === 'text').map((m) => (m.body as { text: string }).text);
const tell = (userId: string, taskId: string, kind: 'cancel' | 'change', text: string) => interruptTask({ db: e.t.db, redis: e.redis }, { userId, taskId, kind, text });

describe('도는 작업에 온 말', () => {
  it('그만두라면 실행 중인 도구까지만 하고 카드 없이 끝내며 컴퓨터를 내린다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(e, userId);
    const g = gate(taskId);
    main = () => toolReply([ASK]);
    const job = run(taskId);
    await g.started;

    chat = cancels('됐어', taskId);
    const messageId = await say(userId, '아니 됐어');
    await turn(userId, messageId);
    expect(chatSaw[0]).toContain(`[id ${taskId}]`);
    const [said] = await e.t.db.select().from(messages).where(eq(messages.id, messageId));
    expect(said!.body).toMatchObject({ answered: { taskId } });
    g.release();
    await job;

    expect(calls).toHaveLength(0);
    expect(await requestsOf(taskId)).toHaveLength(0);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', interrupt: null });
    expect(await taskCard(taskId)).toMatchObject({ status: 'succeeded', declined: true });
    expect(computer.closed).toEqual([taskId]);
    expect(await pickleTexts(userId)).toEqual(['「맛집 조사」 일은 그만뒀어요. 사이트에서 누르거나 입력한 것은 없어요.']);
  });

  it('바꾸라면 그 말을 작업에 넘기고 바뀐 내용의 카드 하나만 뜬다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(e, userId);
    const g = gate(taskId);
    main = () => toolReply([ASK]);
    const job = run(taskId);
    await g.started;
    chat = changes('아니 차로 해 줘', taskId);
    await turn(userId, await say(userId, '아니 차로 해 줘'));
    g.release();
    await job;

    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('바꿔 말함');
    expect(calls[0]).toContain('아니 차로 해 줘');
    const requests = await requestsOf(taskId);
    expect(requests.map((r) => r.status)).toEqual(['open']);
    expect((await e.t.db.select().from(cards).where(eq(cards.requestId, requests[0]!.id)))[0]!.state as PermissionCardState).toMatchObject({ title: '차 주문' });
    // 작업 제목은 새로 뜬 카드의 일을 말한다.
    expect((await taskRow(taskId)).title).toBe('🛒 차 주문');
    expect((await taskCard(taskId)).title).toBe('🛒 차 주문');
  });

  it.each([
    ['끝난 뒤', true],
    ['아직 멈추는 중', false],
  ])('그만둔 작업의 말은 다음 작업의 제목 재료에 없다(%s)', async (_name, finished) => {
    const userId = await readyUser();
    const { taskId } = await seedTask(e, userId);
    if (!finished) await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, taskId));
    chat = cancels('됐어', taskId);
    await turn(userId, await say(userId, '귤은 됐어'));
    chat = () => toolReply([SEARCH]);
    const computerQueue = { enqueue: async () => {} };
    await createTurnRunner(router, { computerQueue })({ db: e.t.db, redis: e.redis }, userId, await say(userId, '부산 숙소 찾아줘'));
    expect(titleSaw.at(-1)).toContain('부산 숙소');
    expect(titleSaw.at(-1)).not.toContain('귤은 됐어');
  });

  it('카드를 띄우려는 순간에 온 그만두라는 말은 카드를 만들지 않는다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(e, userId);
    main = async () => (await tell(userId, taskId, 'cancel', '하지 마'), toolReply([ASK]));
    await run(taskId);
    expect(await requestsOf(taskId)).toHaveLength(0);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
  });

  it('마지막 답을 만드는 사이에 온 바꾸는 말은 그 답을 버리고 다시 한다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(e, userId);
    main = async (_p, n) => (n === 1 ? (await tell(userId, taskId, 'change', '부산으로'), textReply('서울 답')) : textReply('부산 답'));
    await run(taskId);
    expect(await pickleTexts(userId)).toEqual(['부산 답']);
    expect(calls[1]).toContain('부산으로');
  });

  it.each([
    ['됐으면 됐다고 말하고 카드는 완료로 남는다', () => textReply('주문은 이미 들어갔어요.'), undefined],
    ['안 됐으면 그만둔 카드가 된다', (_p: string, n: number) => (n === 1 ? toolReply([{ id: 'd', name: 'end_declined', input: {} }]) : textReply('장바구니까지만 담고 멈췄어요.')), true],
  ])('이미 누른 뒤에 그만두라면 한 것을 말한다: %s', async (_name, reply, declined) => {
    const userId = await readyUser();
    const { taskId } = await seedTask(e, userId, [CLICK]);
    const g = gate(taskId);
    main = reply;
    const job = run(taskId);
    await g.started;
    await tell(userId, taskId, 'cancel', '그만');
    g.release();
    await job;
    expect(calls[0]).toContain('그만두라고 했다');
    expect((await taskCard(taskId)).declined).toBe(declined);
    expect(await pickleTexts(userId)).toHaveLength(1);
    expect(await requestsOf(taskId)).toHaveLength(0);
  });

  it('새 말의 첫 응답을 기다리는 동안에는 누르지 않는다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(e, userId, [CLICK]);
    await markPending(e.redis, 'judging', userId, 'm1', 20_000);
    const opened = deferred();
    computer.onChange = () => opened.resolve();
    const job = run(taskId);
    await opened.promise;
    await tell(userId, taskId, 'cancel', '그만');
    await clearPending(e.redis, 'judging', userId, 'm1');
    await job;
    expect(computer.runs).toHaveLength(0);
  });

  it('아직 시작하지 않은 작업은 그 자리에서 끝낸다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(e, userId);
    expect(await tell(userId, taskId, 'cancel', '그만')).toBe(true);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    await run(taskId);
    expect(computer.opened).toHaveLength(0);
    expect(await pickleTexts(userId)).toHaveLength(1);
  });

  it('말을 처리하는 사이 뜬 카드는 닫고 그만둔다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(e, userId);
    main = () => toolReply([ASK]);
    await run(taskId);
    expect(await tell(userId, taskId, 'cancel', '아니 됐어')).toBe(true);
    const [request] = await requestsOf(taskId);
    expect(request).toMatchObject({ status: 'answered', answeredBy: 'chat', optionId: null });
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect(await taskCard(taskId)).toMatchObject({ declined: true });
  });

  it('마지막 답을 내는 중이거나 끝난 작업에는 닿지 않는다', async () => {
    const userId = await readyUser();
    const { taskId } = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, taskId));
    expect(await sealTask(e.t.db, taskId)).toBe(true);
    expect(await tell(userId, taskId, 'cancel', '그만')).toBe(false);
  });

  it('작업이 둘이면 이름을 부른 것만 그만두고, 가리키지 않는 말은 아무것도 건드리지 않는다', async () => {
    const userId = await readyUser();
    const a = await seedTask(e, userId);
    const b = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ title: '숙소 예약' }).where(eq(tasks.id, b.taskId));
    chat = says('어느 일 말씀이세요?');
    await turn(userId, await say(userId, '그거 말고'));
    expect((await taskRow(a.taskId)).status).toBe('queued');
    expect(chatSaw[0]).toContain(`[id ${a.taskId}]`);

    let n = 0;
    chat = () => (n++ === 0 ? cancels('그만둬', a.taskId)() : textReply('어느 것인가요?'));
    await turn(userId, await say(userId, '숙소는 그만둬'));
    expect((await taskRow(a.taskId)).status).toBe('queued');

    chat = cancels('그만둬', b.taskId);
    await turn(userId, await say(userId, '숙소 예약 그만둬'));
    expect((await taskRow(a.taskId)).status).toBe('queued');
    expect((await taskRow(b.taskId)).status).toBe('succeeded');
  });

  /** 실제 저장 순서(#268): 사용자 말 → 이어 보낸 말 → 앞 말의 작업 카드. */
  async function followUp(userId: string, text: string) {
    const first = await say(userId, '쿠키 세트 주문해 줘');
    const next = await say(userId, text);
    const { taskId } = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ messageId: first }).where(eq(tasks.id, taskId));
    return { taskId, next };
  }

  it.each([
    ['그 주문은 빼 줘', 'cancel'],
    ['녹차로 바꿔 줘', 'change'],
  ])('작업 카드가 뒤에 저장돼도 이어 보낸 「%s」가 작업에 닿는다', async (text, kind) => {
    const userId = await readyUser();
    const { taskId, next } = await followUp(userId, text);
    // 말이 실제로 모델에 들어갔을 때만 그 도구를 부른다.
    chat = (p) => (p.includes(text) ? (kind === 'cancel' ? cancels(text, taskId) : changes(text, taskId))() : textReply('네.'));
    await turn(userId, next);
    expect(chatSaw[0]).toContain(text);
    const [said] = await e.t.db.select().from(messages).where(eq(messages.id, next));
    expect(said!.body).toMatchObject({ answered: { taskId } });
    expect(await pickleTexts(userId)).not.toContain(TURN_FAILED_TEXT);
  });

  it('카드가 뜬 뒤 저장 순서가 밀린 「다 그만둬」도 그 카드를 닫는다', async () => {
    const userId = await readyUser();
    const { taskId, next } = await followUp(userId, '다 그만둬');
    main = () => toolReply([ASK]);
    await run(taskId);
    chat = cancels('다 그만둬');
    await turn(userId, next);
    // 카드 한 장의 그만두기는 버튼 거절과 같은 길이다: 작업은 재개 job 이 마무리한다.
    expect((await requestsOf(taskId)).map((r) => r.status)).toEqual(['answered']);
    expect((await e.t.db.select().from(cards).where(eq(cards.taskId, taskId))).find((c) => c.requestId)!.state).toMatchObject({ declined: true });
    expect(await pickleTexts(userId)).not.toContain(TURN_FAILED_TEXT);
  });

  it('「고마워」에는 답하고, 뒤에 저장된 카드는 모델 이력에서 빠지지 않는다', async () => {
    const userId = await readyUser();
    const { next } = await followUp(userId, '고마워');
    chat = says('천만에요.');
    await turn(userId, next);
    expect(chatSaw[0]!.indexOf('[기록] 작업')).toBeGreaterThan(-1);
    expect(chatSaw[0]!.indexOf('[기록] 작업')).toBeLessThan(chatSaw[0]!.lastIndexOf('고마워'));
    expect(await pickleTexts(userId)).toEqual(['천만에요.']);
  });

  it('「다 그만둬」는 모두 그만두고, 답하기 전에 이어 보낸 말은 함께 본다', async () => {
    const userId = await readyUser();
    const a = await seedTask(e, userId);
    const b = await seedTask(e, userId, [SEARCH]);
    let n = 0;
    chat = () => (n++ === 0 ? card('cancel_work', { all: true, quote: '다 그만둬', other_request: true }) : textReply('맑아요.'));
    const first = await say(userId, '다 그만둬');
    const second = await say(userId, '내일 날씨 알려줘');
    await turn(userId, first);
    await turn(userId, second);
    expect(chatSaw).toHaveLength(2);
    expect(chatSaw[0]).toContain('다 그만둬');
    expect((await taskRow(a.taskId)).status).toBe('succeeded');
    expect((await taskRow(b.taskId)).status).toBe('succeeded');
  });
});
