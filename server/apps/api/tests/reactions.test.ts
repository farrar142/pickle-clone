// 명세 21 §16.1: 메시지의 이모지 반응과 답장 라벨.
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { events, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

async function newUser(): Promise<Session> {
  const s = await newSession(h);
  await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, s.user.id));
  return s;
}
const post = async (s: Session, role: 'user' | 'pickle', text: string, replyTo?: string) =>
  (await postMessage(h.t.db, h.redis, { userId: s.user.id, role, kind: 'text', body: { text }, ...(replyTo ? { replyTo } : {}) })).message;
const react = (s: Session, id: string, emoji: string, on = true) => h.app.inject({ method: 'PUT', url: `/v1/messages/${id}/reactions`, headers: bearer(s), payload: { emoji, on } });
const list = async (s: Session) => (await h.app.inject({ method: 'GET', url: '/v1/messages', headers: bearer(s) })).json().messages;

describe('반응', () => {
  it('달고 떼면 말에 남고 다른 기기에 알린다', async () => {
    const me = await newUser();
    const m = await post(me, 'pickle', '다녀왔어요');
    expect((await react(me, m.id, '👍')).statusCode).toBe(200);
    expect((await react(me, m.id, '👨‍👩‍👧')).json().body.reactions).toEqual(['👍', '👨‍👩‍👧']);
    await react(me, m.id, '👍'); // 같은 것을 또 달아도 하나다
    await react(me, m.id, '👨‍👩‍👧', false);
    expect((await list(me))[0].body).toEqual({ text: '다녀왔어요', reactions: ['👍'] });
    const all = await h.t.db.select().from(events).where(eq(events.userId, me.user.id)).orderBy(asc(events.seq));
    expect(all.map((e) => e.type)).toEqual(['message.created', 'message.updated', 'message.updated', 'message.updated']);
    expect(all.at(-1)!.payload).toMatchObject({ message: { id: m.id, seq: m.seq, body: { reactions: ['👍'] } } });
  });

  it('남의 말에는 못 달고 이모지가 아닌 것은 받지 않는다', async () => {
    const [me, other] = [await newUser(), await newUser()];
    const mine = await post(me, 'user', '내 말');
    expect((await react(other, mine.id, '👍')).statusCode).toBe(404);
    for (const bad of ['a', '👍👍', '', '1']) expect((await react(me, mine.id, bad)).statusCode).toBe(400);
    for (const good of ['🇰🇷', '1️⃣', '👍🏽']) expect((await react(me, mine.id, good)).statusCode).toBe(200);
  });

  it('답장 인용은 누가 한 말인지 알려 준다', async () => {
    const me = await newUser();
    const q = await post(me, 'pickle', '몇 시에 갈까요');
    expect((await post(me, 'user', '세 시', q.id)).replyTo).toMatchObject({ role: 'pickle', text: '몇 시에 갈까요' });
  });
});
