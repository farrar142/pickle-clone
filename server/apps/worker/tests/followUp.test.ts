/**
 * 되물음에 답해 바꾸는 여러 차례 대화(#306). 판정·대화 모델은 가짜이고, 차례마다 모델이 할 말을 적는다.
 * 끝에 열린 카드의 목록을 확인한다.
 */
import { and, asc, eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, permissionRequests, tasks, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import type { ModelRouter } from '@pickle/agent';
import { askPermission, DEFAULT_PERMISSION_LIMITS } from '../src/permission.js';
import { transitionTask } from '../src/taskState.js';
import { createTurnRunner } from '../src/turn.js';
import { seedTask, textReply, toolReply } from './computerHelpers.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';

let e: Env;
/** 이번 차례의 판정: `[종류, 카드 제목]`. 카드 제목이 null 이면 상관없는 말. */
let judgement: [string, string | null] = ['other', null];
/** 이번 차례의 대화 모델: 글이면 그 말, 'order' 면 컴퓨터 도구(새 작업). */
let chat = '네.';
let ids = new Map<string, string>();
let n = 0;

const main = new MockLanguageModelV4({
  doGenerate: async () => (chat === 'order' ? toolReply([{ id: `c${(n += 1)}`, name: 'browser_open', input: { url: 'https://shop.example' } }]) : textReply(chat)) as never,
});
const light = new MockLanguageModelV4({
  doGenerate: async (o) => {
    if (!(o.tools ?? []).some((t) => t.name === 'judge')) return textReply('새 일') as never;
    const [kind, title] = judgement;
    return toolReply([{ id: 'j', name: 'judge', input: { kind, requestId: title ? ids.get(title) : null, optionId: null } }]) as never;
  },
});
const router: ModelRouter = { model: (role) => (role === 'main' ? main : light) };

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

/** 허락 카드가 열린 사용자. `titles` 마다 작업 하나, 수량은 제목의 「n개」. */
async function userWithCards(...titles: string[]) {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  ids = new Map();
  for (const title of titles) {
    const { taskId, cardId } = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ title }).where(eq(tasks.id, taskId));
    await transitionTask(e.t.db, taskId, 'provisioning');
    await transitionTask(e.t.db, taskId, 'running');
    const asked = await askPermission({ db: e.t.db, redis: e.redis }, DEFAULT_PERMISSION_LIMITS, {
      userId,
      taskId,
      taskCardId: cardId,
      callId: 'p1',
      input: { emoji: '🛒', title, rows: [{ label: '수량', value: /\d+개/.exec(title)![0] }], options: [{ label: '주문하기' }, { label: '주문하지 않기', declines: true }] },
      resume: { messages: [], state: { seq: 1, resultFiles: [], flags: { fileWriteTried: false, fileWritten: false, lastToolOk: true }, stepCount: 1 } },
      now: new Date(),
    });
    if ('error' in asked) throw new Error(asked.error);
    ids.set(title, asked.requestId);
  }
  const started: string[] = [];
  const computerQueue = { enqueue: async (taskId: string) => void started.push(taskId), enqueueResume: async () => {} };
  let turns = 0;
  /** 한 차례: 사용자의 말 → 판정·대화 모델 → 피클이 낸 말(없으면 null). */
  const say = async (text: string, o: { judge?: [string, string | null]; chat?: string } = {}) => {
    judgement = o.judge ?? ['other', null];
    chat = o.chat ?? '네.';
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `say${(turns += 1)}` });
    await createTurnRunner(router, { computerQueue })({ db: e.t.db, redis: e.redis }, userId, message.id);
    const [reply] = await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.clientId, `turn:${message.id}`)));
    return reply ? (reply.body as { text: string }).text : null;
  };
  const open = async () =>
    (await e.t.db.select().from(permissionRequests).where(and(eq(permissionRequests.userId, userId), eq(permissionRequests.status, 'open'))).orderBy(asc(permissionRequests.createdAt))).map((r) => r.title);
  const answer = async (title: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, ids.get(title)!)))[0]!.answerText;
  return { userId, say, open, answer, started };
}

describe('되물음에 답해 바꾸기', () => {
  it('서버가 「바꿀까요」를 물은 뒤의 「2개짜리」는 그 카드를 바꾼다', async () => {
    const u = await userWithCards('쿠키 2개 주문');
    expect(await u.say('쿠키 말고 차로')).toContain('바꿔 드릴까요');
    // 모델이 change 로 골라도 「2개짜리」에는 바꾸는 낱말이 없다.
    expect(await u.say('2개짜리', { judge: ['change', '쿠키 2개 주문'], chat: 'order' })).toBeNull();
    expect(await u.open()).toEqual([]);
    expect(await u.answer('쿠키 2개 주문')).toBe('쿠키 말고 차로 (2개짜리)');
    expect(u.started).toEqual([]);
  });

  it('서버가 어느 것인지 물은 뒤 두 번 좁혀 고른다', async () => {
    const u = await userWithCards('쿠키 1개 주문', '쿠키 2개 주문', '쿠키 2개 선물 주문');
    expect(await u.say('쿠키 말고 차로')).toContain('어느 것');
    expect(await u.say('2개짜리')).toContain('어느 것');
    expect(await u.open()).toHaveLength(3);
    expect(await u.say('선물 거')).toBeNull();
    expect(await u.open()).toEqual(['쿠키 1개 주문', '쿠키 2개 주문']);
    expect(u.started).toEqual([]);
  });

  it('대화 모델이 되물은 뒤의 「머그컵」은 머그컵 카드를 바꾼다. 같은 말을 다시 해도 차 카드가 늘지 않는다', async () => {
    const u = await userWithCards('머그컵 3개 주문', '쿠키 2개 주문');
    expect(await u.say('아니 차로 해 줘', { chat: '어느 주문을 차로 바꿀까요?' })).toContain('어느 주문');
    expect(await u.say('머그컵', { chat: 'order' })).toBeNull();
    expect(await u.open()).toEqual(['쿠키 2개 주문']);
    expect(u.started).toEqual([]);
  });

  it('대화 모델이 두 번 되물어도 앞의 부탁을 잇는다', async () => {
    const u = await userWithCards('머그컵 3개 주문', '쿠키 2개 주문');
    await u.say('아니 차로 해 줘', { chat: '어느 주문을 바꿀까요?' });
    await u.say('음 글쎄 뭐였더라', { chat: '머그컵 주문을 차로 바꿀까요?' });
    expect(await u.say('맞아', { chat: 'order' })).toBeNull();
    expect(await u.open()).toEqual(['쿠키 2개 주문']);
    expect(await u.answer('머그컵 3개 주문')).toBe('아니 차로 해 줘 (맞아)');
  });

  it('새 작업이 열린 카드를 대신하면 옛 카드의 바꾸는 말이 되고, 새 카드는 뜨지 않는다', async () => {
    const u = await userWithCards('머그컵 3개 주문');
    expect(await u.say('아니 차로 해 줘', { chat: 'order' })).toBeNull();
    expect(await u.open()).toEqual([]);
    expect(u.started).toEqual([]);
  });

  it('대신하는 말인데 어느 카드인지 모르면 새 카드를 띄우지 않고 묻는다', async () => {
    const u = await userWithCards('머그컵 3개 주문', '쿠키 2개 주문');
    expect(await u.say('아니 차로 해 줘', { chat: 'order' })).toContain('어느 것');
    expect(await u.open()).toHaveLength(2);
    expect(u.started).toEqual([]);
    expect(await u.say('쿠키 거')).toBeNull();
    expect(await u.open()).toEqual(['머그컵 3개 주문']);
  });

  it('되물은 뒤의 「응 해줘」로 옛 카드를 승인하지 않는다', async () => {
    const u = await userWithCards('머그컵 3개 주문');
    await u.say('아니 차로 해 줘', { chat: '지금 카드를 어떻게 할까요?' });
    expect(await u.say('응 해줘', { judge: ['answer', '머그컵 3개 주문'] })).toContain('바꿔 드릴까요');
    expect(await u.open()).toEqual(['머그컵 3개 주문']);
    expect(await u.say('아니')).toContain('그대로');
    expect(await u.open()).toEqual(['머그컵 3개 주문']);
  });

  it('답이 아니라 다른 말이 오면 앞의 부탁은 버린다', async () => {
    const u = await userWithCards('머그컵 3개 주문', '쿠키 2개 주문');
    await u.say('아니 차로 해 줘', { chat: '어느 주문을 바꿀까요?' });
    await u.say('배송비가 얼마였지?', { chat: '3,000원이에요.' });
    await u.say('머그컵', { chat: '머그컵이요?' });
    expect(await u.open()).toHaveLength(2);
  });

  it('「따로」 시키면 같은 물건이라도 새 작업을 시작한다', async () => {
    const u = await userWithCards('쿠키 1개 주문');
    await u.say('쿠키 1개 더 따로 주문해 줘', { chat: 'order' });
    expect(u.started).toHaveLength(1);
    expect(await u.open()).toEqual(['쿠키 1개 주문']);
  });

  it('「전부 취소해」는 말풍선 하나에 「주문하지 않았어요」, 카드는 거절 꼴이다', async () => {
    const u = await userWithCards('머그컵 3개 주문', '쿠키 2개 주문');
    await u.say('전부 취소해', { judge: ['cancel', null] });
    ids.set('all', 'all');
    await u.say('전부 취소해', { judge: ['cancel', 'all'] });
    expect(await u.open()).toEqual([]);
    const rows = await e.t.db.select().from(messages).where(and(eq(messages.userId, u.userId), eq(messages.role, 'pickle'), eq(messages.kind, 'text')));
    const stopped = rows.map((r) => (r.body as { text: string }).text).filter((t) => t.includes('그만뒀어요'));
    expect(stopped).toEqual(['「머그컵 3개 주문」, 「쿠키 2개 주문」 일은 그만뒀어요. 주문하지 않았어요.']);
  });
});
