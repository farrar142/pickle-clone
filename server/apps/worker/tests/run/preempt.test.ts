import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Launcher, LauncherListing } from '@pickle/computer';
import { permissionRequests, tasks } from '@pickle/db';
import { permissionChannel, preemptChannel } from '@pickle/events';
import { requeueResumes, sweepOrphanComputers } from '../../src/run/recovery.js';
import { startWorkers, type Workers } from '../../src/workers.js';
import { LauncherComputer, type ComputerBackend } from '../../src/computer/launcherComputer.js';
import { scriptedRouter, seedTask, SEARCH, textReply, toolReply } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

/** 만든 컨테이너를 목록에 들고 있는 launcher. */
const containers = new Set<string>();
const log: string[] = [];
const launcher: Launcher = {
  create: async (taskId) => {
    containers.add(taskId);
    log.push(`create:${taskId}`);
    return { host: 'computer.test', cdpPort: 9222, apiPort: 10001 };
  },
  delete: async (taskId) => {
    if (containers.delete(taskId)) log.push(`delete:${taskId}`);
  },
  list: async (): Promise<LauncherListing> => ({ containers: [...containers].map((taskId) => ({ taskId, id: taskId, state: 'running', createdAt: new Date().toISOString() })), networks: [] }),
  ensureVolume: async () => {},
  removeVolume: async () => {},
};
const backend: ComputerBackend = { connect: async () => ({ execute: async (tool) => ({ ok: true, label: `${tool} 했어요`, text: '본문' }), close: async () => {} }) };
const ask = { id: 'p1', name: 'ask_permission', input: { emoji: '🛒', title: '주문할까요?', rows: [{ label: '상품', value: '귤' }], options: [{ label: '주문하기' }, { label: '그만두기' }] } };
/** 「기다려」 일만 허락을 여쭙고, 답을 받았거나 재개한 뒤에는 마무리한다. */
const { router } = scriptedRouter((p) => (p.json.includes('기다려') && !p.json.includes('버튼을 눌렀다') ? toolReply([ask]) : textReply('끝')));

let e: Env;
let workers: Workers;
beforeAll(async () => {
  e = await createEnv();
  workers = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, router, computer: new LauncherComputer({ launcher, backend, waitReady: async () => {} }), busyRetryMs: 20, permission: { maxHolding: 100 } });
});
afterAll(async () => {
  await workers.close();
  await e.close();
});

const status = async (taskId: string) => (await e.t.db.select({ s: tasks.status }).from(tasks).where(eq(tasks.id, taskId)))[0]!.s;
const requestOf = async (taskId: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)))[0]!;
const press = (taskId: string, at = new Date()) =>
  e.t.db.update(permissionRequests).set({ status: 'answered', optionId: 'o1', answerText: '주문하기', answeredBy: 'button', answeredAt: at }).where(eq(permissionRequests.taskId, taskId));

/** 허락 카드를 띄우고 컨테이너를 쥔 채 기다리는 작업. */
const startWaiting = async (userId: string) => {
  const t = await seedTask(e, userId, [SEARCH]);
  await e.t.db.update(tasks).set({ handoff: { messages: [{ role: 'user', content: '기다려' }, { role: 'assistant', content: [{ type: 'tool-call', toolCallId: SEARCH.id, toolName: SEARCH.name, input: SEARCH.input }] }], calls: [SEARCH] } }).where(eq(tasks.id, t.taskId));
  const c = await collectEvents(e, userId);
  await e.queues.computerQueue.enqueue(t.taskId, userId);
  await c.until(() => c.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@2'));
  const succeeded = (cardId: string) => c.until(() => c.got.some((g) => g.type === 'card.patch' && (g.payload as { cardId: string }).cardId === cardId && JSON.stringify(g.payload).includes('"succeeded"')));
  return { ...t, succeeded };
};

describe('새 일 우선', () => {
  it('새 일이 락을 기다리면 대기 job 이 컨테이너를 내리고 비켜 주며, 나중에 답하면 이어 간다', async () => {
    const userId = await newSettingUser(e);
    const a = await startWaiting(userId);
    const b = await seedTask(e, userId);
    await e.queues.computerQueue.enqueue(b.taskId, userId);
    await a.succeeded(b.cardId);
    expect(await status(a.taskId)).toBe('awaiting_permission');
    expect((await requestOf(a.taskId)).containerReleasedAt).not.toBeNull();
    expect(log.indexOf(`delete:${a.taskId}`)).toBeLessThan(log.indexOf(`create:${b.taskId}`));

    await press(a.taskId);
    await e.queues.computerQueue.enqueueResume(a.taskId, userId, (await requestOf(a.taskId)).id);
    await a.succeeded(a.cardId);
    expect(log.filter((l) => l === `create:${a.taskId}`)).toHaveLength(2);
  });

  it('컴퓨터를 쓰지 않는 새 일은 바로 끝나고 보던 화면을 내리지 않는다', async () => {
    const userId = await newSettingUser(e);
    const a = await startWaiting(userId);
    const b = await seedTask(e, userId, []);
    await e.queues.computerQueue.enqueue(b.taskId, userId);
    await a.succeeded(b.cardId);
    expect((await requestOf(a.taskId)).containerReleasedAt).toBeNull();
    expect(log).not.toContain(`delete:${a.taskId}`);
    await press(a.taskId);
    await e.redis.publish(permissionChannel(a.taskId), (await requestOf(a.taskId)).id);
    await a.succeeded(a.cardId);
  });

  it('자기 작업의 신호는 무시한다', async () => {
    const userId = await newSettingUser(e);
    const a = await startWaiting(userId);
    await e.redis.publish(preemptChannel(userId), a.taskId);
    await press(a.taskId);
    await e.redis.publish(`pickle:permission:${a.taskId}`, 'x');
    await a.succeeded(a.cardId);
    expect(log.filter((l) => l === `create:${a.taskId}`)).toHaveLength(1);
  });
});

describe('복구', () => {
  it('답이 확정되고 30초가 지나도 허락 대기면 재개 job 을 다시 넣는다', async () => {
    const userId = await newSettingUser(e);
    const t = await seedTask(e, userId, [ask]);
    const c = await collectEvents(e, userId);
    await e.queues.computerQueue.enqueue(t.taskId, userId);
    await c.until(() => c.got.some((g) => g.type === 'card.created'));
    await press(t.taskId);
    const queued: string[] = [];
    const queue = { enqueueResume: async (taskId: string) => void queued.push(taskId) };
    expect(await requeueResumes({ db: e.t.db, queue })).not.toContain(t.taskId); // 방금 답했다
    await requeueResumes({ db: e.t.db, queue, now: () => new Date(Date.now() + 31_000) });
    expect(queued).toContain(t.taskId);
  });

  it('hold_until 에서 60초가 지난 대기 컨테이너는 고아로 지우고 내린 시각을 적는다', async () => {
    const userId = await newSettingUser(e);
    const [t] = await e.t.db.insert(tasks).values({ userId, title: '주문', status: 'awaiting_permission' }).returning({ id: tasks.id });
    await e.t.db.insert(permissionRequests).values({ userId, taskId: t!.id, callId: 'c', emoji: '🛒', title: '?', rows: [], options: [], holdUntil: new Date() });
    containers.add(t!.id);
    expect(await sweepOrphanComputers({ db: e.t.db, launcher })).not.toContain(t!.id);
    expect(await sweepOrphanComputers({ db: e.t.db, launcher, now: () => new Date(Date.now() + 61_000) })).toContain(t!.id);
    expect((await requestOf(t!.id)).containerReleasedAt).not.toBeNull();
  });
});
