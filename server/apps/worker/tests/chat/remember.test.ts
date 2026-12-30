// 기억·말투: 저장하지 않았으면 저장했다고 답하지 않고, 부탁한 기억은 그 차례에 저장한다.
import { asc, and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { facts, messages, pickles, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let handler: (p: Prompt) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p) => handler(p));
const run = createTurnRunner(scripted.router, { computerQueue: { enqueue: async () => {} } });

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

let n = 0;
const say = async (text: string, reply: (p: Prompt) => unknown) => {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  handler = reply;
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `r${(n += 1)}` });
  await run({ db: e.t.db, redis: e.redis }, userId, message.id);
  const said = (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
  const known = await e.t.db.select({ text: facts.text, category: facts.category, minLevel: facts.minLevel }).from(facts).where(eq(facts.userId, userId));
  const [p] = await e.t.db.select({ style: pickles.speechStyle }).from(pickles).where(eq(pickles.userId, userId));
  return { said, known, style: p!.style };
};

const ALLERGY = '나는 땅콩 알레르기가 있어. 기억해 둬.';

describe('기억', () => {
  it('연락처가 없어도 저장 도구를 준다', async () => {
    const r = await say(ALLERGY, (p) => (p.roles.at(-1) === 'tool' ? textReply('') : toolReply([{ id: 'c', name: 'remember_fact', input: { text: '나는 땅콩 알레르기가 있어', category: 'health' } }])));
    expect(scripted.seen.at(-1)!.tools).toContain('remember_fact');
    expect(r.known).toEqual([{ text: '나는 땅콩 알레르기가 있어', category: 'health', minLevel: 'all' }]);
  });

  it('모델이 도구 없이 기억하겠다고만 해도 그 차례에 저장한다', async () => {
    const r = await say(ALLERGY, () => textReply('응, 기억해 둘게.'));
    expect(r.known).toEqual([{ text: '나는 땅콩 알레르기가 있어', category: 'other', minLevel: 'all' }]);
    expect(r.said).toEqual(['기억했어요: 나는 땅콩 알레르기가 있어 · 전부 공유만']);
  });

  it('무엇을 기억할지 알 수 없으면 기억했다고 답하지 않는다', async () => {
    const r = await say('이거 기억해 둬', () => textReply('응, 기억해 둘게.'));
    expect(r.known).toEqual([]);
    expect(r.said).toEqual(['저장하지 못했어요. 기억할 내용을 다시 말해 주세요.']);
  });
});

describe('말투', () => {
  it('도구 없이 바꿨다고 하면 다시 시킨다', async () => {
    let calls = 0;
    const r = await say('앞으로 편하게 말해 줄래?', (p) => {
      if (p.roles.at(-1) === 'tool') return textReply('응');
      return (calls += 1) === 1 ? textReply('앞으로 편하게 말할게') : toolReply([{ id: 'c', name: 'set_speech_style', input: { style: 'casual', quote: '편하게 말해' } }]);
    });
    expect(r.style).toBe('casual');
  });

  it('끝내 저장하지 않았으면 바꿨다고 답하지 않는다', async () => {
    const r = await say('앞으로 편하게 말해 줄래?', () => textReply('앞으로 편하게 말할게'));
    expect(r.style).toBe('polite');
    expect(r.said).toEqual(['말투를 바꾸지 못했어요. 「말투」에서 골라 주세요.']);
  });
});
