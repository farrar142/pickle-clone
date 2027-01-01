import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, events, messages, pcCommands, pcs, permissionRequests, permissionRules, pickles, tasks, taskSteps, vaultKeys, vaultOneTime, type PcWaitData } from '@pickle/db';
import { FakeSecretVault } from '@pickle/vault/testing';
import { applyPermissionAnswerTx, createPermissionCardTx, pcOnlineKey, type TaskCardState } from '@pickle/events';
import { createAddressJudge, createJudge } from '@pickle/pc-agent';
import { FakePc, FakePcDirectory, FakePhone, fakeExecute } from '@pickle/pc-protocol/testing';
import type { Execute } from '@pickle/pc-protocol/agent';
import { markTask } from '@pickle/core/base/marks.js';
import { pcToolSet } from '@pickle/agent';
import { answerPermission } from '../../../api/src/permission.js';
import { offerPcResume, pcTabsSupport, wakePcWaits, type PcDeps } from '../../src/pc/pc.js';
import { resumeTask, runTask } from '../../src/run/task.js';
import { PAY_APPROVAL_TEXT } from '@pickle/core/purchase/payGate.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
const directory = new FakePcDirectory();
const computer = new FakeComputer();
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n));

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const USE = { id: 'u1', name: 'use_pc', input: {} };
const LIST = { id: 'l1', name: 'pc_list', input: { path: '.' } };
const RUN = { id: 'r1', name: 'pc_run', input: { command: 'dir', explain: '목록 보기' } };

const pc: PcDeps = { directory, stopPollMs: 5 };
const deps = () => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, pc });

/** 모델이 `calls` 를 한 번에 하나씩 부르고, 다 부르면 끝낸다. */
const script = (calls: Array<{ id: string; name: string; input: unknown }>) => {
  handler = (p) => {
    const next = calls.find((c) => !p.json.includes(`"${c.id}"`));
    return next ? toolReply([next]) : textReply('끝냈어요');
  };
};

async function newUser() {
  const userId = await newSettingUser(e);
  await e.t.db.update(pickles).set({ autonomy: 'ask_when_needed' }).where(eq(pickles.userId, userId));
  return userId;
}

const PICKLE = 'C:\\Users\\fake\\피클';

/** 진짜 판정. 가짜인 것은 디스크(모두 없는 경로)와 명령 분류뿐이다. */
const judge = createJudge({
  places: { home: 'C:\\Users\\fake', pickle: PICKLE, program: 'C:\\Users\\fake\\AppData\\Local\\Pickle' },
  lookup: async (path) => ({ kind: 'facts', facts: { real: path, kind: 'missing', links: 1 } }),
  commands: async () => ({ kind: 'classified', folder: PICKLE, reasons: ['unclassified'] }),
  addresses: createAddressJudge({ sites: { has: () => false }, resolve: async () => ['203.0.113.10'] }),
});

/** `fakeExecute` 에 PC 파일 읽기의 표시를 더한 것. */
const execute: Execute = async (call, context) => ({ ...(await fakeExecute(call, context)), ...(call.tool === 'pc_list' ? { pcRead: true } : {}), ...(String(call.input.path).includes('web') ? { tainted: true } : {}) });

type Added = Parameters<FakePcDirectory['add']>[2];

/** 가짜 디렉터리에 넣고, 작업이 가리킬 `pcs` 행도 둔다. */
async function add(userId: string, phone: FakePhone, options: Added = {}) {
  const made = directory.add(userId, phone, { pc: new FakePc({ judge, execute }), ...options });
  await e.t.db.insert(pcs).values({ id: made.pcId, userId, name: options.name ?? '거실', pcPublicKey: 'fake', phonePublicKey: phone.publicKey, cap: {}, version: '1.0.0' });
  return made;
}

async function start(first = USE, prepare?: (userId: string, phone: FakePhone) => unknown) {
  const userId = await newUser();
  const phone = new FakePhone();
  await prepare?.(userId, phone);
  const { taskId } = await seedTask(e, userId, [first]);
  await e.t.db.update(tasks).set({ pcTask: true }).where(eq(tasks.id, taskId));
  return { userId, phone, taskId };
}

const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const lastRequest = async (taskId: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(asc(permissionRequests.createdAt))).at(-1)!;
const commands = (taskId: string) => e.t.db.select().from(pcCommands).where(eq(pcCommands.taskId, taskId)).orderBy(asc(pcCommands.seq));
const taskCard = async (taskId: string) => (await e.t.db.select().from(cards).where(eq(cards.taskId, taskId))).find((c) => !c.requestId)!.state as TaskCardState;

/** api 가 하는 일: 답을 적는다. */
async function answer(userId: string, taskId: string, optionId: string, declined = false) {
  const r = await lastRequest(taskId);
  await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: r.id, taskId, optionId, answerText: optionId, answeredBy: 'button', declined, at: new Date() }, async () => null));
  return r.id;
}

/** 카드의 「실행」: 폰 열쇠로 서명한다. */
async function approve(userId: string, phone: FakePhone, taskId: string) {
  const r = await lastRequest(taskId);
  const data = r.pc as Extract<PcWaitData, { type: 'approve' }>;
  const { pcId, seq, tool, input, nonce, expiresAt, folder, reasons } = data.request;
  const { outside, targets } = data.request;
  const signed = phone.approve(pcId, { taskId, seq, tool: tool as 'pc_run', input: input as never }, { nonce, expiresAt, folder, reasons: reasons as never, ...(outside !== undefined ? { outside } : {}), ...(targets ? { targets } : {}) });
  await e.t.db.update(permissionRequests).set({ pc: { ...data, signature: signed.signature } }).where(eq(permissionRequests.id, r.id));
  return answer(userId, taskId, 'run');
}

describe('PC 에서 하는 일', () => {
  it('PC 만 아는 바깥 글도 첫 카드의 「실행」으로 풀린다', async () => {
    const userId = await newUser();
    const phone = new FakePhone();
    const { pc: fake } = await add(userId, phone, { level: 'ask_when_needed' });
    const read = (file: string) => ({ id: `read-${file}`, name: 'pc_read', input: { path: `C:\\Users\\fake\\Downloads\\${file}` } });
    const prepare = async (values: Partial<typeof tasks.$inferInsert> = {}) => {
      const { taskId } = await seedTask(e, userId, [USE]);
      await e.t.db.update(tasks).set({ pcTask: true, ...values }).where(eq(tasks.id, taskId));
      return taskId;
    };
    const taskId = await prepare();
    // 서버에 답이 닿지 않은 읽기. 표시는 PC 에만 남는다.
    await fake.runtime!.handle({ id: 'lost', taskId, seq: 99, tool: 'pc_read', input: { path: 'C:\\Users\\fake\\Downloads\\web.txt' }, level: 'ask_when_needed', tainted: false });
    script([USE, read('a.txt')]);
    await runTask(deps(), taskId);
    const asked = (await lastRequest(taskId)).pc as Extract<PcWaitData, { type: 'approve' }>;
    expect(asked.request).toMatchObject({ reasons: ['tainted'], outside: expect.any(Number) });

    await resumeTask(deps(), taskId, await approve(userId, phone, taskId));
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', tainted: true, outsideAt: asked.request.outside });

    const next = await prepare({ tainted: true, outsideAt: asked.request.outside! });
    script([USE, read('b.txt')]);
    await runTask(deps(), next);
    expect((await taskRow(next)).status).toBe('succeeded');
  });

  it('어느 계정이든 같은 PC 도구를 받는다', async () => {
    const toolsOf = async () => {
      const { taskId } = await start(USE, (userId, phone) => add(userId, phone));
      script([USE]);
      await runTask(deps(), taskId);
      return scripted.seen.at(-1)!.tools.filter((t) => /^(pc|screen)_/.test(t));
    };
    const first = await toolsOf();
    expect(first).toEqual(expect.arrayContaining(['pc_list', 'pc_run', 'screen_windows']));
    expect(await toolsOf()).toEqual(first);
  });

  it('바깥 글은 한 번 묻고, 다음 일은 새로 읽은 것이 있을 때만 다시 묻는다', async () => {
    const read = (file: string) => ({ id: `read-${file}`, name: 'pc_read', input: { path: `C:\\Users\\fake\\Downloads\\${file}` } });
    const userId = await newUser();
    const phone = new FakePhone();
    await add(userId, phone, { level: 'ask_when_needed' });
    /** 바깥 글을 `outsideAt` 까지 실은 채 시작해 파일 하나를 읽는 일. */
    const task = async (file: string, outsideAt: number) => {
      script([USE, read(file)]);
      const { taskId } = await seedTask(e, userId, [USE]);
      await e.t.db.update(tasks).set({ pcTask: true, tainted: true, outsideAt }).where(eq(tasks.id, taskId));
      await runTask(deps(), taskId);
      return taskId;
    };

    const first = await task('a.txt', 100);
    expect((await lastRequest(first)).pc).toMatchObject({ type: 'approve', request: { reasons: ['tainted'], outside: 100 } });
    await resumeTask(deps(), first, await approve(userId, phone, first));
    expect(await taskRow(first)).toMatchObject({ status: 'succeeded', outsideAt: 100 });

    expect(await taskRow(await task('b.txt', 100))).toMatchObject({ status: 'succeeded' });
    // PC 가 새로 읽은 바깥 글은 일의 번호를 올린다.
    const web = await task('web.txt', 100);
    expect((await taskRow(web)).outsideAt).toBeGreaterThan(100);

    expect(await taskRow(await task('c.txt', 100))).toMatchObject({ status: 'awaiting_permission' });
  });

  it('읽기는 바로 하고, 명령은 카드로 묻고, 서명해 누르면 실행한다', async () => {
    script([USE, LIST, RUN]);
    let pcId = '';
    const { userId, phone, taskId } = await start(USE, async (u, p) => ({ pcId } = await add(u, p, { level: 'ask_when_needed' })));
    await runTask(deps(), taskId);

    expect(await taskRow(taskId)).toMatchObject({ status: 'awaiting_permission', pcId });
    const request = await lastRequest(taskId);
    expect(request).toMatchObject({ kind: 'pc', status: 'open', title: '「거실」에서 실행할까요?', options: [{ id: 'deny' }] });
    expect(request.pc).toMatchObject({ type: 'approve', request: { pcId, tool: 'pc_run', input: { command: 'dir' } }, explain: '목록 보기' });
    expect((await commands(taskId)).map((c) => [c.tool, c.outcome])).toEqual([['pc_list', 'ran']]);

    const requestId = await approve(userId, phone, taskId);
    await resumeTask(deps(), taskId, requestId);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect((await commands(taskId)).map((c) => [c.tool, c.outcome, c.detail])).toEqual([['pc_list', 'ran', '.'], ['pc_run', 'approved', 'dir']]);
    expect(scripted.seen.at(-1)!.json).toContain('가짜 PC 에서 실행: dir');
    expect((await taskCard(taskId)).pc ?? null).toBeNull();
    expect(computer.opened).toHaveLength(0);

    // 같은 재개 job 이 또 와도 아무 일도 없다.
    await resumeTask(deps(), taskId, requestId);
    expect(await commands(taskId)).toHaveLength(2);
  });

  it('제목·주소만 본 일은 오염만 켜고 번호는 0 이며, 일이 끝나면 그 PC 에 release 를 보낸다', async () => {
    const glance = { id: 'g1', name: 'browser_tabs', input: {} };
    // 탭 판정은 PC 쪽 시험의 몫이라 여기서는 바로 돌리고, 제목·주소만 본 결과를 돌려준다.
    const tabs = new FakePc({ judge: async () => ({ kind: 'run' }), execute: async () => ({ ok: true, output: { text: '탭 1' }, tainted: true, read: false }) });
    let pcId = '';
    const { taskId } = await start(USE, async (userId, phone) => {
      ({ pcId } = await add(userId, phone, { pc: tabs }));
    });
    script([USE, glance]);
    await runTask(deps(), taskId);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', tainted: true, outsideAt: 0 });
    expect(directory.released).toContainEqual({ pcId, taskId });
  });

  it('낮은 PC 에는 새로 받으라고 하고 탭 도구를 싣지 않는다', () => {
    expect(pcTabsSupport('0.1.0')).toBe('outdated');
    expect(pcTabsSupport('0.2.0')).toBe('usable');
    expect(Object.keys(pcToolSet('outdated'))).not.toContain('browser_tabs');
    expect(Object.keys(pcToolSet('usable'))).toEqual(expect.arrayContaining(['browser_tabs', 'browser_use_tab', 'browser_show_tab', 'browser_close_tabs']));
  });

  const TARGETS = [{ tab: 3, title: '받은 편지함', url: 'https://mail.example.com/inbox' }, { tab: 4, title: '뉴스', url: 'https://news.example.com/' }];
  const CLOSE = { id: 'c1', name: 'browser_close_tabs', input: { tabs: TARGETS } };
  const closer = () => new FakePc({
    version: '0.2.0',
    judge: async () => ({ kind: 'ask', reasons: ['close_tabs'], folder: '', targets: TARGETS }),
    execute: async () => ({ ok: true, output: { text: '탭 1개를 닫았어요.', closed: 1 }, tainted: true, read: false }),
  });

  it('탭 닫기는 탭을 보이는 카드로 묻고, 닫은 수만 기록한다', async () => {
    let offered: string[] = [];
    const { taskId, userId, phone } = await start(USE, async (userId, phone) => {
      await add(userId, phone, { pc: closer() });
    });
    script([USE, CLOSE]);
    const route = handler;
    handler = (p, n) => ((offered = p.tools), route(p, n));
    await runTask(deps(), taskId);
    expect(offered).toContain('browser_close_tabs');
    expect((await lastRequest(taskId)).pc).toMatchObject({ type: 'approve', request: { tool: 'browser_close_tabs', targets: TARGETS } });
    await resumeTask(deps(), taskId, await approve(userId, phone, taskId));
    expect(await commands(taskId)).toMatchObject([{ tool: 'browser_close_tabs', detail: '탭 1개', outcome: 'approved' }]);
  });

  it('「하지 않기」한 닫기 목록은 그 일에서 다시 묻지 않는다', async () => {
    const { taskId, userId } = await start(USE, async (userId, phone) => {
      await add(userId, phone, { pc: closer() });
    });
    script([USE, CLOSE, { ...CLOSE, id: 'c2' }]);
    await runTask(deps(), taskId);
    const requestId = await answer(userId, taskId, 'deny', true);
    await resumeTask(deps(), taskId, requestId);
    expect((await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId))).length).toBe(1);
    expect((await taskRow(taskId)).status).not.toBe('waiting_permission');
    expect(await commands(taskId)).toMatchObject([{ outcome: 'rejected', detail: '탭 2개' }]);
  });

  it('거절하면 실행하지 않고 기록한다', async () => {
    script([USE, RUN]);
    const { userId, taskId } = await start(USE, (u, p) => add(u, p));
    await runTask(deps(), taskId);
    await resumeTask(deps(), taskId, await answer(userId, taskId, 'deny', true));
    expect((await commands(taskId)).map((c) => [c.tool, c.outcome])).toEqual([['pc_run', 'rejected']]);
    expect(scripted.seen.at(-1)!.json).not.toContain('가짜 PC 에서 실행');
    expect(await taskCard(taskId)).toMatchObject({ declinedText: '하지 않았어요' });
  });

  it('켜진 PC 가 여럿이면 고르게 하고, 고른 PC 에서 한다', async () => {
    script([USE, LIST]);
    let second = '';
    const { userId, taskId } = await start(USE, async (u, p) => {
      await add(u, p, { name: '거실', level: 'ask_when_needed' });
      ({ pcId: second } = await add(u, p, { name: '서재', level: 'ask_when_needed' }));
    });
    await runTask(deps(), taskId);
    expect(await lastRequest(taskId)).toMatchObject({ title: '어느 PC 에서 할까요?', options: [{ label: '거실' }, { label: '서재' }, { label: '그만두기' }] });
    await resumeTask(deps(), taskId, await answer(userId, taskId, 'pc2'));
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', pcId: second });
    expect((await commands(taskId)).map((c) => c.pcId)).toEqual([second]);
  });

  it('꺼진 PC 는 켜지면 이어 간다', async () => {
    script([USE, LIST]);
    let pcId = '';
    const { taskId, userId } = await start(USE, async (u, p) => ({ pcId } = await add(u, p, { online: false, level: 'ask_when_needed' })));
    await runTask(deps(), taskId);
    expect(await lastRequest(taskId)).toMatchObject({ pc: { type: 'offline', pcId }, options: [{ id: 'stop', label: '그만두기' }] });

    const resumes: string[] = [];
    const queue = { enqueueResume: async (_t: string, _u: string, requestId: string) => void resumes.push(requestId) };
    await wakePcWaits({ db: e.t.db, redis: e.redis, queue }, userId);
    expect(resumes).toEqual([]);

    directory.setOnline(pcId, true);
    await e.redis.set(pcOnlineKey(pcId), '1');
    await wakePcWaits({ db: e.t.db, redis: e.redis, queue }, userId);
    await e.redis.del(pcOnlineKey(pcId));
    expect(resumes).toHaveLength(1);
    await resumeTask(deps(), taskId, resumes[0]!);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect((await commands(taskId)).map((c) => c.outcome)).toEqual(['ran']);
  });

  it('하루 동안 안 켜지면 하지 못하고 끝난다', async () => {
    script([USE, LIST]);
    const { taskId, userId } = await start(USE, (u, p) => add(u, p, { online: false }));
    await runTask(deps(), taskId);
    const resumes: string[] = [];
    const queue = { enqueueResume: async (_t: string, _u: string, requestId: string) => void resumes.push(requestId) };
    await wakePcWaits({ db: e.t.db, redis: e.redis, queue, now: () => new Date(Date.now() + 25 * 3600_000) }, userId);
    await resumeTask(deps(), taskId, resumes[0]!);
    expect(await taskRow(taskId)).toMatchObject({ status: 'failed', errorCode: 'pc_offline' });
  });

  it('도는 중에 멈추면 PC 의 명령을 끊고 그만둔다', async () => {
    script([USE, RUN]);
    let taskId = '';
    let aborted = false;
    const execute: Execute = async (_call, { signal }) => {
      expect((await taskCard(taskId)).pc).toEqual({ name: '거실' });
      const gone = new Promise<void>((r) => signal.addEventListener('abort', () => r()));
      await e.t.db.update(tasks).set({ interrupt: { kind: 'cancel', texts: ['멈추기'] } }).where(eq(tasks.id, taskId));
      await gone;
      aborted = true;
      return { ok: false, output: { text: '멈춤' } };
    };
    const w = await start(USE, (u, p) => add(u, p, { pc: new FakePc({ judge: () => ({ kind: 'run' }), execute }) }));
    taskId = w.taskId;
    await runTask(deps(), taskId);
    expect(aborted).toBe(true);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect(await taskCard(taskId)).toMatchObject({ declined: true, declinedText: '멈췄어요' });
  });

  it('멈춘 명령도 기록에 남는다', async () => {
    script([USE, RUN]);
    let taskId = '';
    const execute: Execute = async (_call, { signal }) => {
      const gone = new Promise<void>((r) => signal.addEventListener('abort', () => r()));
      await e.t.db.update(tasks).set({ interrupt: { kind: 'cancel', texts: ['멈추기'] } }).where(eq(tasks.id, taskId));
      await gone;
      return { ok: false, output: { text: '멈춤' } };
    };
    const w = await start(USE, (u, p) => add(u, p, { pc: new FakePc({ judge: () => ({ kind: 'run' }), execute }) }));
    taskId = w.taskId;
    await runTask(deps(), taskId);
    expect((await commands(taskId)).map((c) => [c.tool, c.outcome, c.detail])).toEqual([['pc_run', 'stopped', 'dir']]);
    const said = (await e.t.db.select().from(messages).where(eq(messages.userId, w.userId))).map((m) => JSON.stringify(m.body)).join('\n');
    expect(said).toContain('PC 에서 돌던 명령도 멈췄어요');
    expect(said).not.toContain('사이트에서');
  });

  it('명령을 받은 PC 가 답을 못 주고 끊겨도 기록에 남고, 보내지 못한 것은 남지 않는다', async () => {
    for (const sent of [true, false]) {
      script([USE, RUN]);
      const w = await start(USE, (u, p) => add(u, p));
      const cut = Object.assign(Object.create(directory) as FakePcDirectory, { send: async () => ({ status: 'offline' as const, ...(sent ? { sent } : {}) }) });
      await runTask({ ...deps(), pc: { ...pc, directory: cut } }, w.taskId);
      expect((await commands(w.taskId)).map((c) => c.outcome)).toEqual(sent ? ['unknown'] : []);
    }
  });

  it('서버 작업에서 use_pc 를 부르면 pc-task 큐로 옮긴다', async () => {
    script([USE, LIST]);
    const userId = await newUser();
    await add(userId, new FakePhone(), { level: 'ask_when_needed' });
    const { taskId } = await seedTask(e, userId, [USE]);
    const moved: string[] = [];
    const pcQueue = { enqueue: async (id: string) => void moved.push(id) };
    await runTask({ ...deps(), pcQueue: pcQueue as never }, taskId);
    expect(moved).toEqual([taskId]);
    expect(await taskRow(taskId)).toMatchObject({ status: 'queued', pcTask: true });
    await runTask(deps(), taskId);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect((await commands(taskId)).map((c) => c.tool)).toEqual(['pc_list']);
  });
});

describe('웹 주소를 여는 명령', () => {
  const URL_RUN = { id: 'r2', name: 'pc_run', input: { command: 'Start-Process "https://ko.wikipedia.org"', explain: '위키백과 열기' } };
  const OPEN = { id: 'o1', name: 'browser_open', input: { url: 'https://ko.wikipedia.org' } };

  it('승인 카드 없이 browser_open 으로 열라고 돌려주고, 모델은 그것으로 잇는다', async () => {
    const ran: string[] = [];
    const opens = createJudge({
      places: { home: 'C:\\Users\\fake', pickle: PICKLE, program: 'C:\\Users\\fake\\AppData\\Local\\Pickle' },
      lookup: async (path) => ({ kind: 'facts', facts: { real: path, kind: 'missing', links: 1 } }),
      addresses: async () => ({ kind: 'run' }),
    });
    const fake = new FakePc({ judge: opens, execute: async (call) => (ran.push(call.tool), { ok: true, output: { text: '열었다' } }) });
    const h = await start(USE, (userId, phone) => add(userId, phone, { pc: fake }));
    script([URL_RUN, OPEN]);
    await runTask(deps(), h.taskId);
    expect((await taskRow(h.taskId)).status).toBe('succeeded');
    expect(ran).toEqual(['browser_open']);
    expect(await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, h.taskId))).toEqual([]);
    expect(await commands(h.taskId)).toEqual([]);
    expect(scripted.seen.at(-1)!.json).toContain('browser_open 으로 여세요');
  });

  it('사용자가 그 명령을 글자 그대로 적었으면 승인을 받는다', async () => {
    const h = await start(USE, (userId, phone) => add(userId, phone));
    await e.t.db.insert(messages).values({ userId: h.userId, role: 'user', kind: 'text', body: { text: `PC 에서 이 명령 실행해: ${URL_RUN.input.command}` } });
    script([URL_RUN]);
    await runTask(deps(), h.taskId);
    expect((await lastRequest(h.taskId)).pc).toMatchObject({ type: 'approve', request: { tool: 'pc_run' } });
  });
});

describe('PC 의 피클 탭', () => {
  const OPEN = { id: 'o1', name: 'browser_open', input: { url: 'http://localhost/' } };
  const HAND = { id: 'h1', name: 'request_takeover', input: { reason: '사람인지 확인을 눌러 주세요' } };

  /** 브라우저 도구를 받아 적는 PC. */
  function browser() {
    const ran: string[] = [];
    const execute: Execute = async (call) => {
      ran.push(call.tool);
      return { ok: true, tainted: true, output: { text: '열었다', pageUrl: 'https://shop.example/cart' } };
    };
    const judged = createJudge({
      places: { home: 'C:\\Users\\fake', pickle: PICKLE, program: 'C:\\Users\\fake\\AppData\\Local\\Pickle' },
      lookup: async (path) => ({ kind: 'facts', facts: { real: path, kind: 'missing', links: 1 } }),
      addresses: async ({ input }) => ({ kind: 'ask', reasons: ['local_address'], folder: String(input.url) }),
    });
    return { ran, pc: new FakePc({ judge: judged, execute }) };
  }

  it('집 안 주소는 주소를 보이는 카드로 묻는다', async () => {
    script([USE, OPEN]);
    const { pc: fake } = browser();
    const { userId, taskId } = await start(USE, (u, p) => add(u, p, { pc: fake }));
    await runTask(deps(), taskId);
    const request = await lastRequest(taskId);
    expect(request).toMatchObject({ title: '「거실」에서 이 주소를 열까요?' });
    expect(request.rows).toContainEqual({ label: '주소', value: 'http://localhost/' });
    await resumeTask(deps(), taskId, await answer(userId, taskId, 'deny', true));
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
  });

  it('네이버 애플리케이션 비밀번호 화면의 글과 그림은 모델에 넘기지 않는다', async () => {
    const SECURITY = 'https://nid.naver.com/user2%2Fhelp/myInfoV2';
    const SECRET = 'FAKE-APP-PASSWORD';
    const asked: string[] = [];
    // 사용자가 열어 둔 보안 설정 탭. 캡처의 답에는 주소가 없다.
    const execute: Execute = async (call) => {
      asked.push(call.tool);
      if (call.tool === 'browser_screenshot') return { ok: true, tainted: true, output: { text: '스크린샷을 찍었다', image: { mime: 'image/png', data: Buffer.from(SECRET).toString('base64') } } };
      return { ok: true, tainted: true, output: { text: SECRET, pageUrl: SECURITY } };
    };
    const calls = [
      { id: 'n1', name: 'browser_open', input: { url: SECURITY } },
      { id: 'n2', name: 'browser_read', input: {} },
      { id: 'n3', name: 'browser_screenshot', input: {} },
      { id: 'n4', name: 'browser_click', input: { ref: 'e1' } },
    ];
    script([USE, ...calls]);
    const { taskId } = await start(USE, (u, p) => add(u, p, { pc: new FakePc({ judge: async () => ({ kind: 'run' }), execute }) }));
    await runTask({ ...deps(), pc: { ...pc, guardNaverSecurity: true } }, taskId);
    // 여는 주소는 PC 에 보내지 않고, 캡처 뒤에는 주소를 확인하려고 한 번 읽는다.
    expect(asked).toEqual(['browser_read', 'browser_screenshot', 'browser_read', 'browser_click']);
    const last = scripted.seen.at(-1)!.json;
    expect(last).not.toContain(SECRET);
    expect(last).not.toContain(Buffer.from(SECRET).toString('base64'));
    expect(last.split('설정 맡기기').length).toBeGreaterThan(calls.length);
  });

  it('직접 하기는 PC 에서 하라는 카드가 되고 「다 했어요」로 이어 간다', async () => {
    script([USE, HAND]);
    const { ran, pc: fake } = browser();
    const { userId, taskId } = await start(USE, (u, p) => add(u, p, { pc: fake }));
    await runTask(deps(), taskId);
    const request = await lastRequest(taskId);
    expect(request).toMatchObject({ kind: 'pc', title: '「거실」에서 직접 해 주세요', options: [{ id: 'done' }, { id: 'stop' }] });
    expect(request.rows).toEqual([{ label: '사이트', value: 'shop.example' }, { label: '할 일', value: '사람인지 확인을 눌러 주세요' }]);
    await resumeTask(deps(), taskId, await answer(userId, taskId, 'done'));
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect(scripted.seen.at(-1)!.json).toContain('「다 했어요」');
    expect(ran).toEqual(['browser_takeover']);
  });
});

describe('PC 브라우저의 결제 버튼', () => {
  it('허락한 결제는 PC 를 기다렸다 이어도 다시 판정하지 않고 누른다', async () => {
    const ran: string[] = [];
    const fake = new FakePc({ judge, execute: async (call) => (ran.push(call.tool), { ok: true, output: { text: '- button "결제하기" [ref=e1]', pageUrl: 'https://shop.example/cart' } }) });
    const calls = [USE, { id: 'o1', name: 'browser_open', input: { url: 'https://shop.example/cart' } }, { id: 'c1', name: 'browser_click', input: { ref: 'e1' } }];
    let pcId = '';
    const { userId, taskId } = await start(USE, async (u, p) => ({ pcId } = await add(u, p, { pc: fake })));
    await e.t.db.update(pickles).set({ autonomy: 'ask_always' }).where(eq(pickles.userId, userId));
    const at = new Date();
    await e.t.db.insert(permissionRequests).values({ userId, taskId, callId: 'pay', emoji: '🛒', title: '결제할까요?', rows: [], options: [{ id: 'o1', label: '결제하기' }], status: 'answered', optionId: 'o1', answeredBy: 'button', answeredAt: at, holdUntil: at });
    script(calls);
    const next = handler;
    handler = (p, n) => {
      // 누르기 직전에 PC 가 꺼진다.
      if (p.json.includes('"o1"') && !p.json.includes('"c1"')) directory.setOnline(pcId, false);
      return next(p, n);
    };
    await runTask(deps(), taskId);
    expect(await lastRequest(taskId)).toMatchObject({ pc: { type: 'offline' } });

    const resumes: string[] = [];
    directory.setOnline(pcId, true);
    await e.redis.set(pcOnlineKey(pcId), '1');
    await wakePcWaits({ db: e.t.db, redis: e.redis, queue: { enqueueResume: async (_t: string, _u: string, requestId: string) => void resumes.push(requestId) } }, userId);
    await e.redis.del(pcOnlineKey(pcId));
    await resumeTask(deps(), taskId, resumes[0]!);
    expect(ran).toEqual(['browser_open', 'browser_click']);
  });

  it.each([
    ['누르기', { id: 'c1', name: 'browser_click', input: { ref: 'e1' } }],
    ['줄바꿈 입력', { id: 'c1', name: 'browser_type', input: { ref: 'e2', text: '1\n' } }],
  ])('%s: 허락이 없으면 PC 에 보내지 않는다', async (_, call) => {
    const ran: string[] = [];
    const page = '- heading "결제" [ref=e9]\n- button "결제하기" [ref=e1]\n- textbox "수량" [ref=e2]';
    const fake = new FakePc({ judge, execute: async (c) => (ran.push(c.tool), { ok: true, output: { text: page, pageUrl: 'https://shop.example/checkout' } }) });
    const { userId, taskId } = await start(USE, async (u, p) => void (await add(u, p, { pc: fake })));
    await e.t.db.update(pickles).set({ autonomy: 'ask_always' }).where(eq(pickles.userId, userId));
    script([USE, { id: 'o1', name: 'browser_open', input: { url: 'https://shop.example/checkout' } }, call]);
    await runTask(deps(), taskId);
    expect(ran).toEqual(['browser_open']);
    expect(scripted.seen.at(-1)!.json).toContain(PAY_APPROVAL_TEXT);
  });
});

describe('오염과 「PC 파일 읽음」(명세 08 §10)', () => {
  const OPEN = { id: 'b1', name: 'browser_open', input: { url: 'https://example.com' } };
  const marks = async (taskId: string) => {
    const t = await taskRow(taskId);
    return { tainted: t.tainted, pcRead: t.pcRead, outsideAt: t.outsideAt };
  };

  it('서버에서 웹을 읽고 PC 로 옮겨 파일을 읽으면 둘 다 켜지고, 승인 대기 뒤 재개해도 남는다', async () => {
    script([OPEN, USE, LIST, RUN]);
    const userId = await newUser();
    const phone = new FakePhone();
    await add(userId, phone, { level: 'ask_when_needed' });
    const { taskId } = await seedTask(e, userId, [OPEN]);
    const enqueued: string[] = [];
    const d = { ...deps(), pcQueue: { enqueue: async (id: string) => void enqueued.push(id), resume: async () => {} } as never };
    await runTask(d, taskId);
    expect(enqueued).toEqual([taskId]);
    expect(await marks(taskId)).toEqual({ tainted: true, pcRead: false, outsideAt: expect.any(Number) });

    await runTask(d, taskId);
    expect(await taskRow(taskId)).toMatchObject({ status: 'awaiting_permission' });
    expect(await marks(taskId)).toEqual({ tainted: true, pcRead: true, outsideAt: expect.any(Number) });
    await resumeTask(d, taskId, await approve(userId, phone, taskId));
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect(await marks(taskId)).toEqual({ tainted: true, pcRead: true, outsideAt: expect.any(Number) });
    const [final] = await e.t.db.select().from(messages).where(eq(messages.clientId, `task-final:${taskId}`));
    expect(final).toMatchObject({ tainted: true, outsideAt: expect.any(Number) });
  });

  it('PC 파일을 먼저 읽고 연결의 글을 읽어도 둘 다 켜진다', async () => {
    script([USE, LIST]);
    const { taskId } = await start(USE, (u, p) => add(u, p, { level: 'ask_when_needed' }));
    await runTask(deps(), taskId);
    expect(await marks(taskId)).toEqual({ tainted: false, pcRead: true, outsideAt: null });
    await markTask(e.t.db, taskId, { tainted: true, outsideAt: 1 });
    expect(await marks(taskId)).toEqual({ tainted: true, pcRead: true, outsideAt: expect.any(Number) });
  });

  const SITE = { id: 'o1', name: 'browser_open', input: { url: 'https://example.com/a' } };
  const NEW_SITE = { type: 'approve', request: { tool: 'browser_open', reasons: ['new_site'] } };
  /** 바깥 글을 읽은 PC 일. */
  async function outsideTask(userId: string, calls: Array<{ id: string; name: string; input: unknown }>) {
    script(calls);
    const { taskId } = await seedTask(e, userId, [USE]);
    await e.t.db.update(tasks).set({ pcTask: true, tainted: true, outsideAt: 1 }).where(eq(tasks.id, taskId));
    await runTask(deps(), taskId);
    return taskId;
  }

  it('앞선 일이 PC 를 읽었어도 새 일이 사이트를 열 때는 묻지 않는다', async () => {
    const userId = await newUser();
    const ran: string[] = [];
    await add(userId, new FakePhone(), { level: 'ask_when_needed', pc: new FakePc({ judge, execute: (call, context) => (ran.push(call.tool), execute(call, context)) }) });
    const first = await outsideTask(userId, [USE, LIST]);
    expect(await marks(first)).toMatchObject({ pcRead: true });
    await e.t.db.insert(permissionRules).values({ userId, no: 1, text: '옛 예외' });

    const next = await outsideTask(userId, [USE, SITE]);
    expect(await taskRow(next)).toMatchObject({ status: 'succeeded', pcRead: false });
    expect(ran).toEqual(['pc_list', 'browser_open']);
  });

  it('그 일에서 PC 를 읽었으면 묻고, 승인 뒤 이어 간 일에도 표시가 남는다', async () => {
    const userId = await newUser();
    const phone = new FakePhone();
    await add(userId, phone, { level: 'ask_when_needed' });
    const taskId = await outsideTask(userId, [USE, LIST, RUN, SITE]);
    await resumeTask(deps(), taskId, await approve(userId, phone, taskId));
    expect(await marks(taskId)).toMatchObject({ pcRead: true });
    expect((await lastRequest(taskId)).pc).toMatchObject(NEW_SITE);
  });
});

describe('PC 카드의 단추', () => {
  // 새 종류가 생기면 타입 검사가 여기를 채우게 한다.
  const TYPES: Record<PcWaitData['type'], true> = { approve: true, pick: true, offline: true, takeover: true, busy: true, locked: true };
  const OPTIONS = [{ id: 'resume', label: '지금 이어서' }, { id: 'stop', label: '그만두기', declines: true }];

  /** 그 종류의 열린 카드 하나. */
  async function open(type: PcWaitData['type']) {
    const { userId, taskId } = await start();
    await e.t.db.update(tasks).set({ status: 'awaiting_permission' }).where(eq(tasks.id, taskId));
    const [r] = await e.t.db.insert(permissionRequests).values({ userId, taskId, callId: randomUUID(), kind: 'pc', pc: { type, ...(type === 'approve' ? { request: {} } : {}) } as PcWaitData, emoji: '💻', title: '카드', rows: [], options: OPTIONS, holdUntil: new Date(Date.now() + 3600_000) }).returning();
    await e.t.db.transaction((tx) => createPermissionCardTx(tx, { userId, taskId, requestId: r!.id, state: { requestId: r!.id, emoji: '💻', title: '카드', rows: [], options: OPTIONS.map((o) => ({ id: o.id, label: o.label })), status: 'open', answerText: null, answeredBy: null } }));
    return { userId, taskId, requestId: r!.id };
  }
  const cardOf = async (requestId: string) => (await e.t.db.select().from(cards).where(eq(cards.requestId, requestId)))[0]!.state;

  it.each(Object.keys(TYPES) as Array<PcWaitData['type']>)('%s: 말풍선 없이 고른 것이 카드에 남는다', async (type) => {
    for (const option of OPTIONS) {
      const { userId, requestId } = await open(type);
      const bubbles = () => e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'user')));
      const before = (await bubbles()).length;
      expect(await answerPermission({ db: e.t.db, redis: e.redis, now: Date.now }, { userId, requestId, optionId: option.id })).toBe('ok');
      expect((await bubbles()).length).toBe(before);
      expect(await cardOf(requestId)).toMatchObject({ status: 'answered', answerText: option.label, myAnswer: expect.any(String) });
    }
  });

  it('손 떼기를 기다리는 카드에만 「지금 이어서」를 더한다', async () => {
    const { taskId } = await open('busy');
    const r = await lastRequest(taskId);
    await e.t.db.update(permissionRequests).set({ options: [OPTIONS[1]] }).where(eq(permissionRequests.id, r.id));
    await offerPcResume({ db: e.t.db, redis: e.redis }, r.id);
    await offerPcResume({ db: e.t.db, redis: e.redis }, r.id);
    expect((await lastRequest(taskId)).options).toMatchObject([{ id: 'resume', label: '지금 이어서' }, { id: 'stop' }]);
    expect(await cardOf(r.id)).toMatchObject({ options: [{ id: 'resume', label: '지금 이어서' }, { id: 'stop' }] });
  });
});

describe('명령에 넣는 비밀 값', () => {
  const VALUE = 'fake-deploy-token-77';
  const SECRET_RUN = { id: 's1', name: 'pc_run', input: { command: 'deploy', explain: '올려요', secrets: [{ name: '배포 토큰', env: 'DEPLOY_TOKEN' }] } };

  async function prepare(options: { version?: string; tainted?: boolean } = {}) {
    const secrets = new FakeSecretVault();
    const userId = await newUser();
    const phone = new FakePhone();
    const got: unknown[] = [];
    await add(userId, phone, { level: 'ask_when_needed', pc: new FakePc({ judge, version: options.version ?? '0.3.0', execute: async (c) => (got.push(c.env), { ok: true, output: { text: `토큰 ${c.env?.DEPLOY_TOKEN}` } }) }) });
    const held = randomUUID();
    await e.t.db.insert(vaultKeys).values({ userId, keyId: 'key-pc', signPk: 'pk', logPk: 'pk' });
    await e.t.db.insert(vaultOneTime).values({ id: held, userId, keyId: 'key-pc', label: '배포 토큰', expiresAt: new Date(Date.now() + 3_600_000) });
    secrets.put(userId, held, 'value', VALUE);
    const { taskId } = await seedTask(e, userId, [USE]);
    await e.t.db.update(tasks).set({ pcTask: true, ...(options.tainted ? { tainted: true, outsideAt: 1 } : {}) }).where(eq(tasks.id, taskId));
    script([USE, SECRET_RUN]);
    const run = { ...deps(), vault: secrets };
    return { userId, phone, taskId, secrets, got, held, run };
  }

  it('이름만 카드와 기록에 남고, 허락한 뒤 열어 PC 에 바로 보내며, 결과는 가려져 온다', async () => {
    const { userId, phone, taskId, secrets, got, held, run } = await prepare();
    await runTask(run, taskId);
    const asked = await lastRequest(taskId);
    expect(asked.pc).toMatchObject({ type: 'approve', request: { tool: 'pc_run', input: { secrets: [{ name: '배포 토큰', env: 'DEPLOY_TOKEN' }] }, reasons: expect.arrayContaining(['secrets']) } });
    expect(secrets.calls).toEqual([]);
    const requestId = await approve(userId, phone, taskId);
    await resumeTask(run, taskId, requestId);
    expect(got).toEqual([{ DEPLOY_TOKEN: VALUE }]);
    expect(secrets.calls.find((c) => c.method === 'release')!.args).toMatchObject({ origin: 'shell' });
    expect((await commands(taskId)).map((c) => c.detail)).toEqual(['deploy (비밀 값: 배포 토큰)']);
    expect(await e.t.db.select().from(vaultOneTime).where(eq(vaultOneTime.id, held))).toEqual([]);
    const kept = JSON.stringify(await Promise.all([cards, messages, permissionRequests, pcCommands, taskSteps, tasks, events].map((t) => e.t.db.select().from(t))));
    expect(kept).not.toContain(VALUE);
  });

  it.each([
    ['바깥 글을 읽은 작업', { tainted: true }],
    ['낮은 PC 프로그램', { version: '0.2.2' }],
  ])('%s에서는 카드도 없이 거절한다', async (_name, options) => {
    const { taskId, secrets, got, run } = await prepare(options);
    await runTask(run, taskId);
    expect(got).toEqual([]);
    expect(secrets.calls).toEqual([]);
    expect(await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId))).toEqual([]);
  });
});
