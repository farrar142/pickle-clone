import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contacts, facts, messages, neverItems, peerMessages, peerQuestions, pickles, users } from '@pickle/db';
import { answerQuestion, beginTurn, commitTurn, openErrand, type PeerDeps } from '@pickle/events';
import { BLOCKED_QUESTION, createSpeaker, WITHHELD_NOTICE } from '@pickle/core/peer/speaker.js';
import { scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, type Env } from '../helpers.js';

let e: Env;
let deps: PeerDeps;
const now = new Date('2026-12-23T00:00:00Z');

beforeAll(async () => {
  e = await createEnv();
  deps = { db: e.t.db, redis: e.redis, now: () => now, transport: { deliver: async () => {} }, tasks: { create: async () => {}, cancel: async () => {} } };
});
afterAll(async () => {
  await e.close();
});

async function user(name: string) {
  const [u] = await e.t.db.insert(users).values({ name, onboardingStep: 'done', createdAt: new Date('2026-01-01T00:00:00Z') }).returning({ id: users.id });
  await e.t.db.insert(pickles).values({ userId: u!.id, name: `${name}피클` });
  return u!.id;
}

async function errand() {
  const [a, b] = [await user('지은'), await user('민수')];
  await e.t.db.insert(contacts).values([
    { userId: a, peerUserId: b, alias: '민수' },
    { userId: b, peerUserId: a, alias: '지은', level: 'acquaintance' },
  ]);
  const r = await openErrand(deps, { requesterId: a, responderId: b, quote: '민수한테 저녁 되는지 물어봐' });
  if (!r.ok) throw new Error(r.reason);
  return { a, b, id: r.errandId };
}

const reply = (text: string) => toolReply([{ id: 'c', name: 'reply', input: { text } }]);
const blockedBy = (word: string) => (prompt: string) => JSON.stringify({ blocked: prompt.includes(word) ? 'commit' : 'none' });

function speaker(handler: (p: Prompt, n: number) => unknown, guard = blockedBy('갈게')) {
  const scripted = scriptedRouter(handler, guard);
  return { ...scripted, speaker: createSpeaker({ db: e.t.db, redis: e.redis, router: scripted.router, log: () => {} }) };
}

/** 말 하나를 만들고 쓴다. */
async function turn(id: string, s: ReturnType<typeof speaker>) {
  const t = (await beginTurn(deps, id))!;
  const action = await s.speaker.speak(t, now);
  expect(await commitTurn(deps, t, action)).toEqual({ result: 'ok' });
  return action;
}

describe('말하는 쪽', () => {
  it('역할과 차례에 따라 도구와 문맥이 다르다', async () => {
    const { b, id } = await errand();
    await e.t.db.insert(facts).values({ userId: b, text: '커피를 좋아해', category: 'hobby', minLevel: 'acquaintance' });
    const s = speaker((_p, n) => reply(n === 1 ? '저녁 되세요?' : '네'));
    await turn(id, s);
    expect(s.seen[0]!.tools).toEqual(['reply', 'ask_owner']);
    expect(s.seen[0]!.json).toContain('[주인의 부탁]');
    await turn(id, s);
    expect(s.seen[1]!.tools).toEqual(['reply', 'ask_owner', 'propose', 'request_owner_action']);
    expect(s.seen[1]!.system).toContain('커피를 좋아해');
    expect(s.seen[1]!.json).toContain('[상대 피클] 저녁 되세요?');
    expect(s.seen[1]!.json).not.toContain('[주인의 부탁]');
    expect((await e.t.db.select().from(peerMessages).where(eq(peerMessages.errandId, id))).length).toBe(2);
  });

  it('막히면 한 번 다시 만들고, 또 막히면 주인에게 묻는다', async () => {
    const { id } = await errand();
    const once = speaker((_p, n) => reply(n === 1 ? '갈게' : '되세요?'));
    const t = (await beginTurn(deps, id))!;
    expect(await once.speaker.speak(t, now)).toEqual({ kind: 'reply', text: '되세요?' });
    expect(once.seen[1]!.json).toContain('까닭: commit');

    const twice = speaker(() => reply('갈게'));
    expect(await twice.speaker.speak(t, now)).toEqual({ kind: 'ask_owner', question: BLOCKED_QUESTION });
    expect(twice.seen).toHaveLength(2);
  });

  it('도구를 안 쓰거나 호출이 실패하면 보내지 않는다', async () => {
    const { id } = await errand();
    const t = (await beginTurn(deps, id))!;
    expect(await speaker(() => textReply('안녕')).speaker.speak(t, now)).toEqual({ kind: 'failed' });
    expect(await speaker(() => new Error('down')).speaker.speak(t, now)).toEqual({ kind: 'failed' });
    expect(await speaker(() => reply('되세요?'), () => '검사 결과 아님').speaker.speak(t, now)).toEqual({ kind: 'failed' });
  });

  it('목록에 걸린 주인의 답은 넣지 않고 한 번 알린다', async () => {
    const { a, id } = await errand();
    await e.t.db.insert(neverItems).values({ userId: a, text: '병원' });
    const s = speaker((_p, n) => (n === 1 ? toolReply([{ id: 'q', name: 'ask_owner', input: { question: '언제 돼?' } }]) : reply('저녁 되세요?')));
    await turn(id, s);
    const [q] = await e.t.db.select().from(peerQuestions).where(eq(peerQuestions.errandId, id));
    expect(await answerQuestion(deps, a, q!.id, '병원 다녀와서')).toEqual({ result: 'ok' });
    const t = (await beginTurn(deps, id))!;
    await s.speaker.speak(t, now);
    await s.speaker.speak(t, now);
    expect(s.seen.at(-1)!.json).not.toContain('병원');
    expect(s.seen.at(-1)!.json).toContain('답하지 않았습니다');
    const notices = await e.t.db.select().from(messages).where(eq(messages.userId, a));
    expect(notices.map((m) => m.body)).toEqual([{ text: WITHHELD_NOTICE }]);
  });
});
