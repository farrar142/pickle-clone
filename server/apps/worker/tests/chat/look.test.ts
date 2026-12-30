// 명세 19 §2 말로 바꾸기: 도구 `set_pickle_look`.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pickles, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n), () => JSON.stringify({ blocked: 'none' }));
const run = createTurnRunner(scripted.router, { computerQueue: { enqueue: async () => {} } });

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

describe('말로 모습 바꾸기', () => {
  it('말한 대로 저장하고, quote 가 최근 말에 없거나 모습 낱말이 없으면 저장하지 않는다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    let said = 0;
    const ask = async (text: string, quote = text) => {
      handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('응') : toolReply([{ id: 'c', name: 'set_pickle_look', input: { color: 'blue', quote } }]));
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `t${(said += 1)}` });
      await run({ db: e.t.db, redis: e.redis }, userId, message.id);
    };
    const look = async () => (await e.t.db.select().from(pickles).where(eq(pickles.userId, userId)))[0]!.look;

    await ask('안녕', '파란색으로');
    expect(scripted.seen.at(-1)!.json).toContain('quote 가 사용자의 가장 최근 말에 없어');
    await ask('귀엽게 해 줘');
    expect(scripted.seen.at(-1)!.json).toContain('모습·색·모양·재질을 말한 것이 아니어서');
    expect(await look()).toBeNull();
    await ask('파란색으로 해 줘');
    expect(await look()).toEqual({ kind: 'plain', color: 'blue' });
  });
});
