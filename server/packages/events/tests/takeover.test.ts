import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, permissionRequests, tasks, users } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { LIVE_KILL_CHANNEL, liveConnKey, takeoverChannel } from '@pickle/protocol';
import { claimTakeover, closeTakeover, createRedis, createTakeoverTx, createTaskCard, extendTakeover, permissionChannel, readTakeover } from '../src/index.js';
import { FAKE_LIVE_CONNECTION, fakeTakeoverWorker } from '../src/testing.js';

let t: TestDb;
const redis = createRedis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  redis.disconnect();
  await t.drop();
});

/** `drive` 가 없으면 조작 시간을 적지 않은 요청(열이 생기기 전)이고, 부를 때 주는 값을 쓴다. */
async function takeover(o: { capSeconds?: number; drive?: number } = {}) {
  const userId = (await t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id }))[0]!.id;
  const taskId = (await t.db.insert(tasks).values({ userId, title: '예약' }).returning({ id: tasks.id }))[0]!.id;
  const taskCard = await createTaskCard(t.db, redis, { userId, taskId, state: { title: '예약', status: 'running', currentLabel: null, startedAt: null, finishedAt: null, steps: [] } });
  const made = await t.db.transaction((tx) =>
    createTakeoverTx(tx, { userId, taskId, callId: 'call-1', host: 'shop.example', reason: '캡차가 나왔어요', capAt: new Date(Date.now() + (o.capSeconds ?? 3600) * 1000), holdSeconds: 600, driveSeconds: o.drive ?? 900 }),
  );
  if (o.drive === undefined) await t.db.update(permissionRequests).set({ takeoverDriveSeconds: null }).where(eq(permissionRequests.id, made.requestId));
  return { userId, taskId, requestId: made.requestId, cardId: made.card.cardId, taskCardId: taskCard.cardId };
}

/** 마감을 DB 시계로 당긴다(기다리지 않는다). */
const holdIn = (requestId: string, ms: number) =>
  t.db.update(permissionRequests).set({ holdUntil: sql`now() + make_interval(secs => ${ms / 1000}::double precision)` }).where(eq(permissionRequests.id, requestId));
const cardState = async (id: string) => (await t.db.select({ state: cards.state }).from(cards).where(eq(cards.id, id)))[0]!.state as Record<string, unknown>;
const claim = (o: { userId: string; requestId: string }, driveSeconds = 900) => claimTakeover(t.db, redis, { userId: o.userId, requestId: o.requestId, driveSeconds });
const timeout = (requestId: string) => closeTakeover(t.db, redis, { requestId, result: 'timeout' });

describe('넘겨받기', () => {
  it('처음은 마감을 늘리고 카드를 한 번 「조작 중」으로 바꾸며, 다시 붙으면 session 만 올린다', async () => {
    const o = await takeover();
    expect(await cardState(o.cardId)).toMatchObject({ status: 'open', holdUntil: expect.any(String) });
    const first = (await claim(o))!;
    expect(first).toMatchObject({ taskId: o.taskId, session: 1, capped: false });
    expect(first.remainingMs).toBeGreaterThan(890_000);
    expect(await cardState(o.cardId)).toMatchObject({ status: 'open', holdUntil: null });
    expect(await cardState(o.taskCardId)).toMatchObject({ currentLabel: '직접 조작 중' });
    const again = (await claim(o, 3000))!;
    expect(again.session).toBe(2);
    expect(again.remainingMs).toBeLessThanOrEqual(first.remainingMs);
  });

  it('동시에 넘겨받으면 하나만 처음이고 나머지는 다시 붙기다', async () => {
    const o = await takeover();
    const got = await Promise.all([claim(o), claim(o)]);
    expect(got.map((g) => g!.session).sort()).toEqual([1, 2]);
  });

  it('마감이 지났거나 남의 요청이면 넘겨받지 못하고 timeout 이 닫는다', async () => {
    const o = await takeover();
    const other = await takeover();
    expect(await claim({ userId: other.userId, requestId: o.requestId })).toBeNull();
    await holdIn(o.requestId, -1);
    expect(await claim(o)).toBeNull();
    expect(await timeout(o.requestId)).not.toBeNull();
    expect(await cardState(o.cardId)).toMatchObject({ status: 'expired', doneText: '시간이 지나 닫았어요' });
    expect(await readTakeover(t.db, o.requestId)).toMatchObject({ status: 'answered', result: 'timeout' });
  });
});

describe('늘리기', () => {
  const extend = (requestId: string, session: number, idleMs: number, driveSeconds = 900) => extendTakeover(t.db, redis, { requestId, session, idleMs, driveSeconds });

  it('마지막 조작부터 세고, 줄이지 않으며, capAt 에서 멈춘다', async () => {
    const o = await takeover({ capSeconds: 1200 });
    expect(await extend(o.requestId, 0, 0)).toBeNull(); // 아직 넘겨받지 않았다
    await claim(o, 700);
    const grown = (await extend(o.requestId, 1, 100_000, 1000))!;
    expect(grown.remainingMs).toBeGreaterThan(890_000);
    expect(grown.remainingMs).toBeLessThanOrEqual(900_000);
    expect((await extend(o.requestId, 1, 0, 10))!.remainingMs).toBeGreaterThan(890_000);
    expect(await extend(o.requestId, 1, 0, 5000)).toMatchObject({ capped: true });
    await holdIn(o.requestId, -1);
    expect(await extend(o.requestId, 1, 0)).toBeNull();
  });

  it('만들 때 적은 조작 시간을 넘겨받기와 늘리기가 끝까지 쓴다', async () => {
    const o = await takeover({ drive: 1200 });
    const first = (await claim(o, 30))!;
    expect(first.driveSeconds).toBe(1200);
    expect(first.remainingMs).toBeGreaterThan(1_190_000);
    await holdIn(o.requestId, 60_000);
    expect((await extend(o.requestId, 1, 0, 30))!.remainingMs).toBeGreaterThan(1_190_000);
  });

  it('옛 세션과 닫힌 요청은 거절한다', async () => {
    const o = await takeover();
    await claim(o);
    await claim(o);
    expect(await extend(o.requestId, 1, 0)).toBeNull();
    expect(await extend(o.requestId, 2, 0)).not.toBeNull();
    await closeTakeover(t.db, redis, { requestId: o.requestId, result: 'cancelled' });
    expect(await extend(o.requestId, 2, 0)).toBeNull();
  });

  it('만료와 겹쳐도 둘 다 이기지는 않는다', async () => {
    const all = await Promise.all(Array.from({ length: 8 }, () => takeover()));
    for (const o of all) await claim(o);
    await Promise.all(
      all.map(async (o, i) => {
        await holdIn(o.requestId, (i - 2) * 3);
        const [grown, closed] = await Promise.all([extend(o.requestId, 1, 0), timeout(o.requestId)]);
        expect(grown !== null && closed !== null).toBe(false);
        if (grown) expect(await readTakeover(t.db, o.requestId)).toMatchObject({ status: 'open' });
      }),
    );
  });
});

describe('닫기', () => {
  it('동시에 온 답은 하나만 이기고, 마감 전의 timeout 은 지며, 대기 job 과 live 에 알린다', async () => {
    const o = await takeover();
    expect(await timeout(o.requestId)).toBeNull();
    const sub = redis.duplicate();
    const got: string[] = [];
    // live:kill 은 Redis 전체에서 하나라 함께 도는 다른 패키지의 시험이 보낸 것도 온다.
    sub.on('message', (ch: string, id: string) => {
      if (id === o.requestId) got.push(ch);
    });
    await sub.subscribe(permissionChannel(o.taskId), LIVE_KILL_CHANNEL);

    const answers = await Promise.all(
      (['done', 'dismissed'] as const).map((result) => closeTakeover(t.db, redis, { requestId: o.requestId, userId: o.userId, result, answeredBy: 'app' })),
    );
    expect(answers.filter(Boolean)).toHaveLength(1);
    const { result } = (await readTakeover(t.db, o.requestId))!;
    expect(await cardState(o.cardId)).toMatchObject({ status: result === 'done' ? 'done' : 'closed', holdUntil: null });
    expect(await cardState(o.taskCardId)).toMatchObject({ currentLabel: '답을 받았어요' });
    await expect.poll(() => got.sort()).toEqual([LIVE_KILL_CHANNEL, permissionChannel(o.taskId)].sort());
    sub.disconnect();
  });

  it('capAt 에 닿아 만료하면 카드 글이 다르다', async () => {
    const o = await takeover({ capSeconds: 60 });
    await t.db.update(permissionRequests).set({ takeover: sql`jsonb_set(takeover, '{capAt}', to_jsonb(now() - interval '1 second'))`, holdUntil: sql`now() - interval '1 second'` }).where(eq(permissionRequests.id, o.requestId));
    await timeout(o.requestId);
    expect(await cardState(o.cardId)).toMatchObject({ status: 'expired', doneText: '컴퓨터를 더 켜 둘 수 없어 닫았어요' });
  });
});

describe('가짜 worker', () => {
  it('prepare 를 받으면 연결 정보를 쓴다', async () => {
    const fake = await fakeTakeoverWorker(redis, 'req-1');
    await redis.publish(takeoverChannel('req-1'), 'prepare');
    await expect.poll(() => redis.get(liveConnKey('req-1'))).toBe(JSON.stringify(FAKE_LIVE_CONNECTION));
    fake.close();
    await redis.del(liveConnKey('req-1'));
  });
});
