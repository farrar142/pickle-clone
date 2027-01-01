/** 새 일에 비킨 인증번호 대기는 그 일이 컴퓨터를 놓은 뒤에 잇는다(#307). */
import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FakeVaultComputer } from '@pickle/computer/testing';
import { cards, permissionRequests, tasks, vaultKeys } from '@pickle/db';
import { YIELDED_LABEL } from '@pickle/events';
import { FakeSecretVault } from '@pickle/vault/testing';
import { resumeTask, runTask, type TaskDeps } from '../../src/run/task.js';
import { startWorkers, type Workers } from '../../src/workers.js';
import { CODE_YIELDED_DONE_TEXT, UNATTENDED_TEXT } from '@pickle/core/purchase/vaultInput.js';
import { deferred, FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply, type Deferred } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

class VaultedComputer extends FakeComputer {
  override async open(o: { taskId: string }) {
    return { ...(await super.open(o)), vault: new FakeVaultComputer() };
  }
}

const code = { id: 'k1', name: 'request_code', input: {} };
/**
 * 「번호대기-N」 일은 재개해도 또 인증번호를 묻는다. 그 표지를 [stopped] 에 넣기 전까지.
 * 표지는 시험마다 따로다. 시간 초과로 남은 앞 시험이 다음 시험의 응답을 바꾸지 않는다.
 */
const stopped = new Set<string>();
const { router, seen } = scriptedRouter((p, n) => {
  const tag = /번호대기-\d+/.exec(p.json)?.[0];
  return tag && !stopped.has(tag) && !p.json.includes('다시 로그인하지 말고') ? toolReply([{ ...code, id: `k${n}` }]) : textReply('끝');
});

let e: Env;
let workers: Workers;
const computer = new VaultedComputer();
/** 컴퓨터 job 이 락을 얻고 놓은 순서. */
const order: string[] = [];
let onOrder = (): void => {};
beforeAll(async () => {
  e = await createEnv();
  workers = startWorkers({
    db: e.t.db,
    redis: e.redis,
    prefix: e.prefix,
    router,
    computer,
    vault: new FakeSecretVault(),
    vaultRetryMs: 0,
    resumeQueue: e.queues.computerQueue,
    busyRetryMs: 20,
    onComputerJob: (job, phase) => {
      order.push(`${phase}:${job.kind === 'resume' ? 'resume' : 'run'}:${job.taskId}`);
      onOrder();
    },
  });
});
// 인증번호 칸은 서버 전체에 하나다. 실패한 시험이 열어 둔 카드가 다음 시험의 요청을 거절시키지 않게 푼다.
afterEach(async () => {
  await e.t.db.update(permissionRequests).set({ containerReleasedAt: new Date() }).where(and(eq(permissionRequests.status, 'open'), isNull(permissionRequests.containerReleasedAt)));
});
afterAll(async () => {
  for (const tag of ['번호대기-1', '번호대기-2', '번호대기-3']) stopped.add(tag);
  await workers.close();
  await e.close();
});

const newUser = async () => {
  const userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  return userId;
};
const handoff = (say: string) => ({ messages: [{ role: 'user' as const, content: say }, { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: SEARCH.id, toolName: SEARCH.name, input: SEARCH.input }] }], calls: [SEARCH] });
const seed = async (userId: string, say?: string) => {
  const t = await seedTask(e, userId);
  if (say) await e.t.db.update(tasks).set({ handoff: handoff(say) }).where(eq(tasks.id, t.taskId));
  return t;
};
const requestsOf = (taskId: string) => e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(asc(permissionRequests.createdAt));
const statusOf = async (taskId: string) => (await e.t.db.select({ s: tasks.status }).from(tasks).where(eq(tasks.id, taskId)))[0]!.s;
type Collected = Awaited<ReturnType<typeof collectEvents>>;
/** 작업이 [n]번째 인증번호 카드를 띄우고 기다릴 때까지. 사용자 이벤트가 올 때만 다시 읽는다. */
const asked = async (events: Collected, taskId: string, n: number) => {
  for (;;) {
    const before = events.got.length;
    const rows = await requestsOf(taskId);
    if (rows.length >= n && rows[n - 1]!.status === 'open') return rows;
    await events.until(() => events.got.length > before);
  }
};
/** [tag] 의 일이 그만 묻게 하고, 새 일 하나를 돌려 비킨 일을 끝까지 잇는다. */
const finish = async (events: Collected, userId: string, cardId: string, tag: string) => {
  stopped.add(tag);
  const last = await seed(userId);
  await e.queues.computerQueue.enqueue(last.taskId, userId);
  await events.until(() => events.got.some((g) => g.type === 'card.patch' && (g.payload as { cardId: string }).cardId === cardId && JSON.stringify(g.payload).includes('"succeeded"')));
};
const until = (done: () => boolean) =>
  new Promise<void>((resolve) => {
    const check = () => done() && resolve();
    onOrder = check;
    check();
  });
const hold = (taskId: string): Deferred => {
  const gate = deferred();
  computer.gates.set(taskId, gate);
  return gate;
};
const at = (entry: string) => order.indexOf(entry);

describe('비킨 인증번호 카드', () => {
  it('새 일이 먼저 돌고, 재개는 그 일이 컴퓨터를 놓은 뒤에 한 번 다시 여쭌다', async () => {
    const userId = await newUser();
    const events = await collectEvents(e, userId);
    const a = await seed(userId, '번호대기-1');
    await e.queues.computerQueue.enqueue(a.taskId, userId);
    await asked(events, a.taskId, 1);
    const b = await seed(userId);
    const gate = hold(b.taskId);
    await e.queues.computerQueue.enqueue(b.taskId, userId);
    // 새 일은 바로 시작해 컴퓨터를 달라고 하고, 앞 일이 비킨 뒤에야 연다.
    await new Promise<void>((resolve) => {
      const check = () => computer.opened.includes(b.taskId) && resolve();
      computer.onChange = check;
      check();
    });
    const [head] = await e.t.db.select().from(cards).where(and(eq(cards.taskId, a.taskId), isNull(cards.requestId)));
    expect(head!.state).toMatchObject({ currentLabel: YIELDED_LABEL });
    // 새 일이 컴퓨터를 쥔 동안 재개는 시작하지 않는다.
    gate.resolve();
    const rows = await asked(events, a.taskId, 2);
    expect(order.lastIndexOf(`end:run:${b.taskId}`)).toBeLessThan(at(`start:resume:${a.taskId}`));
    expect(rows).toHaveLength(2);
    expect(rows[0]!.vault).toMatchObject({ result: 'expired', closedBy: 'yield' });
    const [card] = await e.t.db.select().from(cards).where(eq(cards.requestId, rows[0]!.id));
    expect((card!.state as { doneText: string }).doneText).toBe(CODE_YIELDED_DONE_TEXT);
    // 다시 띄운 카드는 그대로 열려 있다.
    expect((await requestsOf(a.taskId))[1]).toMatchObject({ status: 'open', containerReleasedAt: null });
    await finish(events, userId, a.cardId, '번호대기-1');
  });

  it('비킨 것은 요청 한도(3번)에 세지 않는다', async () => {
    const userId = await newUser();
    const events = await collectEvents(e, userId);
    const a = await seed(userId, '번호대기-2');
    await e.queues.computerQueue.enqueue(a.taskId, userId);
    await asked(events, a.taskId, 1);
    for (let n = 2; n <= 4; n += 1) {
      const next = await seed(userId);
      await e.queues.computerQueue.enqueue(next.taskId, userId);
      await asked(events, a.taskId, n);
    }
    await finish(events, userId, a.cardId, '번호대기-2');
  });

  it('새 일이 둘이면 둘 다 끝난 뒤에 잇는다', async () => {
    const userId = await newUser();
    const events = await collectEvents(e, userId);
    const a = await seed(userId, '번호대기-3');
    await e.queues.computerQueue.enqueue(a.taskId, userId);
    await asked(events, a.taskId, 1);
    const [b, c] = [await seed(userId), await seed(userId)];
    const gates = [hold(b.taskId), hold(c.taskId)];
    await e.queues.computerQueue.enqueue(b.taskId, userId);
    await e.queues.computerQueue.enqueue(c.taskId, userId);
    await until(() => at(`start:run:${b.taskId}`) >= 0 || at(`start:run:${c.taskId}`) >= 0);
    for (const gate of gates) gate.resolve();
    await asked(events, a.taskId, 2);
    for (const t of [b, c]) {
      expect(await statusOf(t.taskId)).toBe('succeeded');
      expect(at(`end:run:${t.taskId}`)).toBeLessThan(at(`start:resume:${a.taskId}`));
    }
    expect(await requestsOf(a.taskId)).toHaveLength(2);
    await finish(events, userId, a.cardId, '번호대기-3');
  });

  it('답이 없어 닫힌 뒤에는 다시 묻지 않는다', async () => {
    const userId = await newUser();
    const a = await seed(userId, '번호대기-4');
    const deps: TaskDeps = { db: e.t.db, redis: e.redis, router, computer, vault: new FakeSecretVault(), vaultRetryMs: 0, permission: { holdSeconds: 0 } };
    await runTask(deps, a.taskId);
    const [first] = await requestsOf(a.taskId);
    expect(first!.vault).toMatchObject({ result: 'expired', closedBy: 'timeout' });
    // 모델이 말을 듣지 않고 다시 물어도 서버가 돌려보낸다.
    const stubborn = scriptedRouter((p) => (p.json.includes(UNATTENDED_TEXT) ? textReply('끝') : toolReply([{ ...code, id: 'again' }])));
    await resumeTask({ ...deps, router: stubborn.router }, a.taskId, first!.id);
    expect(await requestsOf(a.taskId)).toHaveLength(1);
    expect(stubborn.seen.at(-1)!.json).toContain(UNATTENDED_TEXT);
    expect(seen.length).toBeGreaterThan(0);
  });
});
