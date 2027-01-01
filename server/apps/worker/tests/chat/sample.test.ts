// 개선용 표본에는 아무것도 읽지 않고 지은 답만 담는다(명세 21 §16.23).
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { improvementSamples, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import type { WorkerFeature } from '@pickle/core/base/feature.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { profileFeature } from '@pickle/core/profile/feature.js';
import { scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let handler: (p: Prompt) => unknown = () => textReply('좋아요.');
const scripted = scriptedRouter((p) => handler(p));
/** 사용자의 데이터를 안내에 싣는 기능. */
let remembered = false;
const memory: WorkerFeature = { name: 'memory', chatTools: async () => (remembered ? { tools: {}, guides: ['[기억] 땅콩 알레르기'], run: async () => [] } : null) };

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

let n = 0;
async function chat() {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done', improveOptIn: true }).where(eq(users.id, userId));
  const run = createTurnRunner(scripted.router, { features: { list: [memory, profileFeature], deps: { db: e.t.db, redis: e.redis, now: () => new Date(), router: scripted.router } as never } });
  /** 말 하나를 답하고, 그 답이 표본에 담겼는지 돌려준다. */
  return async (text: string, reply: (p: Prompt) => unknown = () => textReply('좋아요.')) => {
    handler = reply;
    const samples = async () => (await e.t.db.select().from(improvementSamples).where(eq(improvementSamples.userId, userId))).length;
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `s${(n += 1)}` });
    const before = await samples();
    await run({ db: e.t.db, redis: e.redis }, userId, message.id);
    return (await samples()) > before;
  };
}

describe('개선용 표본', () => {
  it('아무것도 읽지 않은 답은 담고, 도구를 부른 답과 그 뒤의 답은 뺀다', async () => {
    const say = await chat();
    expect(await say('안녕')).toBe(true);
    expect(await say('반말로 해 줘', (p) => (p.roles.at(-1) === 'tool' ? textReply('응') : toolReply([{ id: 'c', name: 'set_speech_style', input: { style: 'casual', quote: '반말로 해 줘' } }])))).toBe(false);
    expect(await say('점심 뭐 먹지', () => textReply('국수 어때?'))).toBe(false);
  });

  it('안내에 데이터를 실은 답과 그 뒤의 답은 뺀다', async () => {
    const say = await chat();
    remembered = true;
    expect(await say('간식 추천해 줘')).toBe(false);
    remembered = false;
    expect(await say('고마워')).toBe(false);
  });

  it('표시가 없는 답이 대화에 있으면 뺀다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done', improveOptIn: true }).where(eq(users.id, userId));
    await postMessage(e.t.db, e.redis, { userId, role: 'pickle', kind: 'text', body: { text: '예전에 한 답' }, clientId: 'old' });
    handler = () => textReply('네.');
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '그래' }, clientId: 'now' });
    await createTurnRunner(scripted.router)({ db: e.t.db, redis: e.redis }, userId, message.id);
    expect(await e.t.db.select().from(improvementSamples).where(eq(improvementSamples.userId, userId))).toEqual([]);
  });
});
