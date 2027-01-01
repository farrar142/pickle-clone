// 네이버 메일 설정 맡기기(명세 21 §10): 모델 없이 스크립트가 만들고, 앱 비밀번호는 휴대폰의 키로 잠가 넘긴다. 화면은 가짜.
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NaverSetup, SetupStop } from '@pickle/computer';
import { FakeComputerHost, FakeLiveStream, FakeTakeoverScreen } from '@pickle/computer/testing';
import { cards, connections, events, messages, permissionRequests, tasks, taskSteps, vaultKeys } from '@pickle/db';
import { closeTakeover } from '@pickle/events';
import { loadConnectSettings, NAVER_SETUP_SEAL_INFO } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { DEV_IMAP_ACCOUNT, startDevImap, type DevImap } from '../../../api/src/dev/devImap.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import { dropSealedSetup, readSealedSetup } from '@pickle/core/connect/setupSealed.js';
import { activeNaverSetup, createNaverSetup } from '@pickle/core/connect/setupTask.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { interruptTask } from '@pickle/core/task/interrupt.js';
import { runTask, type TaskDeps } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, textReply } from '../computerHelpers.js';
import { hpkeOpen, x25519PublicOf } from '@pickle/vault';
import { markSetupPressed } from '@pickle/core/connect/setupSealed.js';
import { giveUpSetup } from '@pickle/core/connect/setupTask.js';
import { closeStaleTasks } from '../../src/run/recovery.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

/** 가짜 설정 화면. 시험이 2단계 인증과 로그인 상태를 고른다. */
const page = { twoFactor: 'on' as 'on' | 'off', loggedOut: false, made: [] as string[] };
const script: NaverSetup = {
  enableMail: async (): Promise<{ email: string | null } | SetupStop> => (page.loggedOut ? 'needs_user' : { email: DEV_IMAP_ACCOUNT.email }),
  twoFactor: async () => page.twoFactor,
  createAppPassword: async (name, pressing) => {
    await pressing();
    page.made.push(name);
    return { password: DEV_IMAP_ACCOUNT.password };
  },
  leave: async () => {},
};

class SetupComputer extends FakeComputer {
  override async open(o: { taskId: string }) {
    return { ...(await super.open(o)), setup: () => script, takeover: { endpoint: { host: 'computer', cdpPort: 1, apiPort: 2, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }, screen: new FakeTakeoverScreen() } };
  }
}

let e: Env;
let imap: DevImap;
let feature: FeatureDeps;
const vault = new FakeSecretVault();
const privateKey = randomBytes(32);
const phone = { privateKey, publicKey: x25519PublicOf(privateKey).toString('base64url') };
const scripted = scriptedRouter(() => textReply('끝'));

beforeAll(async () => {
  e = await createEnv();
  imap = await startDevImap({ host: '127.0.0.1', port: 0, httpPort: 0 });
  const connect = loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', DEV_IMAP_ALLOW: '1', NAVER_IMAP_HOST: '127.0.0.1', NAVER_IMAP_PORT: String(imap.port), NAVER_SETUP_ENABLED: '1' });
  feature = { db: e.t.db, redis: e.redis, now: () => new Date(), router: undefined as never, connect, queues: e.queues, vault, push: { sendNotice: async () => {}, sendTaskDone: async () => {} } as never };
});
afterAll(async () => {
  imap.close();
  await e.close();
});
beforeEach(async () => {
  Object.assign(page, { twoFactor: 'on', loggedOut: false, made: [] });
  // 같은 가짜 주소를 시험마다 새 사용자가 붙인다.
  await e.t.db.delete(connections);
  await e.t.db.update(permissionRequests).set({ status: 'answered', containerReleasedAt: new Date() });
});

const deps = (): TaskDeps => ({
  db: e.t.db, redis: e.redis, router: scripted.router, computer: new SetupComputer(), features: { list: [linkFeature], deps: feature },
  live: { host: new FakeComputerHost(), stream: new FakeLiveStream(), holdSeconds: 600, driveSeconds: 600 }, permission: { maxHolding: 100, slots: 101 },
});
/** api 처럼 작업을 만들고 worker 의 일로 줄 세운다. */
const ask = async (userId: string) => {
  const made = await createNaverSetup(feature, { userId, connectionId: null, publicKey: phone.publicKey });
  if (made.created) await linkFeature.connectJobs!.naver_setup!(feature, { kind: 'naver_setup', userId, taskId: made.taskId });
  return made.taskId;
};

/** 설정을 부탁하고 작업을 돌린다. `held` 가 있으면 화면을 넘긴 자리마다 부른다. */
async function run(held?: (o: { userId: string; taskId: string; requestId: string; count: number }) => Promise<unknown>) {
  const userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  const taskId = await ask(userId);
  const seen = await collectEvents(e, userId);
  const done = runTask(deps(), taskId);
  if (held) {
    const takeovers = () => seen.got.filter((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'takeover-card@1').length;
    for (let count = 1; ; count += 1) {
      const next = await Promise.race([seen.until(() => takeovers() >= count).then(() => true), done.then(() => false)]);
      if (!next) break;
      const open = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(permissionRequests.createdAt);
      await held({ userId, taskId, requestId: open.at(-1)!.id, count });
    }
  }
  await done;
  const task = (await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]!;
  const said = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).map((m) => (m.body as { text?: string }).text ?? '').join('\n');
  return { userId, taskId, task, said };
}
const answer = (requestId: string, result: 'done' | 'dismissed') => closeTakeover(e.t.db, e.redis, { requestId, result, answeredBy: 'app' });
const linkedRows = (userId: string) => e.t.db.select().from(connections).where(eq(connections.userId, userId));

describe('네이버 메일 설정 맡기기', () => {
  it('잠근 비밀번호만 넘기고, 풀린 값은 모델·작업 기록·카드·말풍선·로그·Redis 에 없다', async () => {
    const logs: unknown[] = [];
    const spies = (['log', 'warn', 'error', 'info'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a)));
    const { userId, taskId, task, said } = await run();
    spies.forEach((s) => s.mockRestore());
    expect(task.status).toBe('succeeded');
    expect(said).toContain('2단계 인증을 끄면');
    expect(page.made).toEqual(['Pickle']);
    // 연결은 휴대폰이 만든다.
    expect(await linkedRows(userId)).toEqual([]);
    const sealed = (await readSealedSetup(e.redis, userId, taskId))!;
    expect(sealed).toMatchObject({ email: DEV_IMAP_ACCOUNT.email, connectionId: null });
    const opened = hpkeOpen(phone.privateKey, Buffer.from(sealed.enc, 'base64url'), NAVER_SETUP_SEAL_INFO, `${userId}\n${taskId}`, Buffer.from(sealed.ct, 'base64url'));
    expect(opened.toString()).toBe(DEV_IMAP_ACCOUNT.password);
    expect(await e.redis.ttl(`naver_setup:sealed:${userId}:${taskId}`)).toBeLessThanOrEqual(600);
    const keys = await e.redis.keys('naver_setup:*');
    const kept = [
      scripted.seen,
      logs,
      await e.t.db.select().from(taskSteps),
      await e.t.db.select().from(tasks),
      await e.t.db.select().from(cards),
      await e.t.db.select().from(messages),
      await e.t.db.select().from(events),
      await Promise.all(keys.map((k) => e.redis.get(k))),
      await e.queues.connect.getDelayed(),
    ];
    expect(JSON.stringify(kept)).not.toContain(DEV_IMAP_ACCOUNT.password);
    expect(scripted.seen).toEqual([]);
  });

  it('받지 않은 채 시간이 지나면 지우고 다시 하라고 알린다. 받은 뒤에는 알리지 않는다', async () => {
    const { userId, taskId } = await run();
    const expire = () => linkFeature.connectJobs!.naver_setup_expire!(feature, { kind: 'naver_setup_expire', userId, taskId });
    await expire();
    await expire();
    expect(await readSealedSetup(e.redis, userId, taskId)).toBeNull();
    const told = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((m) => (m.body as { text?: string }).text?.includes('시간이 지나'));
    expect(told).toHaveLength(1);

    const got = await run();
    await dropSealedSetup(e.redis, got.userId, got.taskId);
    await linkFeature.connectJobs!.naver_setup_expire!(feature, { kind: 'naver_setup_expire', userId: got.userId, taskId: got.taskId });
    expect((await e.t.db.select().from(messages).where(eq(messages.userId, got.userId))).map((m) => JSON.stringify(m.body)).join()).not.toContain('시간이 지나');
  });

  it('로그인은 화면을 넘겨 받고 이어 간다', async () => {
    page.loggedOut = true;
    const { userId, task } = await run(async ({ requestId }) => {
      page.loggedOut = false;
      await answer(requestId, 'done');
    });
    expect(task.status).toBe('succeeded');
    expect(await readSealedSetup(e.redis, userId, (await e.t.db.select().from(tasks).where(eq(tasks.userId, userId)))[0]!.id)).not.toBeNull();
  });

  it('2단계 인증이 꺼진 채면 만들지 않고, 그만두면 연결하지 않는다', async () => {
    page.twoFactor = 'off';
    const off = await run(({ requestId }) => answer(requestId, 'done'));
    expect(off.said).toContain('2단계 인증이 꺼져 있어');
    expect(page.made).toEqual([]);
    expect(await linkedRows(off.userId)).toEqual([]);

    const quit = await run(({ requestId }) => answer(requestId, 'dismissed'));
    expect(quit.said).toContain('그만뒀어요');
    expect(await linkedRows(quit.userId)).toEqual([]);
  });

  it('비밀번호를 만드는 사이에 취소하면 연결하지 않고, 만든 비밀번호를 지우라고 알린다', async () => {
    const make = script.createAppPassword;
    let cancel = async (): Promise<unknown> => undefined;
    script.createAppPassword = async (name, pressing) => (await cancel(), make(name, pressing));
    page.loggedOut = true;
    const { userId, said } = await run(async ({ userId, taskId, requestId }) => {
      cancel = () => interruptTask({ db: e.t.db, redis: e.redis }, { userId, taskId, kind: 'cancel', text: '그만' });
      page.loggedOut = false;
      await answer(requestId, 'done');
    });
    script.createAppPassword = make;
    expect(page.made).toEqual(['Pickle']);
    expect(await linkedRows(userId)).toEqual([]);
    expect(said).toContain('애플리케이션 비밀번호는 지워 주세요');
  });

  it.each(['needs_user', 'mismatch'] as const)('「만들기」를 누른 뒤 %s 이면 다시 만들지 않고, 만들어졌을 수 있다고 알린다', async (stop) => {
    const make = script.createAppPassword;
    script.createAppPassword = async (name, pressing) => (await make(name, pressing), stop);
    const { userId, said } = await run();
    script.createAppPassword = make;
    expect(page.made).toEqual(['Pickle']);
    expect(await linkedRows(userId)).toEqual([]);
    expect(said).toContain('만들어졌을 수 있어요');
  });

  it('누른 뒤 worker 가 죽은 작업을 닫을 때도 알린다', async () => {
    const userId = await newSettingUser(e);
    const taskId = await ask(userId);
    await e.t.db.update(tasks).set({ status: 'running', heartbeatAt: new Date(0) }).where(eq(tasks.id, taskId));
    await markSetupPressed(e.redis, userId, taskId);
    await closeStaleTasks({ db: e.t.db, redis: e.redis });
    const said = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).map((m) => (m.body as { text?: string }).text ?? '').join('\n');
    expect(said).toContain('만들어졌을 수 있어요');
  });

  it('끝난 뒤 휴대폰이 받기 전의 취소는 잠긴 글을 치우고 지우라고 알린다', async () => {
    const { userId, taskId } = await run();
    expect(await giveUpSetup({ db: e.t.db, redis: e.redis }, userId, taskId)).toBe(true);
    expect(await e.redis.exists(`naver_setup:sealed:${userId}:${taskId}`)).toBe(0);
    expect(await giveUpSetup({ db: e.t.db, redis: e.redis }, userId, taskId)).toBe(false);
  });

  it('진행 중에는 작업이 하나이고, 취소하면 멈춘다', async () => {
    page.twoFactor = 'off';
    const { userId, task } = await run(async ({ userId, taskId }) => {
      expect(await ask(userId)).toBe(taskId);
      expect((await e.t.db.select().from(tasks).where(eq(tasks.userId, userId))).map((t) => t.id)).toEqual([taskId]);
      await interruptTask({ db: e.t.db, redis: e.redis }, { userId, taskId, kind: 'cancel', text: '그만' });
    });
    // 취소한 작업도 끝난 작업으로 닫히고 카드에 그만뒀다고 남는다.
    expect(task.status).toBe('succeeded');
    expect((await e.t.db.select().from(cards).where(eq(cards.taskId, task.id))).map((c) => c.state)).toEqual(expect.arrayContaining([expect.objectContaining({ declined: true })]));
    expect(page.made).toEqual([]);
    expect(await activeNaverSetup(e.t.db, userId)).toBeNull();
    expect(await linkedRows(userId)).toEqual([]);
  });
});
