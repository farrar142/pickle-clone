// 로그인 상태를 작업 사이에 남긴다(#243): 컴퓨터를 내리기 직전에 남기고, 그 도메인으로 처음 갈 때 되살린다.
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeVaultComputer } from '@pickle/computer/testing';
import { events, taskSteps, tasks, vaultItems, vaultKeys } from '@pickle/db';
import { revokeLoginState, VaultError, type LoginState } from '@pickle/vault';
import { fakeRecord, FakeLoginStateStore, FakeSecretVault } from '@pickle/vault/testing';
import { keepLoginState, sweepLoginStates } from '../../src/computer/loginState.js';
import type { ComputerSession } from '../../src/computer/computer.js';
import { interruptTask } from '@pickle/core/task/interrupt.js';
import { runTask } from '../../src/run/task.js';
import { startWorkers } from '../../src/workers.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

/** 누가 봐도 가짜인 값. 로그·프레임·모델 입력 어디에도 남으면 안 된다. */
const COOKIE = 'fake-session-cookie-not-real';
const STORED = 'fake-local-storage-not-real';
const stateOf = (domain: string): LoginState => ({
  cookies: [{ name: 'sid', value: COOKIE, domain, path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' }],
  origins: [{ origin: `https://${domain}`, localStorage: [{ name: 'token', value: STORED }] }],
});

/** 도구가 여는 주소를 화면의 탐색 전 훅에 흘린다. */
class BrowsingComputer extends FakeComputer {
  screen = new FakeVaultComputer();
  /** 첫 도구가 끝난 뒤 한 번 벌어지는 일. */
  during: (() => Promise<unknown>) | null = null;
  override async open(o: { taskId: string }): Promise<ComputerSession> {
    const session = await super.open(o);
    return {
      ...session,
      vault: this.screen,
      run: async (tool, input, opts) => {
        if (tool === 'browser_open') {
          // 실제 컴퓨터는 이동이 멈춘 동안 페이지에 묻는 `redact` 가 끝나지 않는다.
          const { redact } = this.screen;
          this.screen.redact = () => Promise.reject(new Error('이동 중인 페이지는 읽을 수 없다'));
          await this.screen.navigate((input as { url: string }).url);
          this.screen.redact = redact;
        }
        const out = await session.run(tool, input, opts);
        const event = this.during;
        this.during = null;
        await event?.();
        return out;
      },
    };
  }
}

let e: Env;
const computer = new BrowsingComputer();
const vault = new FakeSecretVault();
let store = new FakeLoginStateStore();
const scripted = scriptedRouter(() => textReply('봤어요'), '장보기');
const deps = () => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, vault, loginStates: store });

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

async function userWithLogin(access = new Date(Date.now() + 3_600_000)) {
  const userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: 'fake-key', signPk: 's', logPk: 'l', accessUntil: access });
  const record = fakeRecord({ id: `fake-record-${randomBytes(4).toString('hex')}`, userId, keyId: 'fake-key' });
  await e.t.db.insert(vaultItems).values({ userId, keyId: 'fake-key', kind: 'login', site: 'www.shop.example', username: 'fake-user', record, bind: 'b' });
  return userId;
}

const open = (url: string) => ({ id: 'c1', name: 'browser_open', input: { url } });

/** 가게와 다른 곳을 둘러보는 작업 하나. [during] 은 화면이 떠 있는 동안 벌어지는 일. */
async function browse(userId: string, urls = ['https://www.shop.example/', 'https://other.example/']) {
  computer.screen = new FakeVaultComputer();
  for (const domain of ['shop.example', 'other.example']) computer.screen.states.set(domain, stateOf(domain));
  const { taskId } = await seedTask(e, userId, urls.map((u, i) => ({ ...open(u), id: `c${i + 1}` })));
  await runTask(deps(), taskId);
  expect((await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]!.status).toBe('succeeded');
  return taskId;
}

describe('로그인 상태', () => {
  it('저장한 로그인의 도메인만 남기고, 다음 작업에서 그 도메인으로 갈 때 되살린다. 값은 로그·프레임·모델 요청에 없다', async () => {
    store = new FakeLoginStateStore();
    const userId = await userWithLogin();
    const logs = vi.spyOn(console, 'error');
    const out = vi.spyOn(console, 'log');

    await browse(userId);
    expect(await store.domains(userId)).toEqual(['shop.example']);
    expect(computer.screen.imported).toEqual([]);

    const load = vi.spyOn(store, 'load');
    const save = vi.spyOn(store, 'save');
    const taskId = await browse(userId);
    // 접근 기록의 글은 등록 도메인이 아니라 저장해 둔 가게 주소를 말한다(#308).
    expect([load, save].map((spy) => (spy.mock.calls[0]![0] as unknown as { context: string }).context)).toEqual([
      expect.stringContaining('www.shop.example 로그인 상태를 되살림'),
      expect.stringContaining('www.shop.example 로그인 상태를 남김'),
    ]);
    expect(computer.screen.imported).toEqual([stateOf('shop.example')]);

    const seen = JSON.stringify([
      scripted.seen.map((p) => p.json),
      await e.t.db.select().from(events).where(eq(events.userId, userId)),
      await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)),
      (await e.t.db.select().from(tasks).where(eq(tasks.userId, userId))).map((t) => [t.handoff, t.resume]),
      logs.mock.calls,
      out.mock.calls,
    ]);
    expect(seen).toContain('www.shop.example');
    for (const value of [COOKIE, STORED]) expect(seen).not.toContain(value);
    logs.mockRestore();
    out.mockRestore();
  });

  it('간 적 없는 도메인의 것으로는 덮지 않는다', async () => {
    store = new FakeLoginStateStore();
    const userId = await userWithLogin();
    await browse(userId, ['https://other.example/']);
    expect(await store.domains(userId)).toEqual([]);
  });

  it.each<[string, (userId: string) => Promise<unknown>]>([
    ['접근을 끄면', async (userId) => {
      await revokeLoginState(e.redis, userId);
      await e.t.db.update(vaultKeys).set({ accessUntil: new Date() }).where(eq(vaultKeys.userId, userId));
    }],
    ['껐다가 다시 켜도', (userId) => revokeLoginState(e.redis, userId)],
    ['접근이 만료되면', (userId) => e.t.db.update(vaultKeys).set({ accessUntil: new Date(Date.now() - 1000) }).where(eq(vaultKeys.userId, userId))],
    ['로그인 항목을 지우면', (userId) => e.t.db.delete(vaultItems).where(eq(vaultItems.userId, userId))],
    ['사이트나 아이디를 바꾸면', (userId) => revokeLoginState(e.redis, userId, 'shop.example')],
  ])('작업 중에 %s 그 작업의 것은 남기지 않는다', async (_, event) => {
    store = new FakeLoginStateStore();
    const userId = await userWithLogin();
    computer.during = () => event(userId);
    await browse(userId);
    expect(await store.domains(userId)).toEqual([]);
  });

  it('저장하는 사이에 끄면 거둔다', async () => {
    store = new FakeLoginStateStore();
    const userId = await userWithLogin();
    const save = store.save.bind(store);
    store.save = async (o) => {
      await save(o);
      await revokeLoginState(e.redis, o.userId);
    };
    await browse(userId);
    expect(await store.domains(userId)).toEqual([]);
  });

  it('저장·불러오기 실패는 작업을 실패시키지 않고, 불러오지 못한 것은 덮지 않는다', async () => {
    store = new FakeLoginStateStore();
    const userId = await userWithLogin();
    store.save = async () => {
      throw new Error(COOKIE);
    };
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    await browse(userId);

    store = new FakeLoginStateStore();
    await store.save({ userId, keyId: 'fake-key', domain: 'shop.example', state: stateOf('shop.example') });
    const save = vi.spyOn(store, 'save');
    store.load = async () => {
      throw new VaultError('delegation_absent');
    };
    await browse(userId);
    expect(save).not.toHaveBeenCalled();
    expect(JSON.stringify(logs.mock.calls)).not.toContain(COOKIE);
    logs.mockRestore();
  });

  it('끝나지 않는 불러오기는 이동을 붙잡지 않는다', async () => {
    store = new FakeLoginStateStore();
    const userId = await userWithLogin();
    await store.save({ userId, keyId: 'fake-key', domain: 'shop.example', state: stateOf('shop.example') });
    store.load = () => new Promise(() => {});
    const save = vi.spyOn(store, 'save');
    const screen = new FakeVaultComputer();
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const kept = await keepLoginState({ store, vault: screen, db: e.t.db, redis: e.redis, userId, title: '장보기', loadTimeoutMs: 1 });
    await screen.navigate('https://www.shop.example/');
    await kept.save();
    expect(screen.imported).toEqual([]);
    expect(save).not.toHaveBeenCalled();
    logs.mockRestore();
  });

  const ask = { id: 'p1', name: 'ask_permission', input: { emoji: '🛒', title: '주문할까요?', rows: [{ label: '상품', value: '귤' }], options: [{ label: '주문하기' }, { label: '그만두기' }] } };
  /** 가게를 연 뒤 허락을 여쭙는 모델. */
  const asking = scriptedRouter((p) => (p.json.includes('p1') || p.json.includes('other.example') ? textReply('끝') : toolReply([ask])));

  /** 저장이 영원히 돌아오지 않는 컴퓨터로 가게를 연 작업 하나. */
  async function hungShop() {
    store = new FakeLoginStateStore();
    const userId = await userWithLogin();
    await store.save({ userId, keyId: 'fake-key', domain: 'shop.example', state: stateOf('shop.example') });
    computer.screen = new FakeVaultComputer();
    computer.screen.exportLoginState = () => new Promise(() => {});
    const { taskId } = await seedTask(e, userId, [open('https://www.shop.example/')]);
    return { userId, taskId };
  }

  it.each(['정상 끝', '그만두기', '대기 중 내림'])('저장이 멈춰도 한도 안에 컴퓨터를 내리고, 전에 저장한 것은 둔다: %s', async (end) => {
    const { userId, taskId } = await hungShop();
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stop = new AbortController();
    if (end === '그만두기') computer.during = () => interruptTask({ db: e.t.db, redis: e.redis }, { userId, taskId, kind: 'cancel', text: '그만' });
    const held = end === '대기 중 내림';
    await runTask({ ...deps(), ...(held ? { router: asking.router, stop: stop.signal, onHeld: () => stop.abort() } : {}), loginStateSaveMs: 20 }, taskId);
    expect(computer.closed).toContain(taskId);
    expect(await store.domains(userId)).toEqual(['shop.example']);
    expect(JSON.stringify(logs.mock.calls)).toContain('login_state_save:export');
    expect(JSON.stringify(logs.mock.calls)).not.toContain('shop.example');
    logs.mockRestore();
  });

  it('비켜 줄 때 저장이 멈춰도 뒤의 작업이 바로 시작한다', async () => {
    const a = await hungShop();
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const events = await collectEvents(e, a.userId);
    const workers = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, router: asking.router, computer, vault, loginStates: store, loginStateSaveMs: 20, busyRetryMs: 20, permission: { maxHolding: 100 } });
    try {
      await e.queues.computerQueue.enqueue(a.taskId, a.userId);
      await events.until(() => events.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@2'));
      const b = await seedTask(e, a.userId, [open('https://other.example/')]);
      await e.queues.computerQueue.enqueue(b.taskId, a.userId);
      await events.until(() => events.got.some((g) => g.type === 'card.patch' && (g.payload as { cardId: string }).cardId === b.cardId && JSON.stringify(g.payload).includes('"succeeded"')));
      expect(computer.closed).toContain(a.taskId);
    } finally {
      await workers.close();
      logs.mockRestore();
    }
  });

  it('접근이 만료된 사용자의 것은 1분 정리가 지운다', async () => {
    store = new FakeLoginStateStore();
    const alive = await userWithLogin();
    const expired = await userWithLogin(new Date(Date.now() - 1000));
    for (const userId of [alive, expired]) await store.save({ userId, keyId: 'fake-key', domain: 'shop.example', state: stateOf('shop.example') });
    await sweepLoginStates({ db: e.t.db, store });
    expect([await store.domains(alive), await store.domains(expired)]).toEqual([['shop.example'], []]);
  });
});
