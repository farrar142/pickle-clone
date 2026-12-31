import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Launcher, LauncherListing } from '@pickle/computer';
import { cards, messages, permissionRequests, tasks } from '@pickle/db';
import { createTaskCard } from '@pickle/events';
import { transitionTask } from '@pickle/core/task/taskState.js';
import { closeStaleTasks, recoverInterruptedTasks, STALE_TASK_MS, sweepOrphanComputers } from '../../src/run/recovery.js';
import { breakCardClose, seedTask } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const launcherOf = (listing: LauncherListing, deleted: string[] = [], failList = false): Launcher => ({
  create: async () => {
    throw new Error('쓰지 않는다');
  },
  delete: async (id) => void deleted.push(id),
  list: async () => {
    if (failList) throw new Error('launcher 꺼짐');
    return listing;
  },
  ensureVolume: async () => {},
  removeVolume: async () => {},
});
/** 「소식이 끊긴 지 한참 뒤」의 지금. */
const later = () => new Date(Date.now() + STALE_TASK_MS + 5_000);
const container = (taskId: string) => ({ taskId, id: `c-${taskId}`, state: 'running', createdAt: '2026-12-21T00:00:00Z' });

describe('worker 시작 때 정리', () => {
  it('provisioning·running 으로 남은 작업은 interrupted 로 닫고 카드를 패치하고 안내를 남기며, 활성이 아닌 컨테이너·네트워크를 지운다', async () => {
    const userId = await newSettingUser(e);
    const prov = await seedTask(e, userId);
    const run = await seedTask(e, userId);
    const queued = await seedTask(e, userId);
    const done = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ status: 'provisioning' }).where(eq(tasks.id, prov.taskId));
    await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, run.taskId));
    await e.t.db.update(tasks).set({ status: 'succeeded', handoff: null }).where(eq(tasks.id, done.taskId));
    const c = await collectEvents(e, userId);

    const deleted: string[] = [];
    const listing: LauncherListing = {
      containers: [container(prov.taskId), container(run.taskId), container(done.taskId), container('orphan-1')],
      networks: [{ taskId: 'orphan-2', id: 'n1', name: 'pickle-net-orphan-2' }, { taskId: queued.taskId, id: 'n2', name: 'x' }],
    };
    const r = await recoverInterruptedTasks({ db: e.t.db, redis: e.redis, now: later, launcher: launcherOf(listing, deleted) });

    expect(r.interrupted.sort()).toEqual([prov.taskId, run.taskId].sort());
    expect(deleted.sort()).toEqual([prov.taskId, run.taskId, done.taskId, 'orphan-1', 'orphan-2'].sort()); // queued 인 작업의 것은 건드리지 않는다
    for (const t of [prov, run]) {
      expect((await e.t.db.select().from(tasks).where(eq(tasks.id, t.taskId)))[0]).toMatchObject({ status: 'failed', errorCode: 'interrupted', handoff: null });
      expect((await e.t.db.select().from(cards).where(eq(cards.taskId, t.taskId)))[0]!.state).toMatchObject({ status: 'failed' });
    }
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, queued.taskId)))[0]!.status).toBe('queued');
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, done.taskId)))[0]!.status).toBe('succeeded');
    const notices = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((m) => (m.body as { text?: string }).text?.includes('서버가 다시 시작'));
    expect(notices).toHaveLength(2);
    expect(notices.every((m) => (m.body as { system?: boolean }).system === true)).toBe(true);
    // 카드 패치가 이벤트로 나갔다
    await c.until(() => c.got.filter((g) => g.type === 'card.patch').length >= 2);
  });

  it('돌고 있는 남의 작업(소식이 최근)은 닫지 않고, 소식이 끊긴 것만 interrupted 로 닫는다(worker 가 여럿일 때)', async () => {
    const userId = await newSettingUser(e);
    const alive = await seedTask(e, userId);
    const dead = await seedTask(e, userId);
    const t0 = new Date();
    await e.t.db.update(tasks).set({ status: 'running', heartbeatAt: t0 }).where(eq(tasks.id, alive.taskId));
    await e.t.db.update(tasks).set({ status: 'running', heartbeatAt: new Date(t0.getTime() - STALE_TASK_MS - 1_000) }).where(eq(tasks.id, dead.taskId));
    expect(await closeStaleTasks({ db: e.t.db, redis: e.redis })).toEqual([dead.taskId]);
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, alive.taskId)))[0]).toMatchObject({ status: 'running', errorCode: null });
    // 컨테이너도 활성 작업의 것은 지우지 않는다.
    const deleted: string[] = [];
    await recoverInterruptedTasks({ db: e.t.db, redis: e.redis, launcher: launcherOf({ containers: [container(alive.taskId), container('orphan-9')], networks: [] }, deleted) });
    expect(deleted).toEqual(['orphan-9']);
  });

  it('다시 돌려도(재시작 반복) 말풍선·패치가 겹치지 않는다', async () => {
    const userId = await newSettingUser(e);
    const t = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, t.taskId));
    const l = launcherOf({ containers: [], networks: [] });
    await recoverInterruptedTasks({ db: e.t.db, redis: e.redis, now: later, launcher: l });
    const second = await recoverInterruptedTasks({ db: e.t.db, redis: e.redis, now: later, launcher: l });
    expect(second.interrupted).toEqual([]);
    expect((await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((m) => m.role === 'pickle' && m.kind === 'text')).toHaveLength(1);
  });

  it('작업 전이와 카드 수정 사이에서 실패하면 둘 다 바뀌지 않고, 다음 정리가 다시 마무리한다', async () => {
    const userId = await newSettingUser(e);
    const t = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, t.taskId));
    const restore = await breakCardClose(e, t.taskId);

    expect(await closeStaleTasks({ db: e.t.db, redis: e.redis, now: later })).toEqual([]);
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, t.taskId)))[0]).toMatchObject({ status: 'running', errorCode: null });
    expect((await e.t.db.select().from(cards).where(eq(cards.taskId, t.taskId)))[0]!.state).toMatchObject({ status: 'queued' });

    await restore();
    expect(await closeStaleTasks({ db: e.t.db, redis: e.redis, now: later })).toEqual([t.taskId]);
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, t.taskId)))[0]).toMatchObject({ status: 'failed', errorCode: 'interrupted' });
    expect((await e.t.db.select().from(cards).where(eq(cards.taskId, t.taskId)))[0]!.state).toMatchObject({ status: 'failed' });
  });

  it('launcher 가 안 닿아도 작업은 닫고, launcher 가 없는 배포도 된다', async () => {
    const userId = await newSettingUser(e);
    const a = await seedTask(e, userId);
    const b = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, a.taskId));
    const r1 = await recoverInterruptedTasks({ db: e.t.db, redis: e.redis, now: later, launcher: launcherOf({ containers: [], networks: [] }, [], true) });
    expect(r1.interrupted).toEqual([a.taskId]);
    await e.t.db.update(tasks).set({ status: 'provisioning' }).where(eq(tasks.id, b.taskId));
    const r2 = await recoverInterruptedTasks({ db: e.t.db, redis: e.redis, now: later });
    expect(r2).toEqual({ interrupted: [b.taskId], removed: [] });
  });

  it('주기 정리: 지우기가 한 번 실패한 고아는 다음 바퀴에 지우고, 활성 작업의 컴퓨터는 건드리지 않는다', async () => {
    const userId = await newSettingUser(e);
    const live = await seedTask(e, userId);
    await e.t.db.update(tasks).set({ status: 'running' }).where(eq(tasks.id, live.taskId));
    const listing: LauncherListing = { containers: [container(live.taskId), container('stuck-1'), container('stuck-2')], networks: [] };
    const deleted: string[] = [];
    let failOnce = true;
    const launcher: Launcher = {
      ...launcherOf(listing, deleted),
      delete: async (id) => {
        if (id === 'stuck-1' && failOnce) {
          failOnce = false;
          throw new Error('docker 거절');
        }
        deleted.push(id);
      },
    };
    expect((await sweepOrphanComputers({ db: e.t.db, launcher })).sort()).toEqual(['stuck-2']);
    expect(await sweepOrphanComputers({ db: e.t.db, launcher })).toEqual(['stuck-1', 'stuck-2']);
    expect(deleted).not.toContain(live.taskId);
  });
});

describe('허락 대기인 작업', () => {
  const waiting = async () => {
    const userId = await newSettingUser(e);
    const t = await seedTask(e, userId);
    await transitionTask(e.t.db, t.taskId, 'provisioning');
    await transitionTask(e.t.db, t.taskId, 'running');
    expect(await transitionTask(e.t.db, t.taskId, 'awaiting_permission')).toBe(true);
    return { userId, ...t };
  };
  const statusOf = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!.status;
  const permissionCard = async (userId: string, taskId: string) => {
    const [req] = await e.t.db.insert(permissionRequests).values({ userId, taskId, callId: 'call-1', emoji: '🛒', title: '주문할까요?', rows: [], options: [], holdUntil: new Date() }).returning();
    const [card] = await e.t.db.insert(cards).values({ userId, taskId, requestId: req!.id, bundleRef: 'permission-card@2', state: {} }).returning();
    return card!;
  };

  it('끊긴 작업으로 닫지 않고, 컨테이너도 지우지 않는다', async () => {
    const t = await waiting();
    expect(await closeStaleTasks({ db: e.t.db, redis: e.redis, now: later })).not.toContain(t.taskId);
    expect(await statusOf(t.taskId)).toBe('awaiting_permission');
    expect(await sweepOrphanComputers({ db: e.t.db, launcher: launcherOf({ containers: [container(t.taskId)], networks: [] }) })).toEqual([]);
  });

  it('답을 받아 이어 가는 전이는 동시에 불러도 한 번만 된다', async () => {
    const t = await waiting();
    const won = await Promise.all([transitionTask(e.t.db, t.taskId, 'running'), transitionTask(e.t.db, t.taskId, 'running')]);
    expect(won.sort()).toEqual([false, true]);
  });

  it('허락 카드가 있어도 작업 카드는 하나로 찾고, 열린 요청은 작업당 하나다', async () => {
    const t = await waiting();
    const permission = await permissionCard(t.userId, t.taskId);
    await expect(permissionCard(t.userId, t.taskId)).rejects.toThrow();
    const again = await createTaskCard(e.t.db, e.redis, { userId: t.userId, taskId: t.taskId, state: { title: 'x', status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] } });
    expect(again.created).toBe(false);
    expect(again.cardId).not.toBe(permission.id);
  });
});
