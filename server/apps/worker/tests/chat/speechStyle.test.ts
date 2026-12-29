// 명세 16 §9 말투: 도구 `set_speech_style` 과 말하는 곳마다의 프롬프트.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contacts, pickles, users } from '@pickle/db';
import { beginTurn, openErrand, postMessage, type PeerDeps } from '@pickle/events';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { createSpeaker } from '@pickle/core/peer/speaker.js';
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

const newUser = async () => {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  return userId;
};
let said = 0;
/** 말 하나를 보내고, 모델이 `style`·`quote` 로 도구를 부르게 한다. */
const ask = async (userId: string, text: string, style: string, quote = text) => {
  handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('응') : toolReply([{ id: 'c', name: 'set_speech_style', input: { style, quote } }]));
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `t${(said += 1)}` });
  await run({ db: e.t.db, redis: e.redis }, userId, message.id);
};
const styleOf = async (userId: string) => (await e.t.db.select().from(pickles).where(eq(pickles.userId, userId)))[0]!.speechStyle;

describe('말투', () => {
  it('말한 대로 바꾸고, 다음 차례의 프롬프트가 따른다', async () => {
    const userId = await newUser();
    await ask(userId, '편하게 말해 줘', 'casual');
    expect(await styleOf(userId)).toBe('casual');
    await ask(userId, '존댓말로 해 줘', 'polite');
    expect(scripted.seen.at(-2)!.system).toContain('간결한 반말입니다');
    expect(await styleOf(userId)).toBe('polite');
  });

  it('quote 가 최근 말에 없거나 말투를 두고 한 말이 아니면 바꾸지 않는다', async () => {
    const userId = await newUser();
    await ask(userId, '안녕', 'casual', '반말해');
    expect(scripted.seen.at(-1)!.json).toContain('quote 가 사용자의 가장 최근 말에 없어');
    await ask(userId, '오늘 날씨 어때', 'casual');
    await ask(userId, '반말해', 'polite');
    expect(await styleOf(userId)).toBe('polite');
    expect(scripted.seen.at(-1)!.json).toContain('말투를 바꿔 달라는 말이 없어');
  });

  it('다른 피클에게 하는 말은 그대로 존댓말이다', async () => {
    const [a, b] = [await newUser(), await newUser()];
    await e.t.db.update(users).set({ createdAt: new Date('2026-01-01T00:00:00Z') }).where(eq(users.id, a));
    await e.t.db.update(pickles).set({ speechStyle: 'casual' });
    await e.t.db.insert(contacts).values([{ userId: a, peerUserId: b, alias: '민수' }, { userId: b, peerUserId: a, alias: '지은', level: 'acquaintance' }]);
    const deps: PeerDeps = { db: e.t.db, redis: e.redis, now: () => new Date('2026-12-23T00:00:00Z'), transport: { deliver: async () => {} }, tasks: { create: async () => {}, cancel: async () => {} } };
    const r = await openErrand(deps, { requesterId: a, responderId: b, quote: '민수한테 저녁 되는지 물어봐' });
    if (!r.ok) throw new Error(r.reason);
    handler = () => toolReply([{ id: 'c', name: 'reply', input: { text: '저녁 되세요?' } }]);
    await createSpeaker({ db: e.t.db, redis: e.redis, router: scripted.router, log: () => {} }).speak((await beginTurn(deps, r.errandId))!, new Date('2026-12-23T00:00:00Z'));
    expect(scripted.seen.at(-1)!.system).toContain('존댓말');
    expect(scripted.seen.at(-1)!.system).not.toContain('반말');
  });
});
