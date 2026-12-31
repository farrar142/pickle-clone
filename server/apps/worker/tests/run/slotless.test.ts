/** 컴퓨터를 쓰지 않는 작업은 작업 컴퓨터 칸을 잡지 않는다(#1295). */
import { Queue } from 'bullmq';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifacts, cards, permissionRequests, tasks } from '@pickle/db';
import { postMessage, Subscriber } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import { QUEUE_COMPUTER } from '@pickle/queues';
import { MemoryStore } from '@pickle/storage';
import type { Features } from '@pickle/core/base/feature.js';
import { documentFeatureOf } from '@pickle/core/task/documentTools.js';
import { interruptTask } from '@pickle/core/task/interrupt.js';
import { SLOT_QUEUED_LABEL } from '../../src/run/slots.js';
import { TASKS_PER_USER, userRunSlots } from '../../src/run/userLocks.js';
import { BEHIND_QUEUED_LABEL, startWorkers, type WorkersOptions } from '../../src/workers.js';
import { deferred, FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const MAKE = { id: 'm', name: 'make_document', input: { format: 'docx', title: '회의 안건', content: { blocks: [{ type: 'paragraph', text: '회의 안건' }] } } };
const LOOK = { ...SEARCH, id: 'c2' };
const ASK = { id: 'p1', name: 'ask_permission', input: { emoji: '🛒', title: '주문할까요?', rows: [{ label: '상품', value: '귤' }], options: [{ label: '주문하기' }, { label: '그만두기' }] } };
// 허락을 받고 돌아온 작업만 그다음에 브라우저를 부른다.
const { router, seen } = scriptedRouter((p) => (p.json.includes('p1') && !p.json.includes('c2') ? toolReply([LOOK]) : textReply('끝')));
const store = new MemoryStore();
const extractor = { probe: async () => ({ kind: 'other' as const, encrypted: false }), text: async () => ({ text: '' }), list: async () => [], entry: async () => new Uint8Array(), pages: async (f: { bytes: Uint8Array }) => f.bytes, image: async (f: { bytes: Uint8Array }) => f.bytes };

let e: Env;
let subscriber: Subscriber;
let features: Features;
beforeAll(async () => {
  e = await createEnv();
  subscriber = new Subscriber(e.redis.duplicate());
  const extractor = (async (_: unknown, init?: RequestInit) => new Response(String(init!.body))) as typeof fetch;
  const deps = { db: e.t.db, redis: e.redis, now: () => new Date(), router, connect: loadConnectSettings({}), queues: e.queues, store, push: undefined as never };
  features = { list: [documentFeatureOf({ EXTRACTOR_URL: 'http://extractor.test', LAUNCHER_URL: 'http://launcher.test' }, extractor)], deps };
});
afterAll(async () => {
  await subscriber.close();
  await e.close();
});

const row = async (taskId: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]!;
const stateOf = async (taskId: string) => (await e.t.db.select().from(cards).where(and(eq(cards.taskId, taskId), isNull(cards.requestId))))[0]!.state as { status: string; currentLabel: string | null };
const labelOf = async (taskId: string) => (await stateOf(taskId)).currentLabel;
const madeBy = (userId: string) => e.t.db.select().from(artifacts).where(eq(artifacts.userId, userId));

/** 칸이 하나뿐인 worker 와, 그 칸을 쥐고 놓지 않는 작업. 기다림은 컴퓨터·job·카드 사건으로 한다. */
async function full(name: string, options: Partial<WorkersOptions> = {}) {
  const computer = new FakeComputer();
  let waiters: Array<() => void> = [];
  const wake = () => {
    const w = waiters;
    waiters = [];
    for (const f of w) f();
  };
  computer.onChange = wake;
  const until = async (check: () => Promise<boolean>) => {
    for (;;) {
      const next = new Promise<void>((r) => waiters.push(r));
      if (await check()) return;
      await next;
    }
  };
  const prefix = `${e.prefix}-${name}`;
  const queue = new Queue(QUEUE_COMPUTER, { connection: e.redis, prefix });
  const start = () =>
    startWorkers({ db: e.t.db, redis: e.redis, prefix, router, computer, features, store, computerConcurrency: 1, busyRetryMs: 5, onComputerJob: wake, ...options });
  const enqueue = async (taskId: string, userId: string) => void (await queue.add('task', { taskId, userId }, { jobId: `task-${taskId}` }));
  const offs: Array<() => Promise<void>> = [];
  const watch = async (userId: string) => void offs.push(await subscriber.subscribe(userId, wake));

  const holderUser = await newSettingUser(e);
  const holder = await seedTask(e, holderUser);
  const gate = deferred();
  computer.gates.set(holder.taskId, gate);
  const workers = start();
  await watch(holderUser);
  await enqueue(holder.taskId, holderUser);
  await until(async () => computer.opened.length === 1);

  const add = async (calls: Array<{ id: string; name: string; input: unknown }>, userId?: string) => {
    const user = userId ?? (await newSettingUser(e));
    await watch(user);
    const t = await seedTask(e, user, calls);
    await enqueue(t.taskId, user);
    return { ...t, userId: user };
  };
  // 작업 행이 먼저 끝나고 카드는 그 뒤에 쓰인다. 끝은 카드까지 본다.
  const status = (taskId: string, is: string) => until(async () => (await row(taskId)).status === is && (is !== 'succeeded' || (await stateOf(taskId)).status === is));
  const waitsForSlot = (taskId: string) => until(async () => (await labelOf(taskId)) === SLOT_QUEUED_LABEL && (await row(taskId)).status === 'queued');
  const release = async () => {
    gate.resolve();
    await status(holder.taskId, 'succeeded');
  };
  const close = async (w = workers) => {
    await w.close();
    for (const off of offs) await off();
    await queue.close();
  };
  return { computer, holder, holderUser, workers, start, queue, prefix, add, until, status, waitsForSlot, release, close };
}

const opensOf = (computer: FakeComputer, taskId: string) => computer.opened.filter((id) => id === taskId).length;

async function answerAndResume(h: Awaited<ReturnType<typeof full>>, t: { taskId: string; userId: string }, answer: { optionId?: string; answerText: string; answeredBy: 'button' | 'chat' }) {
  await h.status(t.taskId, 'awaiting_permission');
  const [request] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, t.taskId));
  await e.t.db.update(permissionRequests).set({ status: 'answered', ...answer, answeredAt: new Date() }).where(eq(permissionRequests.id, request!.id));
  await h.queue.add('resume', { kind: 'resume', taskId: t.taskId, userId: t.userId, requestId: request!.id }, { jobId: `resume-${request!.id}` });
}

describe('칸이 다 찼을 때', () => {
  it('문서만 만드는 작업은 바로 끝나고 컴퓨터를 열지 않는다', async () => {
    const h = await full('doc');
    const doc = await h.add([MAKE]);
    await h.status(doc.taskId, 'succeeded');
    expect(await madeBy(doc.userId)).toHaveLength(1);
    expect(opensOf(h.computer, doc.taskId)).toBe(0);
    await h.release();
    await h.close();
  });

  it('도중에 브라우저를 처음 부른 작업은 칸을 기다렸다가 그 호출부터 이어 간다', async () => {
    const h = await full('mid');
    const t = await h.add([MAKE, LOOK]);
    await h.waitsForSlot(t.taskId);
    expect(await madeBy(t.userId)).toHaveLength(1);
    expect(opensOf(h.computer, t.taskId)).toBe(0);
    await h.release();
    await h.status(t.taskId, 'succeeded');
    expect(await madeBy(t.userId)).toHaveLength(1);
    expect(h.computer.runs.filter((r) => r.taskId === t.taskId)).toHaveLength(1);
    await h.close();
  });

  it('기다리다 그만두면 컴퓨터를 열지 않고 끝난다', async () => {
    const h = await full('cancel');
    const t = await h.add([MAKE, LOOK]);
    await h.waitsForSlot(t.taskId);
    expect(await interruptTask({ db: e.t.db, redis: e.redis }, { userId: t.userId, taskId: t.taskId, kind: 'cancel', text: '그만둬' })).toBe(true);
    // 시작 전(`queued`)의 작업은 바로 「그만둠」으로 닫힌다.
    expect((await row(t.taskId)).status).toBe('succeeded');
    expect((await e.t.db.select().from(cards).where(eq(cards.taskId, t.taskId)))[0]!.state).toMatchObject({ status: 'succeeded', declined: true });
    await h.release();
    const next = await h.add([LOOK]);
    await h.status(next.taskId, 'succeeded');
    expect(opensOf(h.computer, t.taskId)).toBe(0);
    await h.close();
  });

  it('같은 사용자의 문서 작업은 칸을 기다리는 작업에 막히지 않는다', async () => {
    const h = await full('same-user');
    const browsing = await h.add([LOOK]);
    await h.waitsForSlot(browsing.taskId);
    const doc = await h.add([MAKE], browsing.userId);
    await h.status(doc.taskId, 'succeeded');
    expect((await row(browsing.taskId)).status).toBe('queued');
    await h.release();
    await h.status(browsing.taskId, 'succeeded');
    expect(h.computer.maxRunning).toBe(1);
    await h.close();
  });

  it('허락을 받고 이어 가다 브라우저를 처음 부르면 칸을 기다렸다가 이어 간다', async () => {
    const h = await full('resume');
    const t = await h.add([ASK]);
    await answerAndResume(h, t, { optionId: 'o1', answerText: '주문하기', answeredBy: 'button' });
    await h.waitsForSlot(t.taskId);
    await h.release();
    await h.status(t.taskId, 'succeeded');
    expect(h.computer.runs.filter((r) => r.taskId === t.taskId)).toHaveLength(1);
    await h.close();
  });

  it('같은 사용자의 문서 작업은 다른 작업이 컴퓨터를 쓰는 동안 바로 끝난다', async () => {
    const h = await full('doc-beside');
    const doc = await h.add([MAKE], h.holderUser);
    await h.status(doc.taskId, 'succeeded');
    expect((await row(h.holder.taskId)).status).toBe('running');
    await h.release();
    await h.close();
  });

  it('같은 사용자의 컴퓨터 작업은 칸이 남아도 앞 작업이 컴퓨터를 놓은 뒤에 연다', async () => {
    const h = await full('one-computer', { computerConcurrency: 2 });
    const t = await h.add([MAKE, LOOK], h.holderUser);
    await h.until(async () => (await labelOf(t.taskId)) === BEHIND_QUEUED_LABEL && (await row(t.taskId)).status === 'queued');
    expect(await madeBy(h.holderUser)).toHaveLength(1);
    expect(opensOf(h.computer, t.taskId)).toBe(0);
    await h.release();
    await h.status(t.taskId, 'succeeded');
    expect(await madeBy(h.holderUser)).toHaveLength(1);
    expect(h.computer.maxRunning).toBe(1);
    await h.close();
  });

  it('사용자의 도는 자리가 다 차면 새 작업은 자리가 날 때까지 기다린다', async () => {
    const h = await full('cap');
    const user = await newSettingUser(e);
    const take = userRunSlots(e.redis, h.prefix);
    const held = [];
    for (let i = 0; i < TASKS_PER_USER; i++) held.push((await take(user))!);
    expect(await take(user)).toBeNull();
    const t = await h.add([MAKE], user);
    await h.until(async () => (await labelOf(t.taskId)) === BEHIND_QUEUED_LABEL);
    expect((await row(t.taskId)).status).toBe('queued');
    await held.pop()!();
    await h.status(t.taskId, 'succeeded');
    for (const release of held) await release();
    await h.release();
    await h.close();
  });

  it('채팅 자유 답을 받고 이어 가다 줄로 돌아가도 같은 끝 상태가 되고, 컴퓨터 이야기 없이 잇는다', async () => {
    const h = await full('marks');
    const t = await h.add([ASK]);
    await answerAndResume(h, t, { answerText: '음 글쎄', answeredBy: 'chat' });
    await h.waitsForSlot(t.taskId);
    await h.release();
    await h.status(t.taskId, 'succeeded');
    const [card] = await e.t.db.select().from(cards).where(and(eq(cards.taskId, t.taskId), isNull(cards.requestId)));
    expect(card!.state).toMatchObject({ declined: true });
    const last = seen.at(-1)!.json;
    expect(last).toContain('[재개] 멈췄던 작업을 이어 간다');
    expect(last).not.toContain('컴퓨터가 새로 켜졌다');
    await h.close();
  });

  it('같은 묶음에서 연 첨부가 글만 남으면 다시 열라고 적는다', async () => {
    const h = await full('attachment', { extractor });
    const user = await newSettingUser(e);
    const data = new TextEncoder().encode('사진');
    const [a] = await e.t.db.insert(artifacts).values({ userId: user, name: 'a.jpg', mime: 'image/jpeg', size: data.byteLength, objectKey: `att-${user}`, clientId: `att-${user}`, tainted: true }).returning();
    await store.put(a!.objectKey, data, 'image/jpeg');
    const { message } = await postMessage(e.t.db, e.redis, { userId: user, role: 'user', kind: 'text', body: { text: '봐 줘', attachments: [{ artifactId: a!.id, name: 'a.jpg', mime: 'image/jpeg', size: data.byteLength }] }, tainted: true, clientId: `say-${user}` });
    await e.t.db.update(artifacts).set({ messageId: message.id }).where(eq(artifacts.id, a!.id));
    const t = await h.add([{ id: 'p1', name: 'open_attachment', input: { id: a!.id } }, LOOK], user);
    await h.waitsForSlot(t.taskId);
    await h.release();
    await h.status(t.taskId, 'succeeded');
    expect(seen.some((p) => p.json.includes('첨부를 다시 연다'))).toBe(true);
    await h.close();
  });

  it('worker 가 다시 떠도 기다리던 작업이 그 호출부터 이어 간다', async () => {
    const h = await full('restart');
    const t = await h.add([MAKE, LOOK]);
    await h.waitsForSlot(t.taskId);
    // 닫는 worker 는 새 job 을 뽑지 않고 쥔 작업만 마친다.
    const closing = h.workers.close();
    await h.release();
    await closing;
    expect((await row(t.taskId)).status).toBe('queued');
    const again = h.start();
    await h.status(t.taskId, 'succeeded');
    expect(await madeBy(t.userId)).toHaveLength(1);
    expect(h.computer.runs.filter((r) => r.taskId === t.taskId)).toHaveLength(1);
    await h.close(again);
  });
});
