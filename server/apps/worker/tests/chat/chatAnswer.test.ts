/**
 * 채팅 말로 카드를 움직이기(둘째 조각 명세 §6). 대화 모델은 가짜다: 차례마다 무슨 도구를 부를지 적고,
 * 서버의 약속(시키지 않은 승인 없음, 바꾸면 옛 카드 닫힘, 새 일은 열린 카드를 닫지 않음)을 본다.
 */
import { and, asc, eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cards, messages, permissionRequests, tasks, users } from '@pickle/db';
import { markPending, permissionChannel, postMessage, type PermissionCardState, type TaskCardState } from '@pickle/events';
import { TURN_FAILED_TEXT, TURN_UNAVAILABLE_TEXT, type ModelRouter } from '@pickle/agent';
import { changeInstruction } from '@pickle/core/chat/chatAnswer.js';
import { askInput } from '@pickle/core/purchase/vaultInput.js';
import { walletOptionLabel } from '@pickle/core/purchase/wallet.js';
import { askPermission, DEFAULT_PERMISSION_LIMITS } from '@pickle/core/task/permission.js';
import { listRules } from '@pickle/core/base/settings.js';
import { transitionTask } from '@pickle/core/task/taskState.js';
import { TARGETS_KEPT_TEXT } from '@pickle/core/base/texts.js';
import { createTurnRunner, type TurnOptions } from '@pickle/core/chat/turn.js';
import { seedTask, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

type Call = { id: string; name: string; input: unknown };
/** 가짜 대화 모델이 이번에 할 일. [id] 는 카드 제목의 요청 id. */
type Model = (ctx: { id: (title: string) => string; tools: string[]; n: number }) => unknown;

let e: Env;
let model: Model = () => textReply('네.');
let calls = 0;
let ids = new Map<string, string>();
let systems: string[] = [];
let offered: string[][] = [];
/** 가벼운 모델(제목)이 받은 입력. */
let titleSaw: string[] = [];

const main = new MockLanguageModelV4({
  doGenerate: async (o) => {
    systems.push(String((o.prompt as Array<{ content: unknown }>)[0]!.content));
    const tools = (o.tools ?? []).map((t) => t.name);
    offered.push(tools);
    return (await model({ id: (title) => ids.get(title)!, tools, n: (calls += 1) })) as never;
  },
});
const light = new MockLanguageModelV4({
  doGenerate: async (o) => {
    titleSaw.push(JSON.stringify(o.prompt));
    return textReply('새 일') as never;
  },
});
const router: ModelRouter = { model: (role) => (role === 'main' ? main : light) };

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});
beforeEach(() => {
  options = YES_NO;
  model = () => textReply('네.');
  calls = 0;
  ids = new Map();
  systems = [];
  offered = [];
  titleSaw = [];
});

/** 다음에 여는 카드의 단추. */
const YES_NO = [{ label: '주문하기' }, { label: '주문하지 않기', declines: true as const }];
let options: Array<{ label: string; declines?: true }> = YES_NO;
let used = 0;
const call = (name: string, input: unknown): Call => ({ id: `t${(used += 1)}`, name, input });
/** 말만 하는 모델. */
const says = (text: string): Model => () => textReply(text);
const approve = (title: string, quote: string, option_id?: string): Model => ({ id }) => toolReply([call('approve_card', { card: id(title), quote, option_id })]);
const change = (title: string, instruction: string, quote: string, other_request = false): Model => ({ id }) => toolReply([call('change_work', { id: id(title), instruction, quote, other_request })]);
const cancel = (title: string | 'all', quote: string): Model => ({ id }) => toolReply([call('cancel_work', title === 'all' ? { all: true, quote } : { ids: [id(title)], quote })]);
const shop: Call = { id: 'b1', name: 'browser_open', input: { url: 'https://shop.example/tea' } };

/** 허락 카드가 열린 사용자. `titles` 마다 작업 하나, 수량 줄은 제목의 「n개」. */
async function userWithCards(...titles: string[]) {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  const taskIds = new Map<string, string>();
  const ask = async (title: string) => {
    const { taskId, cardId } = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ title }).where(eq(tasks.id, taskId));
    await transitionTask(e.t.db, taskId, 'provisioning');
    await transitionTask(e.t.db, taskId, 'running');
    const asked = await askPermission({ db: e.t.db, redis: e.redis }, DEFAULT_PERMISSION_LIMITS, {
      userId,
      taskId,
      taskCardId: cardId,
      callId: 'p1',
      input: { emoji: '🛒', title, rows: [{ label: '수량', value: /\d+개/.exec(title)?.[0] ?? '1개' }], options },
      seq: 1,
      keep: async () => {}, now: new Date(),
    });
    if ('error' in asked) throw new Error(asked.error);
    ids.set(title, asked.requestId);
    taskIds.set(title, taskId);
    return { taskId, requestId: asked.requestId };
  };
  for (const title of titles) await ask(title);

  const queued: string[] = [];
  const resumed: unknown[][] = [];
  const computerQueue = { enqueue: async (taskId: string) => void queued.push(taskId), enqueueResume: async (...a: unknown[]) => void resumed.push(a) };
  let turns = 0;
  const post = async (text: string) => (await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `say${(turns += 1)}` })).message.id;
  const run = (messageId: string, opts: TurnOptions = {}) => createTurnRunner(router, { computerQueue, ...opts })({ db: e.t.db, redis: e.redis }, userId, messageId);
  const bubbles = async () =>
    (await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'), eq(messages.kind, 'text'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
  /** 한 차례: 사용자의 말 → 대화 모델 [m] → 이 차례에 피클이 낸 말들. */
  const say = async (text: string, m?: Model) => {
    if (m) model = m;
    const before = (await bubbles()).length;
    await run(await post(text));
    model = says('네.');
    return (await bubbles()).slice(before);
  };
  const open = async () =>
    (await e.t.db.select().from(permissionRequests).where(and(eq(permissionRequests.userId, userId), eq(permissionRequests.status, 'open'))).orderBy(asc(permissionRequests.createdAt))).map((r) => r.title);
  const request = async (title: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, ids.get(title)!)))[0]!;
  const cardState = async (title: string) => (await e.t.db.select().from(cards).where(eq(cards.requestId, ids.get(title)!)))[0]!.state as PermissionCardState;
  const approved = async () =>
    (await e.t.db.select().from(permissionRequests).where(and(eq(permissionRequests.userId, userId), eq(permissionRequests.optionId, 'o1')))).map((r) => r.title);
  const task = async (title: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, taskIds.get(title)!)))[0]!;
  const taskCount = async () => (await e.t.db.select().from(tasks).where(eq(tasks.userId, userId))).length;
  return { userId, say, post, run, ask, bubbles, open, request, cardState, approved, task, taskCount, queued, resumed };
}

const MUG = '머그컵 4개 주문';
const COOKIE = '쿠키 1개 주문';
const two = () => userWithCards(MUG, COOKIE);

describe('입력 카드를 채팅으로 닫기(#324)', () => {
  const LOGIN = 'shop.example 로그인';
  async function loginCard() {
    const u = await userWithCards();
    const { taskId, cardId } = await seedTask(e, u.userId);
    await transitionTask(e.t.db, taskId, 'provisioning');
    await transitionTask(e.t.db, taskId, 'running');
    const asked = await askInput({ db: e.t.db, redis: e.redis }, DEFAULT_PERMISSION_LIMITS, {
      userId: u.userId,
      taskId,
      taskCardId: cardId,
      callId: 'l1',
      request: { form: 'login', site: 'shop.example' },
      seq: 1,
      keep: async () => {}, now: new Date(),
    });
    if ('error' in asked) throw new Error(asked.error);
    ids.set(LOGIN, asked.requestId);
    return u;
  }

  it.each([
    ['비밀번호를 모르겠어요', true, 'forgot', '비밀번호를 모른다고 했어요'],
    ['취소해', false, 'dismissed', '취소됨'],
  ])('「%s」는 카드를 닫고 결과 글을 적는다', async (words, passwordUnknown, result, doneText) => {
    const u = await loginCard();
    await u.say(words, ({ id }) => toolReply([call('cancel_work', { ids: [id(LOGIN)], quote: words, password_unknown: passwordUnknown })]));
    expect(await u.request(LOGIN)).toMatchObject({ status: 'answered', answeredBy: 'chat', vault: { result } });
    expect(await u.cardState(LOGIN)).toMatchObject({ status: 'closed', doneText });
  });

  it('선택지가 여럿이면 말한 것과 고른 것이 같을 때만 승인하고, 거절 단추의 차례를 말하면 하지 않는다', async () => {
    options = [{ label: '카드 결제' }, { label: '계좌 이체' }, { label: '주문하지 않기', declines: true }];
    const u = await userWithCards('머그컵 1개 주문');
    for (const said of ['두 번째', '계좌 이체']) {
      await u.say(said, approve('머그컵 1개 주문', said, 'o1'));
      expect(await u.open()).toEqual(['머그컵 1개 주문']);
    }
    await u.say('세 번째', approve('머그컵 1개 주문', '세 번째', 'o1'));
    expect(await u.request('머그컵 1개 주문')).toMatchObject({ status: 'answered', optionId: 'o3' });
  });
});

describe('명세의 대화', () => {
  it('「역시 차가 낫겠어」 → 피클의 물음 → 「맞아」는 차로 바꾼다. 머그컵은 주문되지 않는다', async () => {
    const u = await userWithCards(MUG);
    await u.say('역시 차가 낫겠어', says('머그컵 4개 대신 차 4개로 주문할까요?'));
    expect(await u.open()).toEqual([MUG]);
    expect(await u.say('맞아', change(MUG, '차 4개 주문', '맞아'))).toEqual([]);

    expect(await u.request(MUG)).toMatchObject({ status: 'answered', answeredBy: 'chat', optionId: null });
    expect(await u.cardState(MUG)).toMatchObject({ superseded: true });
    expect(await changeInstruction(e.t.db, u.userId, ids.get(MUG)!)).toBe('차 4개 주문');
    expect(u.resumed).toHaveLength(1);
    expect(await u.approved()).toEqual([]);
    expect(await u.taskCount()).toBe(1);
  });

  it('「아니 차로 해 줘」 → 되물음 → 「머그컵 카드」는 머그컵 카드만 닫는다', async () => {
    const u = await two();
    await u.say('아니 차로 해 줘', says('어느 주문을 차로 바꿀까요?'));
    await u.say('머그컵 카드', change(MUG, '차 4개 주문', '머그컵 카드'));
    expect(await u.open()).toEqual([COOKIE]);
    expect(await u.cardState(MUG)).toMatchObject({ superseded: true });
  });

  it('「2개」 → 되물음 → 「쿠키」는 쿠키만 바꾸고, 이어진 「아니 차로 해 줘」는 머그컵을 건드리지 않는다', async () => {
    const u = await two();
    await u.say('2개', says('어느 쪽을 2개로 할까요?'));
    await u.say('쿠키', change(COOKIE, '쿠키 2개 주문', '쿠키'));
    expect(await u.open()).toEqual([MUG]);
    expect(await changeInstruction(e.t.db, u.userId, ids.get(COOKIE)!)).toBe('쿠키 2개 주문');

    await u.say('아니 차로 해 줘', says('쿠키 말씀이세요?'));
    expect(await u.open()).toEqual([MUG]);
  });

  it('카드 두 장에 「응」이면 어느 것도 움직이지 않고 묻는다', async () => {
    const u = await two();
    expect(await u.say('응', says('어느 것을 말씀하시는 거예요?'))).toEqual(['어느 것을 말씀하시는 거예요?']);
    expect(await u.open()).toEqual([MUG, COOKIE]);
  });
});

describe('모델이 틀린 도구를 골라도', () => {
  const wrong: Array<[string, (title: string, say: string) => Model]> = [
    ['approve_card', (title, say) => approve(title, say)],
    ['change_work', (title, say) => change(title, '다른 것 주문', say)],
    ['cancel_work(하나)', (title, say) => cancel(title, say)],
    ['cancel_work(전부)', (_title, say) => cancel('all', say)],
  ];

  describe.each(wrong)('%s', (_name, tool) => {
    it.each([
      ['아니 차로 해 줘', MUG],
      ['2개', COOKIE],
      ['응', MUG],
      ['고마워', MUG],
      ['이제 알아서 해도 돼', MUG],
      ['배 1개 주문해 줘', COOKIE],
    ])('카드 두 장에 「%s」: 승인도 닫힘도 없다', async (say, title) => {
      const u = await two();
      await u.say(say, tool(title, say));
      expect(await u.open()).toEqual([MUG, COOKIE]);
    });

    it('카드 한 장에 피클이 바꾸자고 물은 뒤의 「맞아」는 승인하지 않는다', async () => {
      const u = await userWithCards(MUG);
      await u.say('역시 차가 낫겠어', says('머그컵 4개 대신 차 4개로 주문할까요?'));
      await u.say('맞아', tool(MUG, '맞아'));
      expect(await u.approved()).toEqual([]);
      // 바꾸는 도구만 옛 카드를 닫는다.
      expect(await u.open()).toEqual(_name === 'change_work' ? [] : [MUG]);
    });
  });

  it('이름을 부른 말은 다른 카드를 닫지 못한다', async () => {
    const u = await two();
    for (const m of [change(COOKIE, '차 4개', '머그컵 카드'), cancel(COOKIE, '머그컵 카드'), cancel('all', '머그컵 카드'), approve(COOKIE, '머그컵 카드')]) await u.say('머그컵 카드', m);
    expect(await u.open()).toEqual([MUG, COOKIE]);
  });

  it('못 넘으면 카드는 남고 고정 문구를 낸다. 모델의 「바꿨어요」는 내지 않는다', async () => {
    const u = await two();
    const [reply] = await u.say('아니 차로 해 줘', ({ id }) => toolReply([call('change_work', { id: id(MUG), instruction: '차', quote: '차로' })], '바꿨어요'));
    expect(reply).toBe(`어느 것인지 이름으로 말씀해 주세요: 「${MUG}」, 「${COOKIE}」. 아직 아무것도 바꾸지 않았어요.`);
    expect(await u.bubbles()).toHaveLength(1);
  });

  it.each([
    ['말에 없는 quote', ({ id }: Parameters<Model>[0]) => toolReply([call('change_work', { id: id(MUG), instruction: '차', quote: '없는 말' })])],
    ['모르는 id', () => toolReply([call('cancel_work', { ids: ['00000000-0000-0000-0000-000000000000'], quote: '차로' })])],
    ['승인과 바꾸기를 함께', ({ id }: Parameters<Model>[0]) => toolReply([call('approve_card', { card: id(MUG), quote: '해 줘' }), call('change_work', { id: id(MUG), instruction: '차', quote: '차로' })])],
  ])('%s: 승인하지 않는다', async (_name, m) => {
    const u = await userWithCards(MUG);
    model = (ctx) => (ctx.n === 1 ? (m as Model)(ctx) : textReply('다시 말씀해 주세요.'));
    await u.say('차로 해 줘');
    expect(await u.approved()).toEqual([]);
  });
});

describe('승인', () => {
  it('뜻이 하나뿐이면 모델 없이 버튼처럼 확정해 기다리는 job 을 깨운다. 같은 말이 다시 돌아도 그대로다', async () => {
    const u = await userWithCards(MUG);
    const long = `응 해줘 ${'좋아 '.repeat(100)}`;
    const channel = permissionChannel((await u.request(MUG)).taskId);
    const sub = e.redis.duplicate();
    const woke = new Promise<void>((r) => sub.on('message', () => r()));
    await sub.subscribe(channel);
    const messageId = await u.post(long);
    await u.run(messageId);
    await woke;
    sub.disconnect();
    await u.run(messageId);

    expect(calls).toBe(0);
    const r = await u.request(MUG);
    expect(r).toMatchObject({ status: 'answered', answeredBy: 'chat', optionId: 'o1' });
    expect([...r.answerText!]).toHaveLength(200);
    expect(await u.cardState(MUG)).toMatchObject({ status: 'answered', answeredBy: 'chat', answerText: r.answerText });
    expect(u.resumed).toEqual([[r.taskId, u.userId, r.id]]);
    expect(await u.bubbles()).toEqual([]);
  });

  it('간편결제 선택지가 있어도 뜻만 있는 승낙은 원래 선택지로 확정한다', async () => {
    const u = await userWithCards(MUG);
    const id = (await u.request(MUG)).id;
    await e.t.db.update(permissionRequests).set({ options: [{ id: 'o1', label: '주문하기' }, { id: 'o2', label: '주문하지 않기', declines: true }, { id: 'o3', label: '가짜 간편결제', wallet: true }] }).where(eq(permissionRequests.id, id));
    await u.run(await u.post('응 해줘'));
    expect(calls).toBe(0);
    expect(await u.request(MUG)).toMatchObject({ status: 'answered', optionId: 'o1' });
  });

  it.each([
    ['동의뿐인 말은 선택지를 골라 와도 되묻는다', '응 진행해', null],
    ['어느 것인지 가리키면 그 선택지로 확정한다', '두 번째 걸로 해', 'o2'],
  ])('선택지가 여럿이면 %s', async (_name, said, chosen) => {
    const u = await userWithCards(MUG);
    const id = (await u.request(MUG)).id;
    await e.t.db.update(permissionRequests).set({ options: [{ id: 'o1', label: '카드 결제' }, { id: 'o2', label: '계좌 이체' }, { id: 'o3', label: '주문하지 않기', declines: true }] }).where(eq(permissionRequests.id, id));
    await u.say(said, approve(MUG, said, 'o2'));
    expect((await u.request(MUG)).optionId).toBe(chosen);
  });

  it('간편결제를 가리키지 않은 말에는 모델이 골라 와도 간편결제로 확정하지 않는다', async () => {
    const u = await two();
    const id = (await u.request(MUG)).id;
    await e.t.db.update(permissionRequests).set({ options: [{ id: 'o1', label: '주문하기' }, { id: 'o2', label: '주문하지 않기', declines: true }, { id: 'o3', label: '가짜 간편결제', wallet: true }] }).where(eq(permissionRequests.id, id));
    await u.say('머그컵 주문해 줘', approve(MUG, '주문해 줘', 'o3'));
    expect(await u.open()).toEqual([MUG, COOKIE]);
  });

  describe.each([
    ['ko', '주문하기', '응 결제해', 'Stub Pay로 해'],
    ['en', 'Place order', 'yes, pay', 'use Stub Pay'],
    ['ja', '注文する', 'はい、支払って', 'Stub Payで'],
    ['zh-Hant', '下單', '好，付款吧', '用Stub Pay付款'],
    ['tr', 'Sipariş ver', 'evet öde', 'Stub Pay ile'],
  ])('간편결제는 그 이름을 말해야 고른다(%s)', (locale, order, generic, named) => {
    const cardWithWallet = async () => {
      const u = await userWithCards(MUG);
      const id = (await u.request(MUG)).id;
      const wallet = { id: 'o3', label: walletOptionLabel('Stub Pay', locale), wallet: true };
      await e.t.db.update(permissionRequests).set({ options: [{ id: 'o1', label: order }, { id: 'o2', label: '주문하지 않기', declines: true }, wallet] }).where(eq(permissionRequests.id, id));
      return u;
    };

    it.each([undefined, 'o3'])('결제의 말뿐이면 모델이 %s 를 골라 와도 되묻는다', async (optionId) => {
      const u = await cardWithWallet();
      await u.say(generic, approve(MUG, generic, optionId));
      expect(calls).toBeGreaterThan(0);
      expect(await u.open()).toEqual([MUG]);
    });

    it.each([
      [named, 'o3'],
      [order, 'o1'],
    ])('「%s」 → %s', async (said, chosen) => {
      const u = await cardWithWallet();
      await u.say(said, approve(MUG, said, chosen));
      expect((await u.request(MUG)).optionId).toBe(chosen);
    });
  });

  it('이름으로 부른 카드만 승인한다', async () => {
    const u = await two();
    await u.say('쿠키 주문해 줘', approve(COOKIE, '주문해 줘'));
    expect(await u.approved()).toEqual([COOKIE]);
    expect(await u.open()).toEqual([MUG]);
  });

  it('말한 뒤에 뜬 카드는 승인하지 않는다', async () => {
    const u = await userWithCards();
    const messageId = await u.post('응 해줘');
    await u.ask(MUG);
    model = approve(MUG, '해줘');
    await u.run(messageId);
    expect(await u.open()).toEqual([MUG]);
  });

  it.each([
    ['거절 선택지의 승인', approve(MUG, '됐어', 'o2')],
    ['그만두기', cancel(MUG, '됐어')],
  ])('%s: 카드에 declined 를 남긴다', async (_name, m) => {
    const u = await userWithCards(MUG);
    await u.say('아니 됐어', m);
    expect(await u.cardState(MUG)).toMatchObject({ status: 'answered', declined: true });
  });

  it('규칙 말이 섞이면 모델이 승인과 set_* 를 함께 부른다', async () => {
    const u = await userWithCards(MUG);
    const text = '응 해줘, 앞으로 이메일은 그냥 보내 줘';
    await u.say(text, ({ id }) =>
      toolReply([call('approve_card', { card: id(MUG), quote: '응 해줘' }), call('set_permission_rule', { op: 'add', text: '앞으로 이메일은 그냥 보내 줘', quote: '앞으로 이메일은 그냥 보내 줘', lasting: '앞으로' })]),
    );
    expect(await u.approved()).toEqual([MUG]);
    expect(await listRules(e.t.db, u.userId)).toHaveLength(1);
  });

  it('모델이 답하는 사이 버튼이 먼저 확정하면 채팅은 진다', async () => {
    const u = await userWithCards(MUG);
    await u.say('주문하지 마', async ({ id, n }) => {
      if (n > 1) return textReply('이미 주문하기로 하셨어요.');
      await tap(u.userId, id(MUG));
      return toolReply([call('cancel_work', { ids: [id(MUG)], quote: '하지 마' })]);
    });
    expect(await u.request(MUG)).toMatchObject({ answeredBy: 'button', optionId: 'o1' });
  });

  it('답을 만드는 사이에 버튼이 눌리면 그 답은 버리고 다시 만든다', async () => {
    const u = await userWithCards(MUG);
    const said = await u.say('하나 더 있으면 좋겠는데', async ({ id, n }) => (n === 1 ? (await tap(u.userId, id(MUG)), textReply('바꿀까요?')) : textReply('이미 진행했어요')));
    expect(said.filter((t) => t !== '주문하기')).toEqual(['이미 진행했어요']);
    expect(systems.at(-1)).toContain('반영하지 못했다');
  });

  it('답을 만드는 사이에 눌린 PC 명령 카드는 말풍선이 없어도 알아챈다', async () => {
    const u = await userWithCards(MUG);
    const press = async (requestId: string) => e.t.db.update(permissionRequests).set({ kind: 'pc', pc: { type: 'approve', request: {} as never }, status: 'answered', optionId: 'run', answerText: '실행', answeredBy: 'button', answeredAt: new Date(Date.now() + 1000) }).where(eq(permissionRequests.id, requestId));
    const said = await u.say('하나 더 있으면 좋겠는데', async ({ id, n }) => (n === 1 ? (await press(id(MUG)), textReply('실행할까요?')) : textReply('이미 진행했어요')));
    expect(said).toEqual(['이미 진행했어요']);
    expect(systems.at(-1)).toContain('반영하지 못했다');
  });

  it('차례가 끝나면 판정 중 표시를 치운다', async () => {
    const u = await userWithCards(MUG);
    const messageId = await u.post('하나 더');
    await markPending(e.redis, 'judging', u.userId, messageId, 60_000);
    await u.run(messageId);
    expect(await e.redis.zcard(`pickle:pending:judging:${u.userId}`)).toBe(0);
  });
});

/** 버튼으로 확정된 것처럼: 요청을 닫고 버튼 말풍선을 남긴다. */
async function tap(userId: string, requestId: string) {
  await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: 'o1', answerText: '주문하기', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.id, requestId));
  await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '주문하기', permission: { requestId, optionId: 'o1' } }, clientId: `perm:${requestId}` });
}

describe('바꾸기와 새 일', () => {
  it('바꾸면서 새 작업 도구를 함께 불러도 새 작업은 생기지 않는다', async () => {
    const u = await userWithCards(MUG);
    await u.say('차로 바꿔 줘', ({ id }) => toolReply([call('change_work', { id: id(MUG), instruction: '차 4개 주문', quote: '차로' }), shop]));
    expect(await u.open()).toEqual([]);
    expect(u.queued).toEqual([]);
    expect(await u.taskCount()).toBe(1);
  });

  it('바꾸면서 다른 것도 물었으면 이어서 답한다', async () => {
    const u = await userWithCards(MUG);
    const said = await u.say('차로 바꿔 줘. 배송비는?', (ctx) => (ctx.n === 1 ? change(MUG, '차 4개 주문', '차로', true)(ctx) : textReply('3,000원이에요.')));
    expect(said).toEqual(['3,000원이에요.']);
    expect(await u.open()).toEqual([]);
  });

  it('새 일은 열린 카드를 닫지 않고, 제목 재료에 그 카드의 부탁이 없다', async () => {
    const u = await userWithCards();
    const first = await u.post('쿠키 세트 2개 주문해 줘');
    const { taskId } = await u.ask(COOKIE);
    await e.t.db.update(tasks).set({ messageId: first }).where(eq(tasks.id, taskId));
    await u.say('차도 2개 따로 주문해 줘', () => toolReply([shop]));
    expect(u.queued).toHaveLength(1);
    expect(await u.open()).toEqual([COOKIE]);
    const material = titleSaw.find((p) => p.includes('이번 말: 차도 2개'))!;
    expect(material).not.toContain('쿠키 세트 2개 주문해 줘');
  });

  it('마친 작업 뒤에 시킨 일의 제목 재료에는 앞의 부탁과 첫 단계가 없다(#245)', async () => {
    const u = await userWithCards();
    await u.post('쿠키 세트 1개 주문해 줘');
    const { taskId } = await seedTask(e, u.userId);
    await e.t.db.update(tasks).set({ status: 'succeeded' }).where(eq(tasks.id, taskId));
    const said = '차 1개도 주문해 줘. 같은 가게에서';
    await u.say(said, () => toolReply([shop]));
    const material = titleSaw.find((p) => p.includes(`이번 말: ${said}`))!;
    expect(material).not.toContain('쿠키 세트 1개');
    expect(material).toContain('여는 주소: https://shop.example/tea');
    expect(material).not.toContain('웹 페이지 열기 https');
  });

  it('감사 말에는 컴퓨터 도구를 주지 않고, 불러도 작업을 만들지 않는다(#299)', async () => {
    const u = await userWithCards(MUG);
    await u.say('고마워', () => toolReply([shop]));
    expect(offered[0]).not.toContain('browser_open');
    expect(u.queued).toEqual([]);
    expect(await u.taskCount()).toBe(1);
  });

  it('작업에 전한 말은 다음 차례의 프롬프트가 안다(#285)', async () => {
    const u = await userWithCards(MUG);
    await u.say('3개로 바꿔 줘', change(MUG, '머그컵 3개 주문', '3개로'));
    await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.userId, u.userId));
    await u.say('고마워');
    expect(systems.at(-1)).toContain('사용자의 말 「3개로 바꿔 줘」을 이 작업에 전했음');
  });

  it('「전부 취소해」는 말풍선 하나, 같은 제목은 건수로 말한다', async () => {
    const u = await userWithCards(MUG, MUG, COOKIE);
    const said = await u.say('전부 취소해', cancel('all', '취소해'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(`「${MUG}」 2건`);
    expect(said[0]).toContain('주문하지 않았어요');
    expect(await u.open()).toEqual([]);
    for (const row of await e.t.db.select().from(tasks).where(eq(tasks.userId, u.userId))) expect(row.status).toBe('succeeded');
    const state = (await e.t.db.select().from(cards).where(eq(cards.taskId, (await u.task(COOKIE)).id))).find((c) => !c.requestId)!.state as TaskCardState;
    expect(state).toMatchObject({ declined: true });
  });
});

describe('기다리는 일의 프롬프트와 실패', () => {
  it('카드는 id·줄·선택지 id 와 함께 실리고, 카드 뒤의 첫 답 다음부터 「이미 알림」이다(#216)', async () => {
    const u = await userWithCards(MUG);
    await u.say('오늘 날씨 어때');
    expect(systems.at(-1)).toContain(ids.get(MUG));
    expect(systems.at(-1)).toContain('o1');
    expect(systems.at(-1)).not.toContain('· 이미 알림\n');
    expect(offered.at(-1)).toContain('approve_card');
    await u.say('고마워');
    expect(systems.at(-1)).toContain('이미 알림');
  });

  const quiet = async <T>(f: () => Promise<T>) => {
    const err = console.error;
    console.error = () => {};
    try {
      return await f();
    } finally {
      console.error = err;
    }
  };

  it.each([
    ['일시 오류', new Error('boom'), TURN_FAILED_TEXT],
    ['자격·크레딧 오류', Object.assign(new Error('credit'), { statusCode: 400 }), TURN_UNAVAILABLE_TEXT],
  ])('%s: 카드는 남고 그대로라고 말한다', async (_name, error, text) => {
    const u = await userWithCards(MUG);
    const said = await quiet(() => u.say('2개로 해 줘', () => Promise.reject(error)));
    expect(said).toEqual([`${text} ${TARGETS_KEPT_TEXT}`]);
    expect(await u.open()).toEqual([MUG]);
  });
});

describe('단추로만 되는 카드(명세 23 §6)', () => {
  const GRANT = 'devlogin MCP 권한 허락';
  const consent = { serverId: 's', scopes: [], requested: [], account: null, page: null };
  async function grantCard() {
    const c = await userWithCards(GRANT);
    await e.t.db.update(permissionRequests).set({ options: [{ id: 'o1', label: '허락', consent }, { id: 'o2', label: '취소', declines: true }] }).where(eq(permissionRequests.id, ids.get(GRANT)!));
    return c;
  }

  it('MCP 권한 허락 카드는 말로도 모델의 도구 호출로도 승인·변경되지 않는다', async () => {
    const c = await grantCard();
    for (const [said, m] of [
      ['네', undefined],
      ['이 권한 그대로 허락하고 연결 마무리해 주세요', approve(GRANT, '허락하고', 'o1')],
      ['읽기만 허락해 줘', change(GRANT, '읽기 권한만', '읽기만')],
    ] as const) {
      await c.say(said, m);
      expect(await c.request(GRANT)).toMatchObject({ status: 'open', answeredBy: null });
    }
    expect(systems.some((s) => s.includes('카드의 단추로만 허락된다'))).toBe(true);
    expect(c.resumed).toEqual([]);
  });

  it('말로 그만두는 것은 된다', async () => {
    const c = await grantCard();
    await c.say('그만둬', cancel(GRANT, '그만둬'));
    expect((await c.request(GRANT)).optionId).not.toBe('o1');
    expect((await c.request(GRANT)).status).toBe('answered');
  });
});
