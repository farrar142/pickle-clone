/** 쥔 대기가 컴퓨터 칸(2)을 다 차지하지 않는다(#300). 상한은 기본값 그대로 쓴다. */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeVaultComputer } from '@pickle/computer/testing';
import { permissionRequests, tasks, vaultKeys } from '@pickle/db';
import { FakeSecretVault } from '@pickle/vault/testing';
import { startWorkers, type Workers } from '../../src/workers.js';
import { deferred, FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

class VaultedComputer extends FakeComputer {
  override async open(o: { taskId: string }) {
    return { ...(await super.open(o)), vault: new FakeVaultComputer() };
  }
}

const ask = { id: 'p1', name: 'ask_permission', input: { emoji: '🛒', title: '주문할까요?', rows: [{ label: '상품', value: '귤' }], options: [{ label: '주문하기' }, { label: '그만두기' }] } };
const code = { id: 'k1', name: 'request_code', input: {} };
const { router } = scriptedRouter((p) => {
  if (p.json.includes('[재개]') || p.json.includes('버튼을 눌렀다')) return textReply('끝');
  if (p.json.includes('허락대기')) return toolReply([ask]);
  if (p.json.includes('번호대기')) return toolReply([code]);
  return textReply('끝');
});

let e: Env;
let workers: Workers;
const computer = new VaultedComputer();
beforeAll(async () => {
  e = await createEnv();
  workers = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, router, computer, vault: new FakeSecretVault(), vaultRetryMs: 0, resumeQueue: e.queues.computerQueue, busyRetryMs: 20 });
});
afterAll(async () => {
  await workers.close();
  await e.close();
});

const newUser = async () => {
  const userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  return userId;
};
const status = async (taskId: string) => (await e.t.db.select({ s: tasks.status }).from(tasks).where(eq(tasks.id, taskId)))[0]!.s;
const requestOf = async (taskId: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)))[0]!;

/** 새 일을 줄에 넣는다. `done` 은 그 작업 카드가 성공으로 바뀌면 풀린다. */
const enqueue = async (userId: string, say?: string) => {
  const t = await seedTask(e, userId);
  if (say) await e.t.db.update(tasks).set({ handoff: { messages: [{ role: 'user', content: say }, { role: 'assistant', content: [{ type: 'tool-call', toolCallId: SEARCH.id, toolName: SEARCH.name, input: SEARCH.input }] }], calls: [SEARCH] } }).where(eq(tasks.id, t.taskId));
  const c = await collectEvents(e, userId);
  await e.queues.computerQueue.enqueue(t.taskId, userId);
  const card = (type: string, has: string) => c.until(() => c.got.some((g) => g.type === type && JSON.stringify(g.payload).includes(has)));
  return { ...t, userId, asked: () => card('card.created', t.taskId), done: () => c.until(() => c.got.some((g) => g.type === 'card.patch' && (g.payload as { cardId: string }).cardId === t.cardId && JSON.stringify(g.payload).includes('"succeeded"'))) };
};
/** 대기 카드가 열리고 작업이 대기 상태가 될 때까지. */
const waiting = async (userId: string, say: '허락대기' | '번호대기') => {
  const t = await enqueue(userId, say);
  while ((await status(t.taskId)) !== 'awaiting_permission') await new Promise((resolve) => setImmediate(resolve));
  return t;
};
const press = async (t: { taskId: string; userId: string }) => {
  const r = await requestOf(t.taskId);
  await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: 'o1', answerText: '주문하기', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.id, r.id));
  await e.queues.computerQueue.enqueueResume(t.taskId, t.userId, r.id);
};
const released = async (taskId: string) => (await requestOf(taskId)).containerReleasedAt !== null;

describe('컴퓨터 칸', () => {
  it('인증번호 대기가 들어오면 허락 대기가 비키고, 다른 사용자와 같은 사용자의 새 일이 돈다. 비킨 카드는 답하면 이어 간다', async () => {
    const [ua, ub, uc] = [await newUser(), await newUser(), await newUser()];
    const a = await waiting(ua, '허락대기');
    const b = await waiting(ub, '번호대기');
    expect(await released(a.taskId)).toBe(true);
    expect(await released(b.taskId)).toBe(false);

    await (await enqueue(uc)).done();
    await (await enqueue(ua)).done();
    // 인증번호 대기는 화면을 지킨다.
    expect(await requestOf(b.taskId)).toMatchObject({ status: 'open', containerReleasedAt: null });

    await press(a);
    await a.done();
    // 다음 시험을 위해 같은 사용자의 새 일로 인증번호 대기를 끝낸다. 만료된 카드의 재개까지 끝나야 줄이 빈다.
    await (await enqueue(ub)).done();
    await b.done();
  });

  it('새 일이 줄에 섰는데 칸이 없으면 쥔 허락 대기가 비킨다', async () => {
    const [ua, uw, un] = [await newUser(), await newUser(), await newUser()];
    const a = await waiting(ua, '허락대기');
    const work = await seedTask(e, uw);
    const gate = deferred();
    computer.gates.set(work.taskId, gate);
    const opened = new Promise<void>((resolve) => (computer.onChange = () => void (computer.opened.includes(work.taskId) && resolve())));
    await e.queues.computerQueue.enqueue(work.taskId, uw);
    await opened;
    expect(await released(a.taskId)).toBe(false);

    await (await enqueue(un)).done();
    expect(await released(a.taskId)).toBe(true);
    expect(computer.closed).not.toContain(work.taskId);

    gate.resolve();
    await press(a);
    await a.done();
  });
});
