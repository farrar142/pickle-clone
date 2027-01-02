import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeComputerHost, FakeLiveStream, FakeTakeoverScreen } from '@pickle/computer/testing';
import { TAKEOVER_ALONE_TEXT, TAKEOVER_CHANGED_TEXT, TAKEOVER_DONE_CLOSING_TEXT, TAKEOVER_DONE_TEXT, USER_TAKEOVER_DISMISSED_TEXT, USER_TAKEOVER_DONE_TEXT, USER_TAKEOVER_SKIPPED_TEXT, TAKEOVER_TIMEOUT_TEXT, COMPUTER_CLOSED_TEXT } from '@pickle/agent';
import { cards, messages, permissionRequests, tasks, type TakeoverData, serverLimits } from '@pickle/db';
import { claimTakeover, closeTakeover, createTakeoverTx, permissionChannel, savedLimits, type TaskCardState } from '@pickle/events';
import { storeLimits } from '@pickle/events/testing';
import { LIVE_KILL_CHANNEL, liveConnKey, liveHostKey, liveLeaseKey, takeoverChannel, TAKEOVER_PREPARE, TAKEOVER_IDLE, TAKEOVER_VIEWING, liveAskKey, LIVE_ASK_FULL, TAKEOVER_DEFAULTS } from '@pickle/protocol';
import { resumeTask, runTask, type TaskDeps } from '../../src/run/task.js';
import { interruptTask } from '@pickle/core/task/interrupt.js';
import { closeOrphanTakeovers } from '../../src/run/recovery.js';
import { DEFAULT_PERMISSION_LIMITS, isResumable, openWait, type PermissionLimits } from '@pickle/core/task/permission.js';
import { purchaseApproval } from '@pickle/core/purchase/purchase.js';
import { openTakeover, takeoverCap, TAKEOVER_QUEUED_LABEL, TAKEOVER_WAITING_LABEL, type LiveDeps } from '../../src/task/takeover.js';
import { taskRunLock } from '../../src/run/userLocks.js';
import { computerUserLock, startWorkers, BEHIND_QUEUED_LABEL } from '../../src/workers.js';
import { SLOT_QUEUED_LABEL, slotKeeper } from '../../src/run/slots.js';
import { noopPush, type PermissionPush } from '@pickle/core/notify/push.js';
import { deferred, FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

/** 화면을 넘길 수 있는 가짜 컴퓨터. 컨테이너 남은 나이와 살아 있는지를 시험이 고른다. */
class LiveComputer extends FakeComputer {
  screen = new FakeTakeoverScreen();
  lifeMs = 60 * 60_000;
  dead = false;
  blocked = 0;
  /** `alive` 를 물을 때마다 불린다(대기 루프가 한 바퀴 돌 때). */
  onAlive: () => void = () => {};
  override async open(o: { taskId: string }) {
    const session = await super.open(o);
    return {
      ...session,
      alive: async () => (this.onAlive(), !this.dead),
      takeover: { endpoint: { host: 'computer', cdpPort: 1, apiPort: 2, expiresAt: new Date(Date.now() + this.lifeMs).toISOString() }, screen: this.screen },
    };
  }
}

let e: Env;
let computer: LiveComputer;
let host: FakeComputerHost;
let stream: FakeLiveStream;
let handler: (p: Prompt, n: number) => unknown = () => textReply('끝');
const scripted = scriptedRouter((p, n) => handler(p, n));
const pushed: PermissionPush[] = [];
const push = { ...noopPush, sendPermissionRequest: async (p: PermissionPush) => void pushed.push(p) };

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});
beforeEach(async () => {
  // 앞 시험이 남긴 열린 요청이 칸을 차지하지 않게.
  await e.t.db.update(permissionRequests).set({ status: 'answered', containerReleasedAt: new Date() });
  computer = new LiveComputer();
  host = new FakeComputerHost();
  stream = new FakeLiveStream();
  pushed.length = 0;
  scripted.seen.length = 0;
});

const live = (over: Partial<LiveDeps> = {}): LiveDeps => ({ host, stream, holdSeconds: 600, driveSeconds: 600, ...over });
const deps = (over: Partial<TaskDeps> = {}): TaskDeps => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, push, live: live(), permission: { maxHolding: 100, slots: 101 }, ...over });
const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const requestsOf = (taskId: string) => e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(permissionRequests.createdAt);
const cardOf = async (taskId: string) => (await e.t.db.select().from(cards).where(eq(cards.taskId, taskId))).find((c) => !c.requestId)!.state as TaskCardState;
const takeover = (id = 't1') => ({ id, name: 'request_takeover', input: { reason: '사람인지 확인하는 화면이에요' } });
/** 작업을 돌려 넘기기 카드가 뜰 때까지 기다린다. */
const start = async (over: Partial<TaskDeps> = {}) => {
  const userId = await newSettingUser(e);
  const { taskId } = await seedTask(e, userId, [SEARCH]);
  const c = await collectEvents(e, userId);
  const done = runTask(deps(over), taskId);
  await c.until(() => c.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'takeover-card@1'));
  const [request] = await requestsOf(taskId);
  return { userId, taskId, done, c, requestId: request!.id };
};
const answer = (requestId: string, result: 'done' | 'dismissed') => closeTakeover(e.t.db, e.redis, { requestId, result, answeredBy: 'app' });
const toolResults = () => scripted.seen.at(-1)!.json;
/** 키가 [check] 를 만족할 때까지: 상대가 쓰는 것을 되풀이 읽는다(고정 대기 없이). */
const eventually = async <T>(check: () => Promise<T | null | undefined | false>): Promise<T> => {
  for (;;) {
    const v = await check();
    if (v) return v;
    await new Promise<void>((r) => setImmediate(r));
  }
};
const listen = async (channel: string) => {
  const sub = e.redis.duplicate();
  const got: string[] = [];
  sub.on('message', (_c, m: string) => got.push(m));
  await sub.subscribe(channel);
  return { got, close: () => sub.disconnect() };
};

import { viewWatch } from '../../src/task/liveView.js';

describe('직접 조작', () => {
  it('카드·알림을 내고, prepare 에 영상을 켜고, 「다 했어요」 뒤 같은 화면에서 영상을 끄고 가린 채 이어 간다', async () => {
    handler = (p) => (p.json.includes(TAKEOVER_DONE_TEXT) ? textReply('확인했어요') : toolReply([takeover(), { id: 'b1', name: 'browser_read', input: {} }]));
    const w = await start();
    expect(await taskRow(w.taskId)).toMatchObject({ status: 'awaiting_permission' });
    expect(await cardOf(w.taskId)).toMatchObject({ status: 'awaiting_permission', currentLabel: TAKEOVER_WAITING_LABEL });
    await eventually(async () => pushed.length === 1);
    expect(pushed[0]).toMatchObject({ userId: w.userId, requestId: w.requestId, taskId: w.taskId, title: '직접 해야 하는 단계가 있어요', input: true });
    expect(scripted.seen[0]!.tools).toContain('request_takeover');
    expect(scripted.seen[0]!.system).toContain('request_takeover 를 부른다');
    expect(computer.screen.started).toBe(1);

    const calls = scripted.seen.length;
    const runs = computer.runs.length;
    await eventually(() => e.redis.get(liveLeaseKey(w.requestId)));
    expect(await e.redis.get(liveHostKey(w.requestId))).toBe('shop.example');
    await eventually(async () => (await e.redis.publish(takeoverChannel(w.requestId), TAKEOVER_PREPARE), (await e.redis.get(liveConnKey(w.requestId)))?.includes('ready')));
    expect(host.attached.has(w.taskId)).toBe(true);
    expect(stream.running).toBe(true);
    computer.screen.navigate('pay.example');
    await eventually(async () => (await e.redis.get(liveHostKey(w.requestId))) === 'pay.example');
    await claimTakeover(e.t.db, e.redis, { userId: w.userId, requestId: w.requestId, driveSeconds: 600 });
    // 조작 동안 모델도 컴퓨터 도구도 돌지 않는다.
    expect([scripted.seen.length, computer.runs.length]).toEqual([calls, runs]);

    await answer(w.requestId, 'done');
    await w.done;
    expect(toolResults()).toContain(TAKEOVER_ALONE_TEXT);
    expect(computer.runs.map((r) => r.tool)).toEqual(['browser_open']);
    expect(computer.opened).toHaveLength(1);
    expect(computer.screen.finished).toBe(1);
    expect(stream.running).toBe(false);
    expect(host.attached.size).toBe(0);
    expect(await e.redis.exists(liveConnKey(w.requestId), liveLeaseKey(w.requestId), liveHostKey(w.requestId))).toBe(0);
    expect(await taskRow(w.taskId)).toMatchObject({ status: 'succeeded' });
    expect((await cardOf(w.taskId)).declined).toBeUndefined();
    expect(await isResumable(e.t.db, w.taskId, w.requestId)).toBe(false);
  });

  it('「그만두기」 는 컨테이너를 남기고, 다시 넘길 수 있다(횟수 제한 없음). 카드는 「그만뒀어요」', async () => {
    let turns = 0;
    handler = () => (++turns <= 4 ? toolReply([takeover(`t${turns}`)]) : textReply('못 했어요'));
    const w = await start();
    await answer(w.requestId, 'dismissed');
    for (let n = 2; n <= 4; n++) {
      const next = await eventually(async () => (await requestsOf(w.taskId)).find((r) => r.status === 'open'));
      await answer(next.id, 'dismissed');
    }
    await w.done;
    expect(await requestsOf(w.taskId)).toHaveLength(4);
    expect(computer.screen.finished).toBe(4);
    expect(computer.opened).toHaveLength(1);
    const card = await cardOf(w.taskId);
    expect([card.declined, card.unable]).toEqual([true, undefined]);
  });

  it('시간이 지나면 컨테이너를 지우고 컴퓨터 도구 없이 마무리한다. 카드는 「못 함」', async () => {
    handler = (p) => (p.json.includes(COMPUTER_CLOSED_TEXT) ? textReply('직접 해 주셔야 하는데 시간이 지났어요') : p.json.includes(TAKEOVER_TIMEOUT_TEXT) ? toolReply([{ id: 'b1', name: 'browser_read', input: {} }]) : toolReply([takeover()]));
    const w = await start();
    await e.t.db.update(permissionRequests).set({ holdUntil: sql`now()` }).where(eq(permissionRequests.id, w.requestId));
    await e.redis.publish(permissionChannel(w.taskId), w.requestId);
    await w.done;
    expect(computer.opened).toHaveLength(1);
    expect(computer.closed).toHaveLength(1);
    expect(computer.runs.map((r) => r.tool)).toEqual(['browser_open']);
    expect(await taskRow(w.taskId)).toMatchObject({ errorCode: 'unable', status: 'succeeded' });
    expect(await cardOf(w.taskId)).toMatchObject({ declined: true, unable: true });
    const [r] = await requestsOf(w.taskId);
    expect((r!.takeover as TakeoverData).result).toBe('timeout');
  });

  it('마감이 늘었으면 알림이 없어도 타이머에서 다시 읽고 내리지 않는다', async () => {
    handler = (p) => (p.json.includes(TAKEOVER_DONE_TEXT) ? textReply('끝') : toolReply([takeover()]));
    const w = await start({ live: live({ holdSeconds: 1 }), permission: { maxHolding: 100, slots: 101, pollMs: 100 } });
    // live 의 늘리기처럼 행만 늘린다(알림은 잃었다).
    await e.t.db.update(permissionRequests).set({ holdUntil: sql`now() + interval '10 minutes'` }).where(eq(permissionRequests.id, w.requestId));
    const rounds = deferred();
    let n = 0;
    computer.onAlive = () => void (++n >= 2 && rounds.resolve());
    await rounds.promise;
    expect((await requestsOf(w.taskId))[0]).toMatchObject({ status: 'open' });
    expect(computer.closed).toHaveLength(0);
    await answer(w.requestId, 'done');
    await w.done;
  });

  it('「다 했어요」 때 컨테이너를 곧 지워야 하면 닫고 내역 확인을 전한다', async () => {
    computer.lifeMs = 4 * 60_000;
    handler = (p) => (p.json.includes(TAKEOVER_DONE_CLOSING_TEXT) ? textReply('내역을 확인해 주세요') : toolReply([takeover()]));
    const w = await start({ live: live({ holdSeconds: 10, driveSeconds: 10 }) });
    await answer(w.requestId, 'done');
    await w.done;
    expect(toolResults()).toContain(TAKEOVER_DONE_CLOSING_TEXT);
    expect(computer.closed).toHaveLength(1);
    expect(await taskRow(w.taskId)).toMatchObject({ status: 'succeeded' });
  });

  it('영상을 못 끄면 컨테이너를 지우고 시간 넘김처럼 마무리한다', async () => {
    stream.stopError = 'neko 가 안 꺼진다';
    handler = (p) => (p.json.includes(TAKEOVER_TIMEOUT_TEXT) ? textReply('못 했어요') : toolReply([takeover()]));
    const w = await start();
    await answer(w.requestId, 'done');
    await w.done;
    expect(computer.screen.finished).toBe(0);
    expect(computer.closed).toHaveLength(1);
    expect(toolResults()).toContain(TAKEOVER_TIMEOUT_TEXT);
  });

  it('채팅의 그만두라는 말은 작업을 닫고 live 를 끊고 컨테이너를 지운다', async () => {
    handler = () => toolReply([takeover()]);
    const w = await start();
    const killed = await listen(LIVE_KILL_CHANNEL);
    expect(await interruptTask({ db: e.t.db, redis: e.redis }, { userId: w.userId, taskId: w.taskId, kind: 'cancel', text: '그만해' })).toBe(true);
    await w.done;
    await eventually(async () => killed.got.includes(w.requestId));
    killed.close();
    expect(await taskRow(w.taskId)).toMatchObject({ status: 'succeeded' });
    expect(await cardOf(w.taskId)).toMatchObject({ declined: true });
    expect(computer.closed).toHaveLength(1);
    expect((await requestsOf(w.taskId))[0]!.takeover).toMatchObject({ result: 'cancelled' });
  });

  it('일하는 동안 prepare 에 영상을 켜고, 넘기는 동안은 멈췄다가, 끝나면 컨테이너와 함께 정리한다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    const read = () => toolReply([{ id: 'b1', name: 'browser_read', input: {} }]);
    const first = deferred();
    const second = deferred();
    computer.gates.set(taskId, first);
    const turns = [toolReply([takeover()]), read()];
    handler = () => turns.shift() ?? textReply('끝');
    const c = await collectEvents(e, userId);
    const killed = await listen(LIVE_KILL_CHANNEL);
    const done = runTask(deps(), taskId);
    await eventually(async () => computer.runs.length === 1);
    expect(await e.redis.get(liveHostKey(taskId))).toBe('shop.example');
    expect(await e.redis.exists(liveLeaseKey(taskId))).toBe(1);
    expect(stream.running).toBe(false);
    await e.redis.publish(takeoverChannel(taskId), TAKEOVER_PREPARE);
    await eventually(async () => (await e.redis.get(liveConnKey(taskId)))?.includes('"ready"'));
    expect(stream.running).toBe(true);
    expect(host.attached.has(taskId)).toBe(true);
    // 보기는 화면을 건드리지 않는다.
    expect(computer.screen.started).toBe(0);

    computer.gates.set(taskId, second);
    first.resolve();
    await c.until(() => c.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'takeover-card@1'));
    expect(await e.redis.exists(liveLeaseKey(taskId))).toBe(0);
    expect(killed.got).toContain(taskId);
    expect(stream.running).toBe(false);

    await answer((await requestsOf(taskId))[0]!.id, 'done');
    await eventually(async () => computer.runs.length === 2);
    expect(await e.redis.exists(liveLeaseKey(taskId))).toBe(1);
    second.resolve();
    await done;
    killed.close();
    expect(await e.redis.exists(liveLeaseKey(taskId), liveHostKey(taskId), liveConnKey(taskId))).toBe(0);
    expect(host.attached.size).toBe(0);
  });

  const ask = (taskId: string) => e.redis.set(liveAskKey(taskId), '1');
  const openRequest = (taskId: string) => eventually(async () => (await requestsOf(taskId)).find((r) => r.status === 'open'));
  const seeded = async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    return { userId, taskId };
  };

  it('일하는 동안 사용자가 넘겨받겠다고 하면 남은 화면 조작을 멈추고 넘기며, 「다 했어요」 뒤 이어 간다', async () => {
    const { taskId } = await seeded();
    let turns = 0;
    handler = () => {
      if (++turns > 1) return textReply('끝');
      void ask(taskId);
      return toolReply([{ id: 'b1', name: 'browser_read', input: {} }]);
    };
    const done = runTask(deps(), taskId);
    const request = await openRequest(taskId);
    expect(request.takeover).toMatchObject({ reason: '' });
    await eventually(async () => (await e.redis.exists(liveAskKey(taskId))) === 0);
    expect(computer.runs.map((r) => r.tool)).toEqual(['browser_open']);
    await eventually(async () => pushed.length === 1);
    expect(pushed[0]!.title).toBe('직접 조작할 수 있어요');
    await answer(request.id, 'done');
    await done;
    expect(toolResults()).toContain(USER_TAKEOVER_SKIPPED_TEXT);
    expect(toolResults()).toContain(USER_TAKEOVER_DONE_TEXT);
    expect(computer.screen.finished).toBe(1);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
  });

  it('답을 만드는 사이의 넘겨받기는 답을 미루고, 그만두면 거절로 치지 않고 이어 간다', async () => {
    const { taskId } = await seeded();
    let turns = 0;
    handler = () => {
      if (++turns === 1) void ask(taskId);
      return textReply(turns === 1 ? '버릴 답' : '끝');
    };
    const done = runTask(deps(), taskId);
    await answer((await openRequest(taskId)).id, 'dismissed');
    await done;
    expect(toolResults()).not.toContain('버릴 답');
    expect(toolResults()).toContain(USER_TAKEOVER_DISMISSED_TEXT);
    expect((await cardOf(taskId)).declined).toBeUndefined();
    expect(await requestsOf(taskId)).toHaveLength(1);
  });

  it('지금 넘길 수 없으면 뜻을 남기고 일은 이어 간다', async () => {
    const { taskId } = await seeded();
    computer.lifeMs = 60_000;
    let turns = 0;
    handler = () => {
      if (++turns > 1) return textReply('끝');
      void ask(taskId);
      return toolReply([{ id: 'b1', name: 'browser_read', input: {} }]);
    };
    await runTask(deps(), taskId);
    expect(await requestsOf(taskId)).toHaveLength(0);
    expect(await e.redis.exists(liveAskKey(taskId))).toBe(1);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
  });

  it('다른 넘기기가 자리를 쥐었으면 답을 미루고 화면을 건드리지 않은 채 기다렸다가 넘긴다', async () => {
    const other = await seeded();
    const first = deferred();
    let held = 0;
    handler = () => (++held === 1 ? toolReply([takeover()]) : textReply('끝'));
    const blocker = runTask(deps(), other.taskId);
    const theirs = await openRequest(other.taskId);
    const started = computer.screen.started;

    const { taskId } = await seeded();
    handler = () => {
      void ask(taskId).then(() => first.resolve());
      handler = () => textReply('끝');
      return textReply('버릴 답');
    };
    const one = { maxHolding: 100, slots: 101, maxTakeovers: 1 };
    const done = runTask(deps({ permission: { ...one, pollMs: 20 } }), taskId);
    await first.promise;
    expect(computer.screen.started).toBe(started);
    await eventually(async () => ((await e.redis.get(liveAskKey(taskId))) === LIVE_ASK_FULL ? true : undefined));
    // 모델이 부른 넘기기도 자리가 없으면 화면을 건드리지 않고 거절한다.
    const third = await seeded();
    const waiting = handler;
    let calls = 0;
    handler = () => (++calls === 1 ? toolReply([takeover()]) : textReply('끝'));
    await runTask(deps({ permission: one }), third.taskId);
    expect(computer.screen.started).toBe(started);
    handler = waiting;
    await answer(theirs.id, 'done');
    await blocker;
    await answer((await openRequest(taskId)).id, 'done');
    await done;
    expect(toolResults()).not.toContain('버릴 답');
    expect(toolResults()).toContain(USER_TAKEOVER_DONE_TEXT);
  });

  it('사용자가 시작해 놓고 아무도 넘겨받지 않으면 컨테이너를 남기고 이어 간다', async () => {
    const { taskId } = await seeded();
    let turns = 0;
    handler = () => {
      if (++turns === 1) void ask(taskId);
      return textReply('끝');
    };
    await runTask(deps({ live: live({ holdSeconds: 1 }) }), taskId);
    expect(toolResults()).toContain(USER_TAKEOVER_DISMISSED_TEXT);
    expect(computer.screen.finished).toBeGreaterThan(0);
    expect((await taskRow(taskId)).errorCode).toBeNull();
  });

  it('보는 사람이 없으면 영상을 내리고, 다시 열면 켠다', async () => {
    const taskId = randomUUID();
    const screen = (await computer.open({ taskId })).takeover;
    const watch = viewWatch(e.redis, live(), taskId, screen, 1_000, { unjoined: 20, left: 10 });
    await watch.start();
    const send = (message: string) => e.redis.publish(takeoverChannel(taskId), message);
    const ready = () => eventually(async () => (await e.redis.get(liveConnKey(taskId)))?.includes('"ready"'));
    const released = () => eventually(async () => !stream.running && !host.attached.has(taskId));
    await send(TAKEOVER_PREPARE);
    await ready();
    await released();
    expect(await e.redis.exists(liveLeaseKey(taskId))).toBe(1);
    await send(TAKEOVER_PREPARE);
    await send(TAKEOVER_VIEWING);
    await ready();
    expect(stream.running).toBe(true);
    await send(TAKEOVER_IDLE);
    await released();
    await watch.stop();
  });

  it('바꾸는 말은 영상을 끄고 가린 뒤 같은 컨테이너의 루프가 받는다', async () => {
    handler = (p) => (p.json.includes('두 개로 바꿔') ? textReply('바꿨어요') : toolReply([takeover()]));
    const w = await start();
    const enqueued: string[] = [];
    await interruptTask({ db: e.t.db, redis: e.redis, computerQueue: { enqueueResume: async (t) => void enqueued.push(t) } }, { userId: w.userId, taskId: w.taskId, kind: 'change', text: '두 개로 바꿔' });
    await w.done;
    expect(toolResults()).toContain(TAKEOVER_CHANGED_TEXT);
    expect(enqueued).toEqual([]);
    expect(computer.screen.finished).toBe(1);
    expect(computer.opened).toHaveLength(1);
    expect(await taskRow(w.taskId)).toMatchObject({ status: 'succeeded' });
  });

  it('worker 가 내려가면 컨테이너를 지우고 고정 글로 실패한다', async () => {
    handler = () => toolReply([takeover()]);
    const stop = new AbortController();
    const w = await start({ stop: stop.signal });
    stop.abort();
    await w.done;
    expect(await taskRow(w.taskId)).toMatchObject({ status: 'failed', errorCode: 'takeover_lost' });
    expect(computer.closed).toHaveLength(1);
    expect((await requestsOf(w.taskId))[0]!.takeover).toMatchObject({ result: 'lost' });
    const texts = await e.t.db.select().from(messages).where(and(eq(messages.userId, w.userId), eq(messages.clientId, `task-failed:${w.taskId}`)));
    expect((texts[0]!.body as { text: string }).text).toBe('직접 하기를 기다리던 화면이 닫혔어요. 다시 부탁해 주세요');
  });

  it('넘겨받은 화면을 잃고 재개하면, 직접 한 것이 새 화면에 없으니 다시 넘기라고 알린다', async () => {
    const ask = { id: 'p1', name: 'ask_permission', input: { emoji: '🛒', title: '귤을 주문할까요?', rows: [{ label: '상품', value: '귤 1상자' }], options: [{ label: '주문하기' }, { label: '그만두기' }] } };
    handler = (p) => (p.json.includes('[재개]') ? textReply('끝') : p.json.includes(TAKEOVER_DONE_TEXT) ? toolReply([ask]) : toolReply([takeover()]));
    // 쥘 자리가 없어 허락 대기가 화면을 내린다.
    const w = await start({ permission: { maxHolding: 0, slots: 101 } });
    await answer(w.requestId, 'done');
    await w.done;
    const request = (await requestsOf(w.taskId)).at(-1)!;
    expect(request.containerReleasedAt).not.toBeNull();
    await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: 'o1', answerText: '주문하기', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.id, request.id));
    await resumeTask(deps(), w.taskId, request.id);
    expect(toolResults()).toContain('직접 조작해 둔 것은 새 화면에 없다');
    expect(toolResults()).toContain('request_takeover');
  });

  it('저장한 기다림·조작 시간을 다시 띄우지 않고 쓰고, 조작 시간은 요청에 적어 둔다', async () => {
    /** 1분 뒤에 읽은 것처럼 해, 앞에서 읽어 둔 값을 버린다. */
    const reread = async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
      await savedLimits(e.t.db);
      vi.useRealTimers();
    };
    handler = (p) => (p.json.includes(TAKEOVER_DONE_TEXT) ? textReply('끝') : toolReply([takeover()]));
    await storeLimits(e.t.db, { takeoverHoldSeconds: 120, takeoverDriveSeconds: 1200 });
    await reread();
    try {
      const w = await start();
      const [request] = await requestsOf(w.taskId);
      expect(request).toMatchObject({ takeoverDriveSeconds: 1200 });
      expect(request!.holdUntil.getTime() - Date.now()).toBeLessThanOrEqual(121_000);
      await claimTakeover(e.t.db, e.redis, { userId: w.userId, requestId: w.requestId, driveSeconds: 600 });
      expect((await requestsOf(w.taskId))[0]!.holdUntil.getTime() - Date.now()).toBeGreaterThan(1_100_000);
      await answer(w.requestId, 'done');
      await w.done;
    } finally {
      await e.t.db.delete(serverLimits);
      await reread();
    }
  });

  it('넘겨받으면 그 앞의 구매 승인은 없고, 넘겨받지 않은 넘기기는 승인을 바꾸지 않는다', async () => {
    handler = (p) => (p.json.includes(TAKEOVER_DONE_TEXT) ? textReply('끝') : toolReply([takeover()]));
    const w = await start();
    await e.t.db.insert(permissionRequests).values({ userId: w.userId, taskId: w.taskId, callId: 'p0', emoji: '🛒', title: '귤 1,000원 주문할까요?', rows: [], options: [{ id: 'o1', label: '주문하기' }], status: 'answered', optionId: 'o1', answeredAt: new Date(0), holdUntil: new Date(0) });
    expect(await purchaseApproval(e.t.db, w.taskId)).toMatchObject({ title: '귤 1,000원 주문할까요?' });
    await claimTakeover(e.t.db, e.redis, { userId: w.userId, requestId: w.requestId, driveSeconds: 600 });
    await answer(w.requestId, 'done');
    await w.done;
    expect(await purchaseApproval(e.t.db, w.taskId)).toBeNull();
  });
});

describe('넘기기 거절과 자리', () => {
  const limits = (over: Partial<PermissionLimits> = {}): PermissionLimits => ({ ...DEFAULT_PERMISSION_LIMITS, ...over });
  const running = async () => {
    const userId = await newSettingUser(e);
    const { taskId, cardId } = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, taskId));
    return { userId, taskId, cardId };
  };
  const open = async (t: Awaited<ReturnType<typeof running>>, lifeMs = 60 * 60_000, maxTakeovers = 1) =>
    openTakeover({ db: e.t.db, redis: e.redis }, live(), limits({ maxTakeovers }), { userId: t.userId, taskId: t.taskId, taskCardId: t.cardId, callId: 'c', reason: '확인', target: { endpoint: { host: 'c', cdpPort: 1, apiPort: 2, expiresAt: new Date(Date.now() + lifeMs).toISOString() }, screen: computer.screen }, seq: 1, keep: async () => {}, now: new Date() });
  const wait = async (t: Awaited<ReturnType<typeof running>>, codeSlot: boolean) =>
    openWait({ db: e.t.db, redis: e.redis }, limits(), { userId: t.userId, taskId: t.taskId, taskCardId: t.cardId, callId: 'w', seq: 1, keep: async () => {}, now: new Date() }, {
      request: { emoji: '🛒', title: '허락', rows: [], options: [], ...(codeSlot ? { kind: 'vault' as const, vault: { form: 'code' } as never } : {}) },
      createCard: async () => ({ card: { cardId: t.cardId }, envs: [] }),
      step: { tool: 'ask_permission', label: '여쭤봤어요', input: {} },
      waitingLabel: '대기',
      codeSlot,
    });

  it('남은 나이가 모자라거나 지금 화면이 웹 페이지가 아니면 화면을 건드리지 않고 거절한다', async () => {
    expect(await open(await running(), 150_000)).toBeNull();
    computer.screen.host = '';
    expect(await open(await running())).toBeNull();
    expect(computer.screen.started).toBe(0);
  });

  it('기다림과 조작이 남은 나이보다 길면 남은 나이까지로 줄여 넘기고, 조작해도 넘지 않는다', async () => {
    const t = await running();
    const opened = (await open(t, 5 * 60_000))!;
    expect((await requestsOf(t.taskId))[0]!.holdUntil.getTime()).toBeLessThanOrEqual(opened.capAt.getTime());
    const claim = await claimTakeover(e.t.db, e.redis, { userId: t.userId, requestId: opened.requestId, driveSeconds: 600 });
    expect(claim).toMatchObject({ capped: true, driveSeconds: 600 });
    expect((await requestsOf(t.taskId))[0]!.holdUntil.getTime()).toBeLessThanOrEqual(opened.capAt.getTime());
  });

  it('차 있으면 허락 대기를 비키게 하고, 인증번호 대기나 다른 넘기기가 쥐었으면 거절한다. 쥔 동안 인증번호 대기는 하나까지 쥔다', async () => {
    const first = await running();
    const permission = await wait(first, false);
    expect(permission).toMatchObject({ held: true });
    const second = await running();
    expect(await open(second)).not.toBeNull();
    expect((await requestsOf(first.taskId))[0]!.containerReleasedAt).not.toBeNull();
    expect(await open(await running())).toBeNull();
    expect(computer.screen.finished).toBe(1);
    expect(await wait(await running(), true)).toMatchObject({ held: true });
    expect(await wait(await running(), true)).toMatchObject({ reason: 'code_slot_taken' });
    expect(await wait(await running(), false)).toMatchObject({ held: false });

    await e.t.db.update(permissionRequests).set({ containerReleasedAt: new Date() });
    expect(await wait(await running(), true)).toMatchObject({ held: true });
    expect(await open(await running())).toBeNull();
  });

  it('동시 상한까지는 여러 사용자가 함께 넘겨받고, 칸이 다 차면 허락·인증번호 대기와 다음 넘기기가 자리를 얻지 못한다', async () => {
    const first = await running();
    const second = await running();
    expect(await open(first, undefined, 2)).not.toBeNull();
    expect(await open(second, undefined, 2)).not.toBeNull();
    expect([await releasedOf(first.taskId), await releasedOf(second.taskId)]).toEqual([false, false]);
    expect(await open(await running(), undefined, 2)).toBeNull();
    expect(await wait(await running(), false)).toMatchObject({ held: false });
    expect(await wait(await running(), true)).toMatchObject({ reason: 'slots_full' });
  });

  /** 「다 했어요」까지 누른 직접 조작을 남긴다. */
  const droveBy = async (t: Awaited<ReturnType<typeof running>>) => {
    const { requestId } = await e.t.db.transaction((tx) => createTakeoverTx(tx, { userId: t.userId, taskId: t.taskId, callId: 'c', host: 'shop.example', reason: '확인', capAt: new Date(Date.now() + 3_600_000), holdSeconds: 600, driveSeconds: 600 }));
    await answer(requestId, 'done');
    return t;
  };
  const releasedOf = async (taskId: string) => (await requestsOf(taskId)).at(-1)!.containerReleasedAt !== null;

  it('직접 조작을 마친 화면의 허락 대기는 직접 조작이 없었던 대기의 자리를 받아 쥐고, 뒤에 온 대기에는 내주지 않는다', async () => {
    const plain = await running();
    expect(await wait(plain, false)).toMatchObject({ held: true });
    const drove = await droveBy(await running());
    expect(await wait(drove, false)).toMatchObject({ held: true });
    expect(await releasedOf(plain.taskId)).toBe(true);
    expect(await wait(await running(), false)).toMatchObject({ held: false });
    expect(await releasedOf(drove.taskId)).toBe(false);
  });

  it('인증번호 대기와 다른 넘기기는 직접 조작이 없었던 대기부터 비키게 한다', async () => {
    const roomy = limits({ slots: 3, maxHolding: 2 });
    const openWith = async (t: Awaited<ReturnType<typeof running>>, codeSlot: boolean) =>
      openWait({ db: e.t.db, redis: e.redis }, roomy, { userId: t.userId, taskId: t.taskId, taskCardId: t.cardId, callId: 'w', seq: 1, keep: async () => {}, now: new Date() }, {
        request: { emoji: '🛒', title: '허락', rows: [], options: [], ...(codeSlot ? { kind: 'vault' as const, vault: { form: 'code' } as never } : {}) },
        createCard: async () => ({ card: { cardId: t.cardId }, envs: [] }),
        step: { tool: 'ask_permission', label: '여쭤봤어요', input: {} },
        waitingLabel: '대기',
        codeSlot,
      });
    const drove = await droveBy(await running());
    await openWith(drove, false);
    const plain = await running();
    expect(await openWith(plain, false)).toMatchObject({ held: true });
    expect(await openWith(await running(), true)).toMatchObject({ held: true });
    expect([await releasedOf(plain.taskId), await releasedOf(drove.taskId)]).toEqual([true, false]);
  });

  it('칸이 차도 직접 조작을 마친 대기는 다른 사용자의 줄 선 일에 비키지 않고, 같은 사용자의 일에는 비킨다', async () => {
    const drove = await droveBy(await running());
    await wait(drove, false);
    const job = (userId: string, taskId: string) => ({ kind: 'task' as const, userId, taskId });
    const queued = [{ ...job(await newSettingUser(e), randomUUID()), seatWaitSince: Date.now() }];
    const keeper = slotKeeper({ db: e.t.db, redis: e.redis, queue: { getJobs: async () => queued.map((data) => ({ data })) } as never, slots: 1 });
    keeper.enter(job(drove.userId, drove.taskId) as never).take();
    await keeper.settled();
    expect(await releasedOf(drove.taskId)).toBe(false);
    queued[0]!.userId = drove.userId;
    keeper.check();
    await keeper.settled();
    expect(await releasedOf(drove.taskId)).toBe(true);
  });

  it('기다리던 worker 가 죽은 넘기기는 잠금을 얻어 닫고 컨테이너를 지운다', async () => {
    const t = await running();
    await e.t.db.update(tasks).set({ status: 'awaiting_permission' }).where(eq(tasks.id, t.taskId));
    const { requestId } = await e.t.db.transaction((tx) => createTakeoverTx(tx, { userId: t.userId, taskId: t.taskId, callId: 'c', host: 'shop.example', reason: '확인', capAt: new Date(Date.now() + 3_600_000), holdSeconds: 600, driveSeconds: 600 }));
    const deleted: string[] = [];
    const lock = taskRunLock(e.redis, e.prefix);
    const clean = () => closeOrphanTakeovers({ db: e.t.db, redis: e.redis, lock, launcher: { delete: async (id) => void deleted.push(id) } });
    // 쥔 job 이 있으면(잠금을 못 얻으면) 건드리지 않는다.
    await lock.run(t.taskId, async () => expect(await clean()).toEqual([]));
    expect(await clean()).toEqual([t.taskId]);
    expect(deleted).toEqual([t.taskId]);
    expect(await taskRow(t.taskId)).toMatchObject({ status: 'failed', errorCode: 'takeover_lost' });
    expect((await requestsOf(t.taskId))[0]).toMatchObject({ id: requestId, status: 'answered' });
    expect(await cardOf(t.taskId)).toMatchObject({ status: 'failed' });
  });

  it('같은 사용자의 새 컴퓨터 일은 끝날 때까지 기다리며 카드에 까닭을 적는다', async () => {
    // 첫 일만 넘기고, 둘째 일은 말로 끝낸다.
    let asked = false;
    handler = (p) => (p.json.includes(TAKEOVER_DONE_TEXT) || asked ? textReply('끝') : ((asked = true), toolReply([takeover()])));
    const workers = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, router: scripted.router, computer, live: live(), busyRetryMs: 20 });
    try {
      const userId = await newSettingUser(e);
      const c = await collectEvents(e, userId);
      const first = await seedTask(e, userId);
      await e.queues.computerQueue.enqueue(first.taskId, userId);
      await c.until(() => c.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'takeover-card@1'));
      const second = await seedTask(e, userId);
      await e.queues.computerQueue.enqueue(second.taskId, userId);
      await eventually(async () => (await cardOf(second.taskId)).currentLabel === TAKEOVER_QUEUED_LABEL);
      expect(await taskRow(second.taskId)).toMatchObject({ status: 'queued' });
      const [request] = await requestsOf(first.taskId);
      expect(request).toMatchObject({ status: 'open', containerReleasedAt: null });
      await answer(request!.id, 'done');
      await eventually(async () => (await taskRow(second.taskId)).status === 'succeeded');
    } finally {
      await workers.close();
    }
  });

  it('넘겨받기가 자리를 모두 쥐면 다른 사용자의 일은 칸 한도에 닫히지 않고 카드에 까닭을 적은 채 기다렸다가 돈다', async () => {
    let asked = false;
    handler = (p) => (p.json.includes(TAKEOVER_DONE_TEXT) || asked ? textReply('끝') : ((asked = true), toolReply([takeover()])));
    let second = '';
    let tries = 0;
    const workers = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, router: scripted.router, computer, live: live(), busyRetryMs: 20, computerConcurrency: 1, slotWaitMs: 1, onComputerJob: (job, at) => void (job.taskId === second && at === 'end' && tries++) });
    try {
      const [a, b] = [await newSettingUser(e), await newSettingUser(e)];
      const c = await collectEvents(e, a);
      const first = await seedTask(e, a);
      await e.queues.computerQueue.enqueue(first.taskId, a);
      await c.until(() => c.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'takeover-card@1'));
      second = (await seedTask(e, b)).taskId;
      await e.queues.computerQueue.enqueue(second, b);
      await eventually(async () => (await cardOf(second)).currentLabel === SLOT_QUEUED_LABEL);
      // 다시 두드려도 칸 대기 한도(slotWaitMs)로 닫지 않는다.
      await eventually(async () => (tries >= 2 ? true : undefined));
      expect(await taskRow(second)).toMatchObject({ status: 'queued', errorCode: null });
      await answer((await requestsOf(first.taskId))[0]!.id, 'done');
      await eventually(async () => (await taskRow(second)).status === 'succeeded');
    } finally {
      await workers.close();
    }
  });

  it('같은 사용자의 앞 일이 컴퓨터를 쥔 동안 새 일의 카드는 앞 일을 기다린다고 적는다', async () => {
    handler = () => textReply('끝');
    const workers = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, router: scripted.router, computer, busyRetryMs: 20 });
    try {
      const userId = await newSettingUser(e);
      const { taskId } = await seedTask(e, userId);
      await computerUserLock(e.redis, e.prefix).run(userId, async () => {
        await e.queues.computerQueue.enqueue(taskId, userId);
        await eventually(async () => (await cardOf(taskId)).currentLabel === BEHIND_QUEUED_LABEL);
      });
      await eventually(async () => (await taskRow(taskId)).status === 'succeeded');
    } finally {
      await workers.close();
    }
  });
});

describe('넘기기의 상한', () => {
  const now = new Date();
  const target = (lifeSeconds: number) => ({ endpoint: { expiresAt: new Date(now.getTime() + lifeSeconds * 1000).toISOString() } }) as never;

  it('시간을 정하지 않으면 컨테이너의 남은 나이까지 넘긴다', () => {
    const unset = live({ holdSeconds: TAKEOVER_DEFAULTS.holdSeconds, driveSeconds: TAKEOVER_DEFAULTS.driveSeconds });
    expect(takeoverCap(unset, target(600), now)).toEqual(new Date(now.getTime() + 540_000));
    expect(takeoverCap(unset, target(120), now)).toBeNull();
  });

  it('정한 시간이 남은 나이보다 길면 거절하지 않고 남은 나이까지로 줄인다', () => {
    expect(takeoverCap(live(), target(600), now)).toEqual(new Date(now.getTime() + 540_000));
    expect(takeoverCap(live(), target(180), now)).toEqual(new Date(now.getTime() + 120_000));
    expect(takeoverCap(live(), target(179), now)).toBeNull();
    expect(takeoverCap(live({ holdSeconds: 30, driveSeconds: 30 }), target(120), now)).not.toBeNull();
    expect(takeoverCap(live({ holdSeconds: 30, driveSeconds: 30 }), target(119), now)).toBeNull();
  });
});
