import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { events, users } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { createRedis, postMessage, Subscriber, type Envelope } from '../src/index.js';

let t: TestDb;
const redis = createRedis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');
const subscriber = new Subscriber(redis.duplicate());

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await subscriber.close();
  redis.disconnect();
  await t.drop();
});

const newUser = async () => (await t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id }))[0]!.id;

describe('postMessage', () => {
  it('메시지·이벤트·발행이 같은 번호를 쓰고 같은 clientId 는 한 줄만 남긴다', async () => {
    const userId = await newUser();
    const got: Envelope[] = [];
    let notify!: () => void;
    const wait = new Promise<void>((r) => (notify = r));
    await subscriber.subscribe(userId, (env) => {
      got.push(env);
      notify();
    });
    const first = await postMessage(t.db, redis, { userId, role: 'user', kind: 'text', body: { text: '안녕' }, clientId: 'c1' });
    const again = await postMessage(t.db, redis, { userId, role: 'user', kind: 'text', body: { text: '안녕' }, clientId: 'c1' });
    expect(first.created).toBe(true);
    expect(again).toMatchObject({ created: false, message: { id: first.message.id, seq: 1 } });
    await wait;
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: 1, type: 'message.created', payload: { message: { id: first.message.id, seq: 1 } } });
    const evs = await t.db.select().from(events).where(eq(events.userId, userId));
    expect(evs).toHaveLength(1);
    expect(evs[0]!.payload).toEqual(got[0]!.payload);
  });
});
