/** 대기 종류마다 저장해 둔 체크포인트(허락 대기는 `taskGraph.test.ts`): 채널 값 전체를 읽고, 이어 간 뒤의 모델 입력·단계 순번·결과를 본다. */
import { randomBytes } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeComputerHost, FakeLiveStream, FakeTakeoverScreen, FakeVaultComputer } from '@pickle/computer/testing';
import { pcs, permissionRequests, pickles, taskSteps, tasks, vaultItems, vaultKeys, type PcWaitData } from '@pickle/db';
import { applyPermissionAnswerTx, closeTakeover, permissionChannel } from '@pickle/events';
import { createAddressJudge, createJudge } from '@pickle/pc-agent';
import { FakePc, FakePcDirectory, FakePhone, fakeExecute } from '@pickle/pc-protocol/testing';
import { itemBindBytes } from '@pickle/vault';
import { deviceKeys, fakeRecord, FakeSecretVault, signed } from '@pickle/vault/testing';
import { resumeTask, runTask, type TaskDeps } from '../src/task.js';
import { fixtureOf, loadFixture } from './checkpointFixtures.js';
import { FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply, type Prompt } from './computerHelpers.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';

/** 누가 봐도 가짜인 값. */
const VALUE = 'fake-password-not-real';
const keys = deviceKeys(randomBytes(32));

class Computer extends FakeComputer {
  screen = new FakeVaultComputer();
  takeover = new FakeTakeoverScreen();
  override async open(o: { taskId: string }) {
    return { ...(await super.open(o)), vault: this.screen, takeover: { endpoint: { host: 'computer', cdpPort: 1, apiPort: 2, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }, screen: this.takeover } };
  }
}

let e: Env;
const vault = new FakeSecretVault();
let handler: (p: Prompt) => unknown = () => textReply('끝냈어요');
const scripted = scriptedRouter((p) => handler(p), '💳 결제');

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const deps = (more: Partial<TaskDeps> = {}): TaskDeps => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new Computer(), ...more });
type Call = { id: string; name: string; input: Record<string, unknown> };
/** 모델이 `calls` 를 한 번에 하나씩 부르고, 다 부르면 끝낸다. */
const script = (calls: Call[]) => {
  handler = (p) => {
    const next = calls.find((c) => !p.json.includes(`"${c.id}"`));
    return next ? toolReply([next]) : textReply('끝냈어요');
  };
};

const rowOf = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const requestOf = async (taskId: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(asc(permissionRequests.createdAt))).at(-1)!;
const stepsOf = async (taskId: string) => (await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq))).map((s) => [s.seq, s.tool]);
async function graphTask(userId: string, first: Call[] = [SEARCH]) {
  const { taskId } = await seedTask(e, userId, first);
  await e.t.db.update(tasks).set({ engine: 'graph' }).where(eq(tasks.id, taskId));
  return taskId;
}

/** 저장해 둔 로그인 하나. */
async function userWithLogin() {
  const userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: keys.keyId, signPk: keys.signPk.toString('base64url'), logPk: keys.logPk.toString('base64url') });
  const record = fakeRecord({ id: `fake-record-${randomBytes(4).toString('hex')}`, userId, keyId: keys.keyId });
  const bind = signed(keys, '', itemBindBytes({ userId, recordIds: [record.id], sites: ['shop.example'], allowPlain: false })).sig;
  const [item] = await e.t.db.insert(vaultItems).values({ userId, keyId: keys.keyId, kind: 'login', site: 'shop.example', username: 'fake-user', record, bind }).returning({ id: vaultItems.id });
  vault.put(userId, record.id, 'value', VALUE);
  return { userId, fill: { id: 'f1', name: 'vault_fill', input: { refs: ['e2'], item: item!.id, field: 'password' } } };
}

/** api 가 입력 카드에 답할 때 하는 일. */
async function answerInput(requestId: string, result: string) {
  const [r] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, requestId));
  await e.t.db.update(permissionRequests).set({ status: 'answered', answeredBy: 'app', answeredAt: new Date(), vault: { ...(r!.vault as object), result } as never }).where(eq(permissionRequests.id, requestId));
  await e.redis.publish(permissionChannel(r!.taskId), 'x');
}

describe('값을 넣은 뒤 내렸다 잇기', () => {
  it.each(['loop', 'graph'])('%s 엔진: 새 컴퓨터에서도 화면은 가려지고 값은 저장에도 모델에게도 없다', async (engine) => {
    const { userId, fill } = await userWithLogin();
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    await e.t.db.update(tasks).set({ engine }).where(eq(tasks.id, taskId));
    script([fill, { id: 's1', name: 'request_secret', input: { label: '결제 비밀번호' } }]);
    const paused = { vault, vaultRetryMs: 0, permission: { maxHolding: 0 } };
    const first = new Computer();
    await runTask(deps({ ...paused, computer: first }), taskId);
    expect(first.screen.filled.map((f) => f.value)).toEqual([VALUE]);
    const request = await requestOf(taskId);
    const stored = (await e.t.db.execute(sql`select coalesce((select resume::text from tasks where id = ${taskId}), '') || coalesce((select string_agg(convert_from(blob, 'UTF8'), '') from checkpoint_blobs where thread_id = ${taskId}), '') as text`)) as unknown as { rows: Array<{ text: string }> };
    expect(stored.rows[0]!.text).toContain('shop.example');
    expect(stored.rows[0]!.text).not.toContain(VALUE);

    await answerInput(request.id, 'dismissed');
    const next = new Computer();
    await resumeTask(deps({ ...paused, computer: next }), taskId, request.id);
    expect(next.screen.mark()).toEqual({ screenshotBlocked: true, filledHosts: ['shop.example'] });
    expect(await rowOf(taskId)).toMatchObject({ status: 'succeeded', engine });
    expect(scripted.seen.map((p) => p.json).join()).not.toContain(VALUE);
  });
});

describe('저장해 둔 체크포인트 잇기', () => {
  it('입력 카드 대기: 값을 넣은 표시까지 읽고 새 컴퓨터에서 이어 간다', async () => {
    const { userId, fill } = await userWithLogin();
    const taskId = await graphTask(userId);
    script([fill, { id: 's1', name: 'request_secret', input: { label: '결제 비밀번호' } }]);
    const paused = { vault, vaultRetryMs: 0, permission: { maxHolding: 0 } };
    await runTask(deps(paused), taskId);
    const request = await requestOf(taskId);
    await loadFixture(e.t.db, taskId, fixtureOf('input'));
    const fixture = fixtureOf('input');
    expect(fixture.values.vaultMark).toEqual({ screenshotBlocked: true, filledHosts: ['shop.example'] });

    await answerInput(request.id, 'dismissed');
    const computer = new Computer();
    await resumeTask(deps({ ...paused, computer }), taskId, request.id);
    expect(computer.screen.mark()).toEqual(fixture.values.vaultMark);
    expect(await rowOf(taskId)).toMatchObject({ status: 'succeeded' });
    expect(scripted.seen.at(-1)!.json).toContain('dismissed');
    expect(await stepsOf(taskId)).toEqual([[1, 'browser_open'], [2, 'vault_fill'], [3, 'request_secret']]);
    expect(JSON.stringify([fixtureOf('input').values, scripted.seen.map((p) => p.json)])).not.toContain(VALUE);
  });

  it('인증번호 대기: 만료된 답을 받아 이어 간다', async () => {
    const userId = await newSettingUser(e);
    const taskId = await graphTask(userId);
    script([{ id: 'code1', name: 'request_code', input: {} }]);
    const paused = { vault, vaultRetryMs: 0, permission: { pollMs: 5 } };
    const stop = new AbortController();
    await runTask(deps({ ...paused, stop: stop.signal, onHeld: () => stop.abort() }), taskId);
    const request = await requestOf(taskId);
    await loadFixture(e.t.db, taskId, fixtureOf('code'));

    await resumeTask(deps(paused), taskId, request.id);
    expect(await rowOf(taskId)).toMatchObject({ status: 'succeeded' });
    expect(scripted.seen.at(-1)!.json).toContain('인증 화면이 사라졌다');
    expect(await stepsOf(taskId)).toEqual([[1, 'browser_open'], [2, 'request_code']]);
  });

  it('내 PC 승인 대기: 내려놓은 호출(`pc`)을 읽고 같은 순번으로 실행한다', async () => {
    const PICKLE = 'C:\\Users\\fake\\피클';
    const judge = createJudge({
      places: { home: 'C:\\Users\\fake', pickle: PICKLE, program: 'C:\\Users\\fake\\AppData\\Local\\Pickle' },
      lookup: async (path) => ({ kind: 'facts', facts: { real: path, kind: 'missing', links: 1 } }),
      commands: async () => ({ kind: 'classified', folder: PICKLE, reasons: ['unclassified'] }),
      addresses: createAddressJudge({ sites: { has: () => false }, resolve: async () => ['203.0.113.10'] }),
    });
    const userId = await newSettingUser(e);
    await e.t.db.update(pickles).set({ autonomy: 'ask_when_needed' }).where(eq(pickles.userId, userId));
    const directory = new FakePcDirectory();
    const phone = new FakePhone();
    const { pcId } = directory.add(userId, phone, { pc: new FakePc({ judge, execute: fakeExecute }) });
    await e.t.db.insert(pcs).values({ id: pcId, userId, name: '거실', pcPublicKey: 'fake', phonePublicKey: phone.publicKey, cap: {}, version: '1.0.0' });
    const use = { id: 'u1', name: 'use_pc', input: {} };
    const taskId = await graphTask(userId, [use]);
    await e.t.db.update(tasks).set({ pcTask: true }).where(eq(tasks.id, taskId));
    script([use, { id: 'r1', name: 'pc_run', input: { command: 'dir', explain: '목록 보기' } }]);
    const paused = { pc: { directory, userIds: ['*'], stopPollMs: 5 } };
    await runTask(deps(paused), taskId);
    const request = await requestOf(taskId);
    await loadFixture(e.t.db, taskId, fixtureOf('pc'));
    const fixture = fixtureOf('pc');
    expect(fixture.values.pc).toMatchObject({ call: { id: 'r1' }, seq: 2 });

    const data = request.pc as Extract<PcWaitData, { type: 'approve' }>;
    const { seq, tool, input, nonce, expiresAt, folder, reasons, outside, targets } = data.request;
    const { signature } = phone.approve(data.request.pcId, { taskId, seq, tool: tool as 'pc_run', input: input as never }, { nonce, expiresAt, folder, reasons: reasons as never, ...(outside !== undefined ? { outside } : {}), ...(targets ? { targets } : {}) });
    await e.t.db.update(permissionRequests).set({ pc: { ...data, signature } }).where(eq(permissionRequests.id, request.id));
    await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: request.id, taskId, optionId: 'run', answerText: 'run', answeredBy: 'button', declined: false, at: new Date() }, async () => null));
    await resumeTask(deps(paused), taskId, request.id);
    expect(await rowOf(taskId)).toMatchObject({ status: 'succeeded' });
    expect(scripted.seen.at(-1)!.json).toContain('"toolCallId":"r1"');
    expect(await stepsOf(taskId)).toEqual([[1, 'use_pc'], [2, 'pc_run'], [3, 'pc_wait']]);
  });

  // 직접 조작은 컴퓨터를 내려놓지 않는다(job 이 끊기면 `takeover_lost`). 저장 모양을 고정하고, 쥔 job 이 끝까지 가는지만 본다.
  it('직접 조작 대기: 저장한 채널 값 전체를 읽고, 「다 했어요」를 받아 마친다', async () => {
    const userId = await newSettingUser(e);
    const taskId = await graphTask(userId);
    script([{ id: 't1', name: 'request_takeover', input: { reason: '사람인지 확인하는 화면이에요' } }]);
    const live = { host: new FakeComputerHost(), stream: new FakeLiveStream(), holdSeconds: 600, driveSeconds: 600, maxPerTask: 3 };
    let onHeld!: () => void;
    const held = new Promise<void>((r) => (onHeld = r));
    const running = runTask(deps({ live, permission: { maxHolding: 100, slots: 101, pollMs: 5 }, onHeld }), taskId);
    await held;
    const request = await requestOf(taskId);
    await loadFixture(e.t.db, taskId, fixtureOf('takeover'));

    await closeTakeover(e.t.db, e.redis, { requestId: request.id, result: 'done', answeredBy: 'app' });
    await running;
    expect(await rowOf(taskId)).toMatchObject({ status: 'succeeded' });
    expect(scripted.seen.at(-1)!.json).toContain('"toolCallId":"t1"');
    expect(await stepsOf(taskId)).toEqual([[1, 'browser_open'], [2, 'request_takeover']]);
  });
});
