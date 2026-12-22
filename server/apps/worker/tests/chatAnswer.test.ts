import { eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, messages, permissionRequests, tasks, users } from '@pickle/db';
import { markPending, permissionChannel, postMessage, type PermissionCardState, type TaskCardState } from '@pickle/events';
import { JUDGE_EXAMPLES, type ModelRouter } from '@pickle/agent';
import { askPermission, DEFAULT_PERMISSION_LIMITS } from '../src/permission.js';
import { listRules } from '../src/settings.js';
import { transitionTask } from '../src/taskState.js';
import { createTurnRunner } from '../src/turn.js';
import { seedTask, textReply, toolReply } from './computerHelpers.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';

let e: Env;
/** 가벼운 모델의 판정. */
let judge: (requestId: string) => Promise<unknown>;
let judged = 0;
/** 답을 확정한 뒤의 `set_*` 호출. */
let extra: (tools: string[]) => unknown = () => textReply('');
const systems: string[] = [];
/** 판정 말고 가벼운 모델(제목·설정)이 받은 입력. */
const lightSaw: string[] = [];

const verdict = (requestId: string | null, optionId: string | null = null, kind = requestId ? 'answer' : 'other') => toolReply([{ id: 'j', name: 'judge', input: { kind, requestId, optionId } }]);
/** 일반 대화 차례의 주 모델. */
let chat: (tools: string[], prompt: string) => unknown = () => textReply('일반 답');

const main = new MockLanguageModelV4({
  doGenerate: async (o) => {
    systems.push(String((o.prompt as Array<{ content: unknown }>)[0]!.content));
    return chat((o.tools ?? []).map((t) => t.name), JSON.stringify(o.prompt)) as never;
  },
});
const light = new MockLanguageModelV4({
  doGenerate: async (o) => {
    const names = (o.tools ?? []).map((t) => t.name);
    if (!names.includes('judge')) {
      lightSaw.push(JSON.stringify(o.prompt));
      return extra(names) as never;
    }
    judged += 1;
    const id = /requestId=([0-9a-f-]{36})/.exec(JSON.stringify(o.prompt))![1]!;
    const hang = new Promise((_, reject) => o.abortSignal?.addEventListener('abort', () => reject(o.abortSignal!.reason), { once: true }));
    return (await Promise.race([judge(id), hang])) as never;
  },
});
const router: ModelRouter = { model: (role) => (role === 'main' ? main : light) };

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

/** 허락 대기 중인 작업이 있는 사용자가 채팅으로 말한다. */
async function waitingUserSays(text: string, alsoWaiting?: string) {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  const { taskId, requestId } = await askedTask(userId, '귤 주문');
  const other = alsoWaiting ? await askedTask(userId, alsoWaiting) : undefined;
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: 'say' });
  return { userId, taskId, requestId, other, messageId: message.id };
}

/** 허락 카드를 띄우고 멈춘 작업 하나. */
async function askedTask(userId: string, title: string) {
  const { taskId, cardId } = await seedTask(e, userId);
  await transitionTask(e.t.db, taskId, 'provisioning');
  await transitionTask(e.t.db, taskId, 'running');
  const asked = await askPermission({ db: e.t.db, redis: e.redis }, DEFAULT_PERMISSION_LIMITS, {
    userId,
    taskId,
    taskCardId: cardId,
    callId: 'p1',
    input: { emoji: '🛒', title, rows: [{ label: '수량', value: '1' }], options: [{ label: '주문하기' }, { label: '그만두기', declines: true }] },
    resume: { messages: [], state: { seq: 1, resultFiles: [], flags: { fileWriteTried: false, fileWritten: false, lastToolOk: true }, stepCount: 1 } },
    now: new Date(),
  });
  if ('error' in asked) throw new Error(asked.error);
  return { taskId, requestId: asked.requestId };
}
const turn = (w: { userId: string; messageId: string }, classifyTimeoutMs?: number) => createTurnRunner(router, { classifyTimeoutMs })({ db: e.t.db, redis: e.redis }, w.userId, w.messageId);
const request = async (id: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, id)))[0]!;
const bubbles = async (userId: string) => (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((m) => m.kind === 'text');

describe('채팅으로 한 허락 답', () => {
  it('답으로 판정하면 버튼처럼 확정해 기다리는 job 을 깨우고, 답 말풍선 없이 끝난다. 같은 말이 다시 돌아도 그대로다', async () => {
    const long = `응 해줘 ${'좋아 '.repeat(100)}`;
    const w = await waitingUserSays(long);
    judge = async (id) => verdict(id, 'o1');
    const sub = e.redis.duplicate();
    const woke = new Promise<void>((r) => sub.on('message', () => r()));
    await sub.subscribe(permissionChannel(w.taskId));
    await turn(w);
    await woke;
    sub.disconnect();

    const r = await request(w.requestId);
    expect(r).toMatchObject({ status: 'answered', answeredBy: 'chat', optionId: 'o1' });
    expect([...r.answerText!]).toHaveLength(200);
    const all = await e.t.db.select().from(cards).where(eq(cards.taskId, w.taskId));
    expect(all.find((c) => c.requestId)!.state as PermissionCardState).toMatchObject({ status: 'answered', answeredBy: 'chat', answerText: r.answerText });
    expect((all.find((c) => !c.requestId)!.state as TaskCardState).currentLabel).toBe('답을 받았어요');
    const said = await bubbles(w.userId);
    expect(said).toHaveLength(1);
    expect((said[0]!.body as { text: string }).text).toBe(long);

    const before = judged;
    await turn(w);
    expect(judged).toBe(before);
    expect(await bubbles(w.userId)).toHaveLength(1);
  });

  it.each([
    ['거절 선택지와 뜻이 같은 말', () => ({ optionId: 'o2' })],
    ['어느 선택지도 아닌 거절', () => ({ optionId: null, declines: true })],
  ])('%s은 카드에 declined 를 남긴다', async (_name, judgement) => {
    const w = await waitingUserSays('아니 됐어');
    judge = async (id) => toolReply([{ id: 'j', name: 'judge', input: { kind: 'answer', requestId: id, ...judgement() } }]);
    await turn(w);
    const [card] = await e.t.db.select().from(cards).where(eq(cards.requestId, w.requestId));
    expect(card!.state).toMatchObject({ status: 'answered', declined: true });
    expect((card!.state as PermissionCardState).options).toEqual([{ id: 'o1', label: '주문하기' }, { id: 'o2', label: '그만두기' }]);
  });

  it('확정하면 컨테이너를 내린 작업을 이을 재개 job 을 넣는다', async () => {
    const w = await waitingUserSays('응 해줘');
    judge = async (id) => verdict(id, 'o1');
    const resumed: unknown[][] = [];
    const computerQueue = { enqueue: async () => {}, enqueueResume: async (...a: unknown[]) => void resumed.push(a) };
    await createTurnRunner(router, { computerQueue })({ db: e.t.db, redis: e.redis }, w.userId, w.messageId);
    expect(resumed).toEqual([[w.taskId, w.userId, w.requestId]]);
  });

  it.each([
    ['답이 아님', async () => verdict(null)],
    ['상관없는 말이라면서 requestId 를 준 판정', async (id: string) => verdict(id, null, 'other')],
    ['남의 requestId', async () => verdict('00000000-0000-0000-0000-000000000000', 'o1')],
    ['판정 도구를 부르지 않음', async () => textReply('모르겠다')],
    ['판정 오류', async () => Promise.reject(new Error('boom'))],
    ['시간 초과', () => new Promise(() => {})],
  ])('%s: 일반 대화 차례로 가고 프롬프트에 기다리는 일이 실린다', async (_name, reply) => {
    const w = await waitingUserSays('오늘 날씨 어때');
    judge = reply;
    const err = console.error;
    console.error = () => {};
    try {
      await turn(w, 50);
    } finally {
      console.error = err;
    }
    expect((await request(w.requestId)).status).toBe('open');
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, w.taskId)))[0]!.status).toBe('awaiting_permission');
    expect((await bubbles(w.userId)).filter((m) => m.role === 'pickle').map((m) => (m.body as { text: string }).text)).toEqual(['일반 답']);
    expect(systems.at(-1)).toContain('허락을 기다리는 일:\n- [대기 1] 「맛집 조사」: 「귤 주문」 에 대한 답을 기다리는 중 (선택지: 「주문하기」 / 「그만두기」)');
  });

  it('기다리는 일은 카드 뒤의 첫 답까지만 새 일이고, 그다음부터는 「이미 알림」이다(#216)', async () => {
    const w = await waitingUserSays('오늘 날씨 어때');
    judge = async () => textReply('모르겠다');
    await turn(w);
    expect(systems.at(-1)).not.toContain('· 이미 알림\n');
    const { message } = await postMessage(e.t.db, e.redis, { userId: w.userId, role: 'user', kind: 'text', body: { text: '고마워' }, clientId: 'again' });
    await turn({ userId: w.userId, messageId: message.id });
    expect(systems.at(-1)).toContain('(선택지: 「주문하기」 / 「그만두기」) · 물을 때 자율 수준: 「매번 허락 받기」 · 이미 알림\n');
  });

  it('판정하는 사이에 버튼이 먼저 확정하면 채팅은 지고 일반 대화 차례로 간다', async () => {
    const w = await waitingUserSays('응');
    judge = async (id) => {
      await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: 'o2', answerText: '그만두기', answeredBy: 'button' }).where(eq(permissionRequests.id, id));
      return verdict(id, 'o1');
    };
    await turn(w);
    expect(await request(w.requestId)).toMatchObject({ answeredBy: 'button', optionId: 'o2' });
    expect((await bubbles(w.userId)).filter((m) => m.role === 'pickle')).toHaveLength(1);
    expect(systems.at(-1)).not.toContain('허락을 기다리는 일');
  });

  it('답에 규칙 말이 섞였으면 확정한 뒤 set_* 만 허용한 가벼운 호출이 한 번 돈다', async () => {
    const w = await waitingUserSays('응 해줘, 앞으로 이메일은 그냥 보내 줘');
    const tools: string[][] = [];
    judge = async (id) => verdict(id, 'o1');
    extra = (names) => (tools.push(names), toolReply([{ id: 'r', name: 'set_permission_rule', input: { op: 'add', text: '앞으로 이메일은 그냥 보내 줘', quote: '앞으로 이메일은 그냥 보내 줘', lasting: '앞으로' } }]));
    await turn(w);
    expect(tools).toEqual([['set_permission_rule', 'set_autonomy_level']]);
    expect(await listRules(e.t.db, w.userId)).toHaveLength(1);
    expect(await bubbles(w.userId)).toHaveLength(1);
  });

  it('바꾸는 말은 이전 카드를 닫고(선택지 없음) 같은 작업이 그 말을 받는다', async () => {
    const w = await waitingUserSays('3개로 바꿔서 해 줘');
    judge = async (id) => verdict(id, 'o1', 'change');
    await turn(w);
    expect(await request(w.requestId)).toMatchObject({ status: 'answered', answeredBy: 'chat', optionId: null, answerText: '3개로 바꿔서 해 줘' });
    const card = (await e.t.db.select().from(cards).where(eq(cards.taskId, w.taskId))).find((c) => c.requestId)!;
    expect(card.state).toMatchObject({ superseded: true });
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, w.userId))).toHaveLength(1);
  });

  const held = (userId: string) => e.redis.zcard(`pickle:pending:judging:${userId}`);
  /** 버튼으로 확정된 것처럼: 요청을 닫고 버튼 말풍선을 남긴다. */
  const tap = async (w: { userId: string; requestId: string }) => {
    await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: 'o1', answerText: '주문하기', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.id, w.requestId));
    await postMessage(e.t.db, e.redis, { userId: w.userId, role: 'user', kind: 'text', body: { text: '주문하기', permission: { requestId: w.requestId, optionId: 'o1' } }, clientId: `perm:${w.requestId}` });
  };

  it.each([
    ['답', 'answer'],
    ['바꾸는 말', 'change'],
    ['상관없는 말', 'other'],
  ])('%s: 차례가 끝나면 판정 중 표시를 치운다', async (_name, kind) => {
    const w = await waitingUserSays('하나 더');
    await markPending(e.redis, 'judging', w.userId, w.messageId, 60_000);
    judge = async (id) => verdict(kind === 'other' ? null : id, null, kind);
    await turn(w);
    expect(await held(w.userId)).toBe(0);
  });

  it('판정하는 사이 버튼이 확정됐으면 일반 답에 그 사실이 실린다', async () => {
    const w = await waitingUserSays('하나 더 있으면 좋겠는데');
    judge = async () => (await tap(w), verdict(null));
    await turn(w);
    expect(systems.at(-1)).toContain('- 「귤 주문」(수량=1) — 답: 「주문하기」');
    expect(systems.at(-1)).toContain('반영하지 못했다');
  });

  it('답을 만드는 사이에 버튼이 눌리면 그 답은 버리고 다시 만든다', async () => {
    const w = await waitingUserSays('하나 더 있으면 좋겠는데');
    judge = async () => verdict(null);
    let n = 0;
    chat = () => (n++ === 0 ? tap(w).then(() => textReply('바꿀까요?')) : textReply('이미 1개로 진행했어요'));
    await turn(w);
    chat = () => textReply('일반 답');
    expect((await bubbles(w.userId)).filter((m) => m.role === 'pickle').map((m) => (m.body as { text: string }).text)).toEqual(['이미 1개로 진행했어요']);
    expect(systems.at(-1)).toContain('반영하지 못했다');
  });

  it('말 묶음: 「따로」는 새 일, 합치자는 말은 바꾸는 말', () => {
    const kinds = Object.fromEntries(JUDGE_EXAMPLES.map((x) => [x.say, x.kind]));
    expect(kinds).toMatchObject({ '하나 더 추가해서 해 줘': 'change', '차도 같이 주문해 줘': 'change', '차도 2개 따로 주문해 줘': 'other' });
  });

  it('판정이 other 면 모델이 drop_waiting 을 불러도 카드가 남는다(#274)', async () => {
    const w = await waitingUserSays('차 1개만 주문해 줘');
    judge = async () => verdict(null);
    let n = 0;
    let offered: string[] = [];
    let second = '';
    chat = (names, prompt) => {
      if (n++ === 0) {
        offered = names;
        return toolReply([{ id: 'd', name: 'drop_waiting', input: { no: 1, quote: '차 1개만' } }]);
      }
      second = prompt;
      return textReply('차를 알아볼게요');
    };
    await turn(w);
    chat = () => textReply('일반 답');

    expect(offered).not.toContain('drop_waiting');
    expect((await request(w.requestId)).status).toBe('open');
    expect(second.match(/"type":"tool-result","toolCallId":"d"/g)).toHaveLength(1);
    expect(systems.at(-1)).toContain('물을 때 자율 수준: 「');
  });

  it('카드만 열려 있을 때 「다 그만둬」는 모두 닫는다(#285)', async () => {
    const w = await waitingUserSays('다 그만둬', '꽃 주문');
    judge = async () => toolReply([{ id: 'j', name: 'judge', input: { kind: 'cancel', requestId: 'all', optionId: null } }]);
    await turn(w);

    for (const id of [w.requestId, w.other!.requestId]) expect((await request(id)).status).toBe('answered');
  });

  it.each([
    ['이제 알아서 해도 돼', 'answer' as const, 'o1'],
    ['배 1개 주문해 줘', 'change' as const, null],
    ['고마워', 'answer' as const, 'o2'],
  ])('모델이 틀려도 「%s」은 카드를 닫지 않고, 본 모델에 전하지 않았다고 알린다(#299)', async (say, kind, optionId) => {
    const w = await waitingUserSays(say);
    judge = async (id) => verdict(id, optionId, kind);
    await turn(w);

    expect((await request(w.requestId)).status).toBe('open');
    expect(systems.at(-1)).toContain('어느 카드에도 작업에도 전하지 않았고');
  });

  it('바꾸라는 말을 모델이 놓치면 아무것도 전하지 않았다고 되묻고 본 모델을 부르지 않는다(#299)', async () => {
    const w = await waitingUserSays('귤 2상자로 바꿔 줘', '꽃 주문');
    judge = async () => verdict(null);
    const before = systems.length;
    await turn(w);

    expect(systems).toHaveLength(before);
    expect((await request(w.requestId)).status).toBe('open');
    expect((await bubbles(w.userId)).filter((m) => m.role === 'pickle').map((m) => (m.body as { text: string }).text)).toEqual([expect.stringContaining('「귤 주문」은 아직 바꾸지 않고')]);
  });

  it('감사 말에는 컴퓨터 도구를 주지 않고, 불러도 작업을 만들지 않는다(#299)', async () => {
    const w = await waitingUserSays('고마워');
    judge = async () => verdict(null);
    let offered: string[] = [];
    chat = (names) => ((offered = names), toolReply([{ id: 'b', name: 'browser_open', input: { url: 'https://example.com' } }]));
    const queued: string[] = [];
    await createTurnRunner(router, { computerQueue: { enqueue: async (id) => void queued.push(id) } })({ db: e.t.db, redis: e.redis }, w.userId, w.messageId);
    chat = () => textReply('일반 답');

    expect(offered).not.toContain('browser_open');
    expect(queued).toEqual([]);
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, w.userId))).toHaveLength(1);
  });

  it('작업에 전한 말은 다음 차례의 프롬프트가 안다(#285)', async () => {
    const w = await waitingUserSays('귤 3상자로 바꿔 줘');
    judge = async (id) => verdict(id, null, 'change');
    await turn(w);
    await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, w.taskId));
    const { message } = await postMessage(e.t.db, e.redis, { userId: w.userId, role: 'user', kind: 'text', body: { text: '고마워' }, clientId: 'thanks' });
    judge = async () => verdict(null);
    await turn({ userId: w.userId, messageId: message.id });

    expect(systems.at(-1)).toContain('사용자의 말 「귤 3상자로 바꿔 줘」을 이 작업에 전했음');
  });

  it('판정하지 못해 모델이 카드를 닫고 말이 없으면 그만뒀다고 알린다(#274)', async () => {
    const w = await waitingUserSays('귤 주문은 하지 마');
    judge = () => Promise.reject(new Error('판정 실패'));
    let n = 0;
    chat = () => (n++ === 0 ? toolReply([{ id: 'd', name: 'drop_waiting', input: { no: 1, quote: '하지 마' } }]) : textReply(''));
    await turn(w);
    chat = () => textReply('일반 답');

    expect((await bubbles(w.userId)).filter((m) => m.role === 'pickle').map((m) => (m.body as { text: string }).text)).toEqual([expect.stringContaining('그만뒀어요')]);
  });

  it('새 부탁이 대신한다고 피클이 판단하면 그 일만 닫고, 다른 일의 카드는 남는다', async () => {
    const w = await waitingUserSays('귤 말고 배를 알아봐 줘', '꽃 주문');
    judge = () => Promise.reject(new Error('판정 실패'));
    let n = 0;
    chat = (names) => (names.includes('drop_waiting') && n++ === 0 ? toolReply([{ id: 'd', name: 'drop_waiting', input: { no: 1, quote: '귤 말고' } }]) : textReply('귤 주문은 닫았어요'));
    await turn(w);
    chat = () => textReply('일반 답');

    expect(await request(w.requestId)).toMatchObject({ status: 'answered', answeredBy: 'chat', optionId: null });
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, w.taskId)))[0]).toMatchObject({ status: 'succeeded', resume: null });
    const taskCard = (await e.t.db.select().from(cards).where(eq(cards.taskId, w.taskId))).find((c) => !c.requestId)!;
    expect(taskCard.state).toMatchObject({ status: 'succeeded', declined: true });
    expect((await e.t.db.select().from(cards).where(eq(cards.requestId, w.requestId)))[0]!.state).toMatchObject({ superseded: true });
    expect((await request(w.other!.requestId)).status).toBe('open');
  });

  it('따로 시킨 새 일의 제목 재료에는 기다리는 일의 부탁이 없고, 대신하는 부탁이면 남는다', async () => {
    for (const merged of [false, true]) {
      judge = merged ? () => Promise.reject(new Error('판정 실패')) : async () => verdict(null);
      const userId = await newSettingUser(e);
      await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
      const { message: first } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '쿠키 세트 2개 주문해 줘' }, clientId: 'first' });
      const { taskId } = await askedTask(userId, '쿠키 주문');
      await e.t.db.update(tasks).set({ messageId: first.id }).where(eq(tasks.id, taskId));
      const said = merged ? '쿠키 말고 차까지 합쳐서 새로 해 줘' : '차도 2개 따로 주문해 줘';
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: said }, clientId: 'say' });
      const open = { id: 'b', name: 'browser_open', input: { url: 'https://shop.example/tea' } };
      chat = () => toolReply(merged ? [{ id: 'd', name: 'drop_waiting', input: { no: 1, quote: '쿠키 말고' } }, open] : [open]);
      lightSaw.length = 0;
      await createTurnRunner(router, { computerQueue: { enqueue: async () => {} } })({ db: e.t.db, redis: e.redis }, userId, message.id);
      chat = () => textReply('일반 답');
      const material = lightSaw.find((p) => p.includes(`이번 말: ${said}`))!;
      expect(material.includes('쿠키 세트 2개 주문해 줘')).toBe(merged);
    }
  });

  it('마친 작업 뒤에 시킨 일의 제목 재료에는 앞의 부탁과 첫 단계가 없다(#245)', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '쿠키 세트 1개 주문해 줘' }, clientId: 'first' });
    const { taskId } = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ status: 'succeeded' }).where(eq(tasks.id, taskId));
    const said = '차 1개도 주문해 줘. 같은 가게에서';
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: said }, clientId: 'say' });
    chat = () => toolReply([{ id: 'b', name: 'browser_open', input: { url: 'https://shop.example/tea' } }]);
    lightSaw.length = 0;
    await createTurnRunner(router, { computerQueue: { enqueue: async () => {} } })({ db: e.t.db, redis: e.redis }, userId, message.id);
    chat = () => textReply('일반 답');
    const material = lightSaw.find((p) => p.includes(`이번 말: ${said}`))!;
    expect(material).not.toContain('쿠키 세트 1개');
    expect(material).toContain('여는 주소: https://shop.example/tea');
    expect(material).not.toContain('웹 페이지 열기 https');
  });
});
