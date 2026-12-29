import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LauncherError, type ComputerEndpoint, type Launcher, type LauncherListing, type ToolOutcome } from '@pickle/computer';
import { cards, messages, tasks } from '@pickle/db';
import { LauncherComputer, launcherWorkspace, type ComputerBackend } from '../../src/computer/launcherComputer.js';
import { runTask } from '../../src/run/task.js';
import { scriptedRouter, seedTask, textReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const EP: ComputerEndpoint = { host: 'computer.test', cdpPort: 9222, apiPort: 10001 };

class FakeLauncher implements Launcher {
  calls: string[] = [];
  createError: Error | null = null;
  /** 앞의 몇 번은 칸이 다 찼다고 답한다 */
  busyFirst = 0;
  hangCreate = false;
  listing: LauncherListing = { containers: [], networks: [] };
  async create(taskId: string, userId: string) {
    this.calls.push(`create:${taskId}:${userId}`);
    if (this.hangCreate) await new Promise(() => {});
    if (this.busyFirst > 0) {
      this.busyFirst -= 1;
      throw new LauncherError('busy', '컴퓨터 칸이 다 찼다');
    }
    if (this.createError) throw this.createError;
    return EP;
  }
  async delete(taskId: string) {
    this.calls.push(`delete:${taskId}`);
  }
  async list(): Promise<LauncherListing> {
    // 만든 컴퓨터는 목록에 보인다(붙기 전에 확인한다).
    const made = this.calls.filter((c) => c.startsWith('create:')).map((c) => c.split(':')[1]!);
    const containers = made.map((taskId) => ({ taskId, id: taskId, state: 'running', createdAt: new Date().toISOString() }));
    return this.listing.containers.length > 0 ? this.listing : { containers, networks: [] };
  }
  async ensureVolume(userId: string) {
    this.calls.push(`volume:${userId}`);
  }
  async removeVolume(userId: string) {
    this.calls.push(`volume-delete:${userId}`);
  }
}

let e: Env;
let handler: (p: Prompt, n: number) => unknown = () => textReply('끝');
const scripted = scriptedRouter((p, n) => handler(p, n));
const launcher = new FakeLauncher();
let exec: (tool: string) => Promise<ToolOutcome> = async (tool) => ({ ok: true, label: `${tool} 했어요`, text: '본문' });
let connectError: Error | null = null;
/** 앞의 몇 번은 붙기가 돌아오지 않는다 */
let hangConnect = 0;
let backendClosed = 0;
const backend: ComputerBackend = {
  async connect() {
    if (connectError) throw connectError;
    if (hangConnect-- > 0) await new Promise(() => {});
    return { execute: (tool) => exec(tool), close: async () => void (backendClosed += 1) };
  },
};
const computer = new LauncherComputer({ launcher, backend, waitReady: async () => {}, busyRetryMs: 1, busyWaitMs: 50 });
const run = (taskId: string, stallMs?: number) => runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, stallMs }, taskId);
const status = async (taskId: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]!;

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const fresh = async () => {
  launcher.calls.length = 0;
  launcher.createError = null;
  launcher.busyFirst = 0;
  launcher.hangCreate = false;
  connectError = null;
  hangConnect = 0;
  backendClosed = 0;
  handler = () => textReply('끝');
  const userId = await newSettingUser(e);
  return { userId, ...(await seedTask(e, userId)) };
};

describe('launcher 컴퓨터', () => {
  it('성공: 만들고(작업 id·사용자 id) 일하고 끝나면 지운다', async () => {
    const t = await fresh();
    await run(t.taskId);
    expect((await status(t.taskId)).status).toBe('succeeded');
    expect(launcher.calls).toEqual([`create:${t.taskId}:${t.userId}`, `delete:${t.taskId}`]);
    expect(backendClosed).toBe(1);
  });

  it('실패(모델 오류): 그래도 지운다', async () => {
    const t = await fresh();
    handler = () => new Error('모델 500');
    await run(t.taskId);
    expect(await status(t.taskId)).toMatchObject({ status: 'failed', errorCode: 'error' });
    expect(launcher.calls.at(-1)).toBe(`delete:${t.taskId}`);
    expect(launcher.calls.filter((c) => c.startsWith('delete'))).toHaveLength(1);
  });

  it('첫 도구가 두 번 멈춤: 컨테이너를 남기지 않는다', async () => {
    const t = await fresh();
    exec = () => new Promise(() => {});
    try {
      await run(t.taskId, 40);
    } finally {
      exec = async (tool) => ({ ok: true, label: `${tool} 했어요`, text: '본문' });
    }
    expect(await status(t.taskId)).toMatchObject({ status: 'succeeded', errorCode: 'stalled' });
    // 멈춘 것 둘 다 지운다
    expect(launcher.calls.filter((c) => !c.startsWith('volume'))).toEqual([`create:${t.taskId}:${t.userId}`, `delete:${t.taskId}`, `create:${t.taskId}:${t.userId}`, `delete:${t.taskId}`]);
  });

  it('컨테이너가 안 떠도(칸 없음·docker 오류) failed 카드와 안내가 가고 흔적을 지운다', async () => {
    for (const err of [new LauncherError('busy', '컴퓨터 칸이 다 찼다'), new LauncherError('docker', '이미지 없음')]) {
      const t = await fresh();
      launcher.createError = err;
      await run(t.taskId);
      expect(await status(t.taskId)).toMatchObject({ status: 'failed', errorCode: 'computer_unavailable', handoff: null });
      const [card] = await e.t.db.select().from(cards).where(eq(cards.taskId, t.taskId));
      expect(card!.state).toMatchObject({ status: 'failed' });
      const texts = (await e.t.db.select().from(messages).where(eq(messages.userId, t.userId))).map((m) => (m.body as { text?: string }).text);
      expect(texts).toContain('지금은 피클의 컴퓨터를 켤 수 없어요. 잠시 뒤에 다시 부탁해 주세요.');
      expect(launcher.calls.filter((c) => c.startsWith('delete'))).toHaveLength(1);
    }
  });

  it('칸이 잠깐 차 있다 나면 기다렸다가 컴퓨터를 받는다(바로 computer_unavailable 로 실패하지 않는다)', async () => {
    const t = await fresh();
    launcher.busyFirst = 3;
    await run(t.taskId);
    expect(await status(t.taskId)).toMatchObject({ status: 'succeeded' });
    expect(launcher.calls.filter((c) => c.startsWith('create'))).toHaveLength(4);
  });

  it('붙기(CDP)에 실패해도 만든 컨테이너는 지운다', async () => {
    const t = await fresh();
    connectError = new Error('CDP 거절');
    await run(t.taskId);
    expect(await status(t.taskId)).toMatchObject({ status: 'failed', errorCode: 'computer_unavailable' });
    expect(launcher.calls).toEqual([`create:${t.taskId}:${t.userId}`, `delete:${t.taskId}`]);
  });

  it('붙기가 돌아오지 않으면 한도 뒤 새 컨테이너로 이어 끝낸다', async () => {
    const t = await fresh();
    hangConnect = 1;
    const quick = new LauncherComputer({ launcher, backend, waitReady: async () => {}, connectTimeoutMs: 20 });
    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer: quick }, t.taskId);
    expect(await status(t.taskId)).toMatchObject({ status: 'succeeded', errorCode: null });
    const create = `create:${t.taskId}:${t.userId}`;
    expect(launcher.calls).toEqual([create, `delete:${t.taskId}`, create, `delete:${t.taskId}`]);
  });

  it('붙기가 두 번 다 돌아오지 않으면 끝내고 컨테이너를 남기지 않는다', async () => {
    const t = await fresh();
    hangConnect = 2;
    const quick = new LauncherComputer({ launcher, backend, waitReady: async () => {}, connectTimeoutMs: 20 });
    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer: quick }, t.taskId);
    expect(await status(t.taskId)).toMatchObject({ status: 'succeeded', errorCode: 'stalled' });
    const [card] = await e.t.db.select().from(cards).where(eq(cards.taskId, t.taskId));
    expect(card!.state).toMatchObject({ status: 'succeeded', unable: true });
    expect(launcher.calls.filter((c) => c.startsWith('delete'))).toHaveLength(2);
    expect(launcher.calls.at(-1)).toBe(`delete:${t.taskId}`);
  });

  it('준비 대기에 실패해도 지운다', async () => {
    const t = await fresh();
    const slow = new LauncherComputer({ launcher, backend, waitReady: async () => Promise.reject(new LauncherError('unreachable', '제때 준비되지 않았다')) });
    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer: slow }, t.taskId);
    expect(await status(t.taskId)).toMatchObject({ status: 'failed', errorCode: 'computer_unavailable' });
    expect(launcher.calls).toEqual([`create:${t.taskId}:${t.userId}`, `delete:${t.taskId}`]);
  });

  it('컨테이너를 만드는 중에 멈추면(stalled) 흔적을 지운다', async () => {
    const t = await fresh();
    launcher.hangCreate = true;
    await run(t.taskId, 40);
    expect((await status(t.taskId)).status).toBe('failed');
    expect(launcher.calls).toEqual([`create:${t.taskId}:${t.userId}`, `delete:${t.taskId}`]);
  });

  it('세팅의 작업 공간은 launcher 로 볼륨을 만든다', async () => {
    launcher.calls.length = 0;
    await launcherWorkspace(launcher).ensure('u-1');
    expect(launcher.calls).toEqual(['volume:u-1']);
  });
});
