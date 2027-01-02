// 작업 컴퓨터로 지켜보기와 다시 로그인(명세 11 §9·§10). 컴퓨터·화면·보관함은 가짜, 시계는 주입.
import { randomBytes } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LauncherError, type LoginScreen, type PageProbe } from '@pickle/computer';
import { FakeVaultComputer } from '@pickle/computer/testing';
import { automations, automationUsage, events, loginBlocks, messages, tasks, users, vaultItems, vaultKeys } from '@pickle/db';
import { chargeUsage, createAutomation, pullAutomation, updateAutomation } from '@pickle/events';
import { loadConnectSettings, type WebTrigger, loadUsageSettings } from '@pickle/protocol';
import { itemBindBytes } from '@pickle/vault';
import { deviceKeys, fakeRecord, FakeSecretVault, signed } from '@pickle/vault/testing';
import { runAutomationJob, sweepAutomations } from '@pickle/core/automation/engine.js';
import { resumeAfterLogin } from '@pickle/core/automation/login.js';
import type { ComputerProvider, ComputerSession } from '../../src/computer/computer.js';
import { runAutomationJob as runJob, type Features } from '@pickle/core/base/feature.js';
import { sweepOrphanComputers } from '../../src/run/recovery.js';
import { scheduleSeat } from '../../src/run/slots.js';
import { runWatchJob, WATCH_RUNS_PER_DAY } from '../../src/watch/computerCheck.js';
import { opened, pageReader } from '../../src/watch/computerReader.js';
import { takeExtract } from '../../src/watch/feature.js';
import { FakePageFetcher } from '../../src/watch/pageFetcher.js';
import { webWatcher } from '../../src/watch/watcher.js';
import { computerUserLock } from '../../src/workers.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const URL = 'https://shop.example/my';
const LOGIN = 'https://shop.example/login';
/** 누가 봐도 가짜인 값. */
const PASSWORD = 'fake-password-not-real';
const keys = deviceKeys(randomBytes(32));
const HOUR = 3_600_000;

/** 가짜 가게: 로그인해야 내 값이 보인다. */
class Site implements PageProbe {
  loggedIn = false;
  value = 'a';
  status = 200;
  /** 로그인 칸의 모양. */
  form: 'password' | 'username' | 'challenge' = 'password';
  /** 로그인 화면이 올라온 도메인. */
  loginAt = LOGIN;
  /** 값을 넣고 누른 뒤. */
  after: 'in' | 'refuse' | 'code' | 'die' = 'in';
  submits = 0;
  opens = 0;
  private url = URL;
  private named = false;
  private asked = false;

  constructor(private vault: () => FakeVaultComputer) {}

  async open(url: string) {
    this.opens++;
    this.url = url;
    this.named = false;
    this.asked = false;
    return { status: this.status };
  }
  async reload() {
    return this.open(this.url);
  }
  async read() {
    if (this.loggedIn) return { url: this.url, html: `<main>내 값 ${this.value}</main>` };
    return { url: this.loginAt, html: '<form><input type="password"></form>' };
  }
  async loginScreen(): Promise<LoginScreen> {
    if (this.loggedIn) return { kind: 'none' };
    if (this.form === 'challenge' || this.asked) return { kind: 'challenge' };
    if (this.form === 'username' && !this.named) return { kind: 'username', username: 'p1', submit: null };
    return { kind: 'password', username: null, password: 'p2', submit: null };
  }
  async typeUsername() {}
  async submit(o: { field: string }) {
    if (o.field === 'p1') {
      this.named = true;
      return;
    }
    this.submits++;
    if (this.after === 'die') throw new Error('도중에 죽었다');
    if (this.after === 'code') this.asked = true;
    if (this.after === 'in' && this.vault().filled.at(-1)?.value === PASSWORD) this.loggedIn = true;
  }
}

class Computers implements ComputerProvider {
  screen = new FakeVaultComputer();
  site = new Site(() => this.screen);
  opened: string[] = [];
  closed: string[] = [];
  full = false;
  cleanups = 0;
  private held?: { entered: () => void; go: Promise<void> };
  async cleanup() {
    this.cleanups++;
  }
  /** 다음에 여는 컴퓨터를 놓아 줄 때까지 잡아 둔다. */
  hold() {
    let release!: () => void;
    const go = new Promise<void>((r) => (release = r));
    const entered = new Promise<void>((r) => (this.held = { entered: r, go }));
    return { entered, release };
  }
  async open(o: { taskId: string }): Promise<ComputerSession> {
    if (this.full) throw new LauncherError('busy', '컴퓨터 칸이 다 찼다');
    this.opened.push(o.taskId);
    const held = this.held;
    this.held = undefined;
    held?.entered();
    await held?.go;
    return { run: async () => ({ ok: true, label: '', text: '' }), close: async () => void this.closed.push(o.taskId), vault: this.screen, probe: this.site };
  }
}

let e: Env;
let now = Date.parse('2026-03-02T03:00:00Z');
let computer = new Computers();
let vault = new FakeSecretVault();
let busy = false;
const fetcher = new FakePageFetcher();
const scripted = scriptedRouter((p) => textReply(JSON.stringify({ value: /내 값 (\w+)/.exec(p.json)?.[1] ?? '' })));
const watcher = webWatcher({ fetcher, takeExtract, reader: pageReader });
const notices: unknown[] = [];
let features: Features;

beforeAll(async () => {
  e = await createEnv();
  const push = { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async (_: string, n: unknown) => void notices.push(n) };
  features = {
    list: [{ name: 'automations', automationJob: (deps, job) => runAutomationJob(deps, [watcher], job) }],
    deps: { db: e.t.db, redis: e.redis, now: () => new Date(now), router: scripted.router, push, connect: loadConnectSettings({ PERSONAL_DATA_PROVIDERS: 'anthropic' }), queues: e.queues, get vault() { return vault; } },
  };
});
afterAll(() => e.close());
beforeEach(async () => {
  computer = new Computers();
  vault = new FakeSecretVault();
  busy = false;
  fetcher.page(URL, '<form><input type="password"></form>');
  await e.queues.computer.obliterate({ force: true });
});

async function user(o: { login?: boolean; access?: boolean } = {}) {
  const userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: keys.keyId, signPk: keys.signPk.toString('base64url'), logPk: keys.logPk.toString('base64url'), accessUntil: new Date(now + 30 * 24 * HOUR) });
  if (o.access === false) vault.off.add(userId);
  let itemId = '';
  if (o.login !== false) {
    const record = fakeRecord({ id: `fake-record-${randomBytes(4).toString('hex')}`, userId, keyId: keys.keyId });
    const bind = signed(keys, '', itemBindBytes({ userId, recordIds: [record.id], sites: ['shop.example'], allowPlain: false })).sig;
    const [item] = await e.t.db.insert(vaultItems).values({ userId, keyId: keys.keyId, kind: 'login', site: 'shop.example', username: 'fake-user', record, bind, updatedAt: new Date(now - HOUR) }).returning();
    itemId = item!.id;
    vault.put(userId, record.id, 'value', PASSWORD);
  }
  return { userId, itemId };
}
const updates = async (userId: string, id: string) =>
  (await e.t.db.select().from(events).where(and(eq(events.userId, userId), eq(events.type, 'schedule.updated')))).filter((ev) => (ev.payload as { scheduleId: string }).scheduleId === id).length;
const released = () => vault.calls.filter((c) => c.method === 'release').length;
const make = (userId: string, title = '내 값') =>
  createAutomation(e.t.db, e.redis, { userId, title, instruction: '바뀌면 알려 줘', trigger: { type: 'web', url: URL, watch: 'text', about: '값' } satisfies WebTrigger, action: 'notify', options: { repeat: 'every', ringAtNight: false } }, new Date(now));
const row = async (id: string) => (await e.t.db.select().from(automations).where(eq(automations.id, id)))[0]!;
const said = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => m.body as { text: string; automationId?: string; automationCard?: string });
const blocks = (userId: string) => e.t.db.select().from(loginBlocks).where(eq(loginBlocks.userId, userId));
const watch = (userId: string, automationId: string) =>
  runWatchJob(features, { computer, seat: scheduleSeat(e.redis, e.prefix), lock: computerUserLock(e.redis, e.prefix), userBusy: async () => busy, job: { automationId, userId } });
/** 다음 차례로 당겨 확인한다: 글만 받는 job 이 컴퓨터로 넘기고, 그 job 을 돌린다. */
async function round(userId: string, id: string, ms = 3 * HOUR + 600_000) {
  now += ms;
  await sweepAutomations(features.deps, { enabled: true, watchers: [watcher] });
  for (const job of await e.queues.automations.getJobs(['waiting', 'delayed'])) {
    await job.remove();
    await runJob(features, job.data);
  }
  await watch(userId, id);
}

describe('작업 컴퓨터로 지켜보기', () => {
  it('개발용으로 허용한 가짜 가게만 http 로 연다', () => {
    const env = { DEV_FETCH_ALLOW: '1', FETCH_ALLOW_HOSTS: 'shop.example:8091' };
    expect(opened('https://shop.example:8091/a?b=1', env)).toBe('http://shop.example:8091/a?b=1');
    for (const [url, over] of [
      ['https://shop.example/a', {}],
      ['https://shop.example:8091/a', { DEV_FETCH_ALLOW: '' }],
    ] as const) {
      expect(opened(url, { ...env, ...over })).toBe(url);
    }
  });

  it('글만 받아 볼 수 없으면 computer 큐로 넘기고, 다시 로그인해 읽은 뒤 컴퓨터를 내린다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    now += 60_000;
    await runJob(features, { kind: 'web', userId, automationId: a.id });
    const jobs = await e.queues.computer.getJobs(['prioritized']);
    expect(jobs.map((j) => [j.id, j.data])).toContainEqual([`watch-${a.id}`, { taskId: a.id, userId, kind: 'watch' }]);
    expect(computer.opened).toEqual([]);

    const before = await updates(userId, a.id);
    await watch(userId, a.id);
    // 첫 확인이 끝났다는 사건 하나. 그때 다음 확인은 벌써 세 시간 뒤다.
    expect(await updates(userId, a.id)).toBe(before + 1);
    expect(await row(a.id)).toMatchObject({ state: 'on', method: 'computer', leaseUntil: null, nextCheckAt: new Date(now + 3 * HOUR) });
    expect([computer.opened, computer.closed, computer.site.submits]).toEqual([[a.id], [a.id], 1]);
    expect(await blocks(userId)).toEqual([]);
    // 첫 확인의 말풍선 하나가 읽은 값과 컴퓨터의 주기를 함께 말한다.
    expect(await said(userId)).toEqual([{ text: '자동화 「내 값」\nmy\n지금 글 「a」, 작업 컴퓨터로 봐야 해서 3시간마다 확인해요', automationId: a.id, external: true }]);

    await round(userId, a.id);
    expect(await updates(userId, a.id)).toBe(before + 1);

    computer.site.value = 'b';
    await round(userId, a.id);
    expect((await said(userId)).at(-1)!.text).toContain('「b」');
    expect(JSON.stringify([await said(userId), scripted.seen])).not.toContain(PASSWORD);
  });

  it('컴퓨터의 첫 확인이 실패하면 3시간이 아니라 1분 뒤 다시 본다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    computer.site.value = '';
    await round(userId, a.id, 60_000);
    expect(await row(a.id)).toMatchObject({ state: 'on', baselineAt: null, nextCheckAt: new Date(now + 60_000) });
  });

  it('robots.txt 가 막은 곳도 첫 확인에서 로그인 화면을 만나면 저장 로그인으로 본다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    fetcher.page('https://shop.example/robots.txt', 'User-agent: *\nDisallow: /', 'text/plain');
    try {
      await round(userId, a.id);
      await round(userId, a.id);
    } finally {
      fetcher.pages.delete('https://shop.example/robots.txt');
    }
    expect(await row(a.id)).toMatchObject({ state: 'on', pausedReason: null, method: 'computer' });
    expect(computer.opened).toHaveLength(2);
  });

  it('뽑기 한도로 쉬는 시각이 3시간보다 뒤면 그때까지 쉰다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    await round(userId, a.id);
    // 시각을 서울의 09:00 으로 당긴다: 자정까지 15시간이 남는다.
    now = Math.ceil(now / (24 * HOUR)) * 24 * HOUR;
    await e.t.db.insert(automationUsage).values({ userId, kind: 'extract', day: new Date(now).toISOString().slice(0, 10), count: 10_000 }).onConflictDoUpdate({ target: [automationUsage.userId, automationUsage.automationId, automationUsage.day, automationUsage.kind], set: { count: 10_000 } });
    computer.site.value = 'b';
    computer.site.loggedIn = true;
    await round(userId, a.id, 0);
    expect((await row(a.id)).nextCheckAt).toEqual(new Date(now + 15 * HOUR));
  });

  it('아이디를 먼저 묻는 화면도 로그인한다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    computer.site.form = 'username';
    await watch(userId, a.id);
    expect([computer.site.loggedIn, (await row(a.id)).state]).toEqual([true, 'on']);
  });

  it.each([
    ['비밀번호가 거절되면', { after: 'refuse' as const }, 'login', 1],
    ['넣은 뒤 인증번호를 물으면', { after: 'code' as const }, 'code', 1],
    ['캡차가 있으면 아무것도 넣지 않고', { form: 'challenge' as const }, 'code', 0],
    ['로그인 화면이 다른 도메인이면 넣지 않고', { loginAt: 'https://evil.test/login' }, 'login', 0],
  ])('%s 멈추고 로그인 카드를 올린다', async (_, over, reason, submits) => {
    const { userId } = await user();
    const a = await make(userId);
    Object.assign(computer.site, over);
    await watch(userId, a.id);
    expect(await row(a.id)).toMatchObject({ state: 'paused', pausedReason: reason });
    expect([computer.site.submits, computer.screen.filled.length, computer.closed]).toEqual([submits, submits, [a.id]]);
    const card = (await said(userId)).at(-1)!;
    expect([card.automationId, card.automationCard]).toEqual([a.id, 'login']);
    expect(card.text).toContain('다시 켜 줘');
  });

  it('한 번 실패하면 같은 사이트를 보는 다른 지켜보기도 다시 넣지 않고, 다시 켜야 한 번 더 한다', async () => {
    const { userId } = await user();
    const first = await make(userId, '하나');
    computer.site.after = 'refuse';
    await watch(userId, first.id);
    const second = await make(userId, '둘');
    await watch(userId, second.id);
    expect(await row(second.id)).toMatchObject({ state: 'paused' });
    expect([computer.site.submits, released()]).toEqual([1, 1]);

    await updateAutomation(e.t.db, e.redis, { userId, id: first.id, state: 'on' }, new Date(now));
    expect(await blocks(userId)).toEqual([]);
    computer.site.after = 'in';
    await watch(userId, first.id);
    expect([computer.site.submits, (await row(first.id)).state]).toEqual([2, 'on']);
  });

  it('값을 넣다가 죽어도 다음 차례에 다시 넣지 않는다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    computer.site.after = 'die';
    await watch(userId, a.id);
    expect(computer.closed).toEqual([a.id]);
    expect(await blocks(userId)).toHaveLength(1);
    await watch(userId, a.id);
    expect([computer.site.submits, (await row(a.id)).pausedReason]).toEqual([1, 'login']);
  });

  it('접근이 만료되면 컴퓨터를 올리지 않고 아무것도 풀지 않은 채 기다린다', async () => {
    const { userId } = await user({ access: false });
    const a = await make(userId);
    await watch(userId, a.id);
    expect(await row(a.id)).toMatchObject({ state: 'on', waiting: 'access', baselineAt: null });
    expect([computer.opened, released()]).toEqual([[], 0]);
    vault.off.delete(userId);
    await watch(userId, a.id);
    expect(await row(a.id)).toMatchObject({ waiting: null });
    expect(computer.site.loggedIn).toBe(true);
  });

  it('사용자의 일이 줄에 서 있거나 칸이 없거나 그 사용자가 컴퓨터를 쓰는 중이면 기다리지 않고 버린다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    busy = true;
    await watch(userId, a.id);
    busy = false;
    computer.full = true;
    await watch(userId, a.id);
    computer.full = false;
    await computerUserLock(e.redis, e.prefix).run(userId, () => watch(userId, a.id));
    expect([computer.opened, computer.site.submits, (await row(a.id)).leaseUntil]).toEqual([[], 0, null]);
    expect(await scheduleSeat(e.redis, e.prefix).holder()).toBeNull();
    expect(await e.t.db.select().from(automationUsage).where(and(eq(automationUsage.userId, userId), eq(automationUsage.kind, 'computer')))).toEqual([]);
  });

  it('하루 몫을 다 쓰면 올리지 않고, 사람마다 컴퓨터로 보는 것은 하나다', async () => {
    const { userId } = await user();
    await e.t.db.update(users).set({ timezone: 'UTC' }).where(eq(users.id, userId));
    const a = await make(userId, '하나');
    await watch(userId, a.id);
    await e.t.db.update(automationUsage).set({ count: WATCH_RUNS_PER_DAY }).where(and(eq(automationUsage.userId, userId), eq(automationUsage.kind, 'computer')));
    await watch(userId, a.id);
    expect(computer.opened).toEqual([a.id]);

    const b = await make(userId, '둘');
    await watch(userId, b.id);
    expect(await row(b.id)).toMatchObject({ state: 'paused', pausedReason: 'computer_limit' });
    expect(computer.opened).toEqual([a.id]);
  });

  it('확인하는 동안의 컴퓨터는 고아 정리가 지우지 않고, 임대가 끝나면 지운다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    const removed: string[] = [];
    const launcher = { list: async () => ({ containers: [{ taskId: a.id }], networks: [] }), delete: async (id: string) => void removed.push(id) };
    await e.t.db.update(automations).set({ leaseUntil: new Date(now + HOUR) }).where(eq(automations.id, a.id));
    await sweepOrphanComputers({ db: e.t.db, launcher: launcher as never, now: () => new Date(now) });
    expect(removed).toEqual([]);
    await sweepOrphanComputers({ db: e.t.db, launcher: launcher as never, now: () => new Date(now + 2 * HOUR) });
    expect(removed).toEqual([a.id]);
  });

  it('사용량이 소진이면 로그인 작업을 만들지 않고 언제 다시 되는지 알린다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    computer.site.after = 'refuse';
    await watch(userId, a.id);
    await chargeUsage(e.t.db, e.redis, userId, loadUsageSettings(process.env).dailyUnits, new Date(now));
    await runJob(features, { kind: 'login', userId, automationId: a.id });
    await runJob(features, { kind: 'login', userId, automationId: a.id });
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, userId))).toEqual([]);
    expect((await said(userId)).filter((m) => m.text.startsWith('오늘 한도를 다 썼어요.'))).toHaveLength(1);
  });

  it('로그인 작업이 그 사이트의 로그인 상태를 남기면 다시 확인한다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    computer.site.after = 'refuse';
    await watch(userId, a.id);
    await runJob(features, { kind: 'login', userId, automationId: a.id });
    await runJob(features, { kind: 'login', userId, automationId: a.id });
    const made = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect(made).toHaveLength(1);
    expect(JSON.stringify(made[0]!.handoff)).toContain(`${URL} 에 로그인해 줘`);

    const deps = { db: e.t.db, redis: e.redis, now: () => new Date(now) };
    await resumeAfterLogin(deps, { userId, taskId: made[0]!.id, domain: 'other.example' });
    expect((await row(a.id)).state).toBe('paused');
    await resumeAfterLogin(deps, { userId, taskId: made[0]!.id, domain: 'shop.example' });
    expect(await row(a.id)).toMatchObject({ state: 'on', pausedReason: null, baselineAt: null, nextCheckAt: new Date(now) });
    expect(await blocks(userId)).toEqual([]);
  });

  it('지켜보기 확인이 도는 동안 밖에서 부른 확인은 도는 컴퓨터를 건드리지 않고 computer 큐로 넘긴다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    const held = computer.hold();
    const running = watch(userId, a.id);
    await held.entered;
    await runJob(features, { kind: 'web', userId, automationId: a.id });
    expect([computer.cleanups, computer.opened]).toEqual([1, [a.id]]);
    held.release();
    await running;
  });

  it('확인이 도는 동안 당기거나 다시 켜도 겹쳐 돌지 않고, 끝난 뒤에 돈다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    const claimed = async () => {
      await sweepAutomations(features.deps, { enabled: true, watchers: [watcher] });
      const jobs = await e.queues.automations.getJobs(['waiting', 'delayed']);
      await e.queues.automations.obliterate({ force: true });
      return jobs.filter((j) => j.data.kind === 'web' && j.data.automationId === a.id).length;
    };
    for (const pull of [
      () => pullAutomation(e.t.db, userId, a.id, new Date(now)),
      async () => {
        await updateAutomation(e.t.db, e.redis, { userId, id: a.id, state: 'paused' }, new Date(now));
        await updateAutomation(e.t.db, e.redis, { userId, id: a.id, state: 'on' }, new Date(now));
      },
    ]) {
      const held = computer.hold();
      const running = watch(userId, a.id);
      await held.entered;
      now += 1_000;
      await pull();
      expect(await claimed()).toBe(0);
      held.release();
      await running;
      expect(await row(a.id)).toMatchObject({ leaseUntil: null, nextCheckAt: new Date(now) });
      expect(await claimed()).toBe(1);
      // 당겨 잡은 job 은 버렸다: 임대를 비우고 다음 차례를 만든다.
      await e.t.db.update(automations).set({ leaseUntil: null }).where(eq(automations.id, a.id));
    }
  });

  it('computer 큐가 넘긴 확인을 곧바로 집어도 버리지 않는다', async () => {
    const { userId } = await user();
    const a = await make(userId);
    now += 60_000;
    await sweepAutomations(features.deps, { enabled: true, watchers: [watcher] });
    await e.queues.automations.obliterate({ force: true });
    const spy = vi.spyOn(e.queues.computerQueue, 'enqueueWatch').mockImplementationOnce(() => watch(userId, a.id));
    await runJob(features, { kind: 'web', userId, automationId: a.id });
    spy.mockRestore();
    expect(computer.opened).toEqual([a.id]);
  });
});
