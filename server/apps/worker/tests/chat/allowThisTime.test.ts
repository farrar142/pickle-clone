// 명세 16 §3 「이번 일에만」.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contacts, neverItems, peerErrands, tasks, users } from '@pickle/db';
import { beginTurn, openErrand, postMessage, type PeerDeps } from '@pickle/events';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { createSpeaker } from '@pickle/core/peer/speaker.js';
import { runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n), () => JSON.stringify({ blocked: 'none' }));
const deps = (): PeerDeps => ({ db: e.t.db, redis: e.redis, now: () => new Date('2026-12-23T00:00:00Z'), transport: { deliver: async () => {} }, tasks: { create: async () => {}, cancel: async () => {} } });

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

async function setup() {
  const [a, b] = [await newSettingUser(e), await newSettingUser(e)];
  for (const id of [a, b]) await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, id));
  await e.t.db.update(users).set({ createdAt: new Date('2026-01-01T00:00:00Z') }).where(eq(users.id, a));
  await e.t.db.insert(contacts).values([{ userId: a, peerUserId: b, alias: '민수' }, { userId: b, peerUserId: a, alias: '지은', level: 'acquaintance' }]);
  const r = await openErrand(deps(), { requesterId: a, responderId: b, quote: '민수랑 약속 잡아 줘' });
  if (!r.ok) throw new Error(r.reason);
  return { a, errandId: r.errandId };
}
let said = 0;
const run = createTurnRunner(scripted.router, {});
const ask = async (userId: string, text: string, id: string, quote = text) => {
  handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('응') : toolReply([{ id: 'c', name: 'allow_this_time', input: { id, quote } }]));
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `al${(said += 1)}` });
  await run({ db: e.t.db, redis: e.redis }, userId, message.id);
};
const allowed = async (errandId: string) => (await e.t.db.select().from(peerErrands).where(eq(peerErrands.id, errandId)))[0]!.allowQuote;

describe('이번 일에만', () => {
  it('그 용건에만 사용자의 말을 적고 말하는 쪽의 프롬프트에 싣는다', async () => {
    const { a, errandId } = await setup();
    const words = '이번 약속 정할 때는 다음 주에 이사한다고 말해도 돼';
    await ask(a, words, errandId);
    expect(await allowed(errandId)).toBe(words);
    handler = () => toolReply([{ id: 'r', name: 'reply', input: { text: '저녁 되세요?' } }]);
    await createSpeaker({ db: e.t.db, redis: e.redis, router: scripted.router, log: () => {} }).speak((await beginTurn(deps(), errandId))!, new Date('2026-12-23T00:00:00Z'));
    expect(scripted.seen.at(-1)!.system).toContain(words);
  });

  it('말에 없는 quote, 말하지 않는 것이 든 말, 남의 용건은 적지 않는다', async () => {
    const { a, errandId } = await setup();
    const other = await setup();
    await e.t.db.insert(neverItems).values({ userId: a, text: '이사한다' });
    await ask(a, '안녕', errandId, '말해도 돼');
    await ask(a, '이번에는 이사한다고 말해도 돼', errandId);
    expect(scripted.seen.at(-1)!.json).toContain('말하지 않는 것');
    await ask(a, '이번에는 점심만 된다고 말해도 돼', other.errandId);
    expect(await allowed(errandId)).toBeNull();
    expect(await allowed(other.errandId)).toBeNull();
  });

  it('도는 작업 하나에도 적는다', async () => {
    const { a } = await setup();
    const [task] = await e.t.db.insert(tasks).values({ userId: a, title: '문의 남기기', status: 'running' }).returning();
    await ask(a, '이번 문의에는 이사한다고 말해도 돼', task!.id);
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, task!.id)))[0]!.allowQuote).toBe('이번 문의에는 이사한다고 말해도 돼');
  });

  it('작업의 답에도 어느 연락처에게든 말하지 않기로 한 줄은 싣지 않는다', async () => {
    const { a } = await setup();
    const [contact] = await e.t.db.select({ id: contacts.id }).from(contacts).where(eq(contacts.userId, a));
    await e.t.db.insert(neverItems).values({ userId: a, contactId: contact!.id, text: '이사' });
    const { taskId } = await seedTask(e, a, []);
    await e.t.db.update(tasks).set({ allowQuote: '이번에는 이사한다고 말해도 돼\n점심만 된다고 말해도 돼' }).where(eq(tasks.id, taskId));
    handler = () => textReply('남겼어요');
    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer() }, taskId);
    const { system } = scripted.seen.at(-1)!;
    expect(system).toContain('점심만 된다고');
    expect(system).not.toContain('이사한다고');
  });
});
