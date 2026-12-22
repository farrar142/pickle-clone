import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, events, tasks, users } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { applyOps, createRedis, createTaskCard, getCardSnapshot, patchCard, Subscriber, type Envelope, type TaskCardState } from '../src/index.js';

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
const newTask = async (userId: string) => (await t.db.insert(tasks).values({ userId, title: '조사' }).returning({ id: tasks.id }))[0]!.id;
const state: TaskCardState = { title: '조사', status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };

describe('작업 카드 이벤트', () => {
  it('카드 말풍선·card.created·card.patch 가 번호 순서대로 나가고 카드 행의 eventSeq 가 마지막 번호를 따라간다', async () => {
    const userId = await newUser();
    const taskId = await newTask(userId);
    const got: Envelope[] = [];
    await subscriber.subscribe(userId, (env) => got.push(env));

    const c = await createTaskCard(t.db, redis, { userId, taskId, state });
    expect(c.created).toBe(true);
    expect(c.eventSeq).toBe(2); // 1: message.created, 2: card.created
    const p1 = await patchCard(t.db, redis, { userId, cardId: c.cardId, ops: [{ op: 'replace', path: '/status', value: 'running' }, { op: 'add', path: '/steps/-', value: { seq: 1, tool: 'browser_open', label: 'a' } }] });
    const p2 = await patchCard(t.db, redis, { userId, cardId: c.cardId, ops: [{ op: 'replace', path: '/currentLabel', value: 'b' }] });
    expect([p1, p2]).toEqual([3, 4]);

    const snap = await getCardSnapshot(t.db, userId, c.cardId);
    expect(snap).toMatchObject({ bundleRef: 'task-card@3', eventSeq: 4, state: { status: 'running', currentLabel: 'b', steps: [{ seq: 1, label: 'a' }] } });

    await expect.poll(() => got.length).toBe(4);
    expect(got.map((g) => [g.id, g.type])).toEqual([[1, 'message.created'], [2, 'card.created'], [3, 'card.patch'], [4, 'card.patch']]);
    expect(got[0]!.payload).toMatchObject({ message: { kind: 'card', role: 'pickle', body: { cardId: c.cardId, bundleRef: 'task-card@3' } } });
    expect(got[1]!.payload).toMatchObject({ cardId: c.cardId, messageId: c.messageId, bundleRef: 'task-card@3', state });
    // 스냅샷 + 이후 패치 = 최종 상태, 재생(events 표)에서도 같다
    const rows = await t.db.select().from(events).where(eq(events.userId, userId));
    expect(rows.map((r) => r.seq).sort()).toEqual([1, 2, 3, 4]);
  });

  it('같은 작업에 카드를 또 만들면 있던 카드를 돌려주고 이벤트를 더 쓰지 않는다', async () => {
    const userId = await newUser();
    const taskId = await newTask(userId);
    const a = await createTaskCard(t.db, redis, { userId, taskId, state });
    const b = await createTaskCard(t.db, redis, { userId, taskId, state });
    expect(b).toMatchObject({ cardId: a.cardId, created: false });
    expect(await t.db.select().from(events).where(eq(events.userId, userId))).toHaveLength(2);
  });

  it('같은 카드에 동시에 패치해도 번호와 상태 반영 순서가 같다', async () => {
    const userId = await newUser();
    const taskId = await newTask(userId);
    const c = await createTaskCard(t.db, redis, { userId, taskId, state });
    const seqs = await Promise.all(Array.from({ length: 6 }, (_, i) => patchCard(t.db, redis, { userId, cardId: c.cardId, ops: [{ op: 'add', path: '/steps/-', value: { seq: i, tool: 't', label: `s${i}` } }] })));
    expect(new Set(seqs).size).toBe(6);
    const [row] = await t.db.select().from(cards).where(eq(cards.id, c.cardId));
    expect(row!.eventSeq).toBe(Math.max(...seqs));
    expect((row!.state as TaskCardState).steps).toHaveLength(6);
  });

  it('남의 카드는 스냅샷이 없다', async () => {
    const userId = await newUser();
    const other = await newUser();
    const c = await createTaskCard(t.db, redis, { userId, taskId: await newTask(userId), state });
    expect(await getCardSnapshot(t.db, other, c.cardId)).toBeNull();
  });
});

describe('applyOps', () => {
  it('add·replace·remove 를 적용하고 입력은 바꾸지 않는다', () => {
    const s = { a: { b: 1 }, list: [1, 2] };
    const r = applyOps(s, [{ op: 'replace', path: '/a/b', value: 2 }, { op: 'add', path: '/list/-', value: 3 }, { op: 'add', path: '/list/0', value: 0 }, { op: 'remove', path: '/list/1' }, { op: 'add', path: '/x~1y', value: true }]);
    expect(r).toEqual({ a: { b: 2 }, list: [0, 2, 3], 'x/y': true });
    expect(s).toEqual({ a: { b: 1 }, list: [1, 2] });
  });
  it('없는 경로·배열 범위 밖·지원하지 않는 연산은 오류', () => {
    expect(() => applyOps({}, [{ op: 'replace', path: '/a/b', value: 1 }])).toThrow();
    expect(() => applyOps({ l: [] }, [{ op: 'add', path: '/l/3', value: 1 }])).toThrow();
    expect(() => applyOps({ a: 1 }, [{ op: 'move', path: '/b', from: '/a' }])).toThrow();
  });
});
