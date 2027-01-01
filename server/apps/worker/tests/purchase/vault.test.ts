import { randomBytes } from 'node:crypto';
import { taskOutcome } from '@pickle/events';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canApprove, INPUT_ALONE_TEXT } from '@pickle/agent';
import { everApproved } from '@pickle/events';
import { purchaseApproval } from '@pickle/core/purchase/purchase.js';
import { requestCount } from '@pickle/core/task/permission.js';
import { FakeVaultComputer } from '@pickle/computer/testing';
import { cards, messages, permissionRequests, taskSteps, tasks, users, vaultCardSites, vaultItems, vaultKeys, vaultOneTime } from '@pickle/db';
import { permissionChannel, postMessage, type TaskCardState } from '@pickle/events';
import { cardSiteBindBytes, itemBindBytes, itemSiteBindBytes, VAULT_LIMITS } from '@pickle/vault';
import { deviceKeys, fakeRecord, FakeSecretVault, signed } from '@pickle/vault/testing';
import { runCardCalls } from '@pickle/core/chat/chatAnswer.js';
import { promptState } from '@pickle/core/chat/promptState.js';
import { noopPush, permissionDataOf, type PermissionPush } from '@pickle/core/notify/push.js';
import { resumeTask, runTask } from '../../src/run/task.js';
import { createTurnRunner, historyOf } from '@pickle/core/chat/turn.js';
import { startWorkers } from '../../src/workers.js';
import { BAD_SIGNATURE_TEXT, NOT_LISTED_TEXT, OLD_KEY_TEXT, discardOneTime, vaultFill } from '../../src/purchase/vaultFill.js';
import { vaultSecrets } from '@pickle/core/purchase/vaultInput.js';
import { loginsFor } from '../../src/watch/computerReader.js';
import { FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

/** 누가 봐도 가짜인 값. 모델 입력·기록 어디에도 남으면 안 된다. */
const PASSWORD = 'fake-password-not-real';
const keys = deviceKeys(randomBytes(32));

/** 세션마다 같은 가짜 화면을 물려 주는 가짜 컴퓨터. */
class VaultedComputer extends FakeComputer {
  screen = new FakeVaultComputer();
  override async open(o: { taskId: string }) {
    return { ...(await super.open(o)), vault: this.screen };
  }
}

let e: Env;
const computer = new VaultedComputer();
const vault = new FakeSecretVault();
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n), '🔐 로그인');
const pushed: PermissionPush[] = [];
const push = { ...noopPush, sendPermissionRequest: async (p: PermissionPush) => void pushed.push(p) };
const deps = () => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, vault, vaultRetryMs: 0, permission: { maxHolding: 100, slots: 101 }, push });

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const login = (id = 'l1') => ({ id, name: 'request_login', input: {} });
const access = { id: 'a1', name: 'request_access', input: {} };
const fill = (item: string, id = 'f1') => ({ id, name: 'vault_fill', input: { refs: ['e2'], item, field: 'password' } });

const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const requestsOf = (taskId: string) => e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(asc(permissionRequests.createdAt));
const stepsOf = (taskId: string) => e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq));
const cardsOf = async (taskId: string) => {
  const all = await e.t.db.select().from(cards).where(eq(cards.taskId, taskId));
  return { task: all.find((c) => !c.requestId)!.state as TaskCardState, input: all.find((c) => c.requestId) };
};
const inputCardShown = (c: Awaited<ReturnType<typeof collectEvents>>) =>
  c.until(() => c.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'vault-card@1'));

/** 키를 등록하고 로그인 항목 하나를 저장한 사용자. */
async function userWithItem(over: Partial<typeof vaultItems.$inferInsert> = {}) {
  const userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: keys.keyId, signPk: keys.signPk.toString('base64url'), logPk: keys.logPk.toString('base64url') });
  return { userId, itemId: await addItem(userId, over) };
}
async function addItem(userId: string, over: Partial<typeof vaultItems.$inferInsert> = {}) {
  const record = fakeRecord({ id: `fake-record-${randomBytes(4).toString('hex')}`, userId, keyId: keys.keyId });
  const bind = signed(keys, '', itemBindBytes({ userId, recordIds: [record.id], sites: ['shop.example'], allowPlain: false })).sig;
  const [item] = await e.t.db
    .insert(vaultItems)
    .values({ userId, keyId: keys.keyId, kind: 'login', site: 'shop.example', username: over.username ?? 'fake-user', record, bind, ...over })
    .returning({ id: vaultItems.id });
  vault.put(userId, record.id, 'value', PASSWORD);
  return item!.id;
}

/** 앱이 카드를 마쳤을 때 api 가 하는 일. */
const complete = async (requestId: string, result: 'saved' | 'forgot' | 'on' | 'dismissed', itemId?: string) => {
  const [r] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, requestId));
  await e.t.db
    .update(permissionRequests)
    .set({ status: 'answered', answeredBy: 'app', answeredAt: new Date(), vault: { ...(r!.vault as object), result, ...(itemId ? { itemId } : {}) } as never })
    .where(eq(permissionRequests.id, requestId));
  await e.redis.publish(permissionChannel(r!.taskId), 'x');
};

/** 로그인 화면에서 카드를 띄우고, 저장됐으면 그 항목을 넣고 마친다. */
const loginFlow = (itemId: string) => (p: Prompt) => {
  if (p.json.includes('"f1"')) return textReply('로그인했어요');
  if (p.json.includes('saved: ')) return toolReply([fill(itemId)]);
  return toolReply([login()]);
};

describe('로그인 방법 고르기', () => {
  it('고른 답은 허락이 아니다: 승인·한도에 세지 않고, 못 담은 방법은 카드에 적는다', async () => {
    const { userId } = await userWithItem();
    computer.screen = new FakeVaultComputer();
    const choose = { id: 'm1', name: 'choose_login_method', input: { methods: ['아이디', '구글'], others: ['애플'] } };
    handler = (p) => (p.json.includes('허락도 아니다') ? textReply('골랐어요') : toolReply([choose]));
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    let notify!: (p: PermissionPush) => void;
    const asked = new Promise<PermissionPush>((r) => (notify = r));
    const done = runTask({ ...deps(), push: { ...push, sendPermissionRequest: async (p: PermissionPush) => notify(p) } }, taskId);
    const pushedChoice = await asked;

    const [request] = await requestsOf(taskId);
    expect(request).toMatchObject({ kind: 'permission', choice: true, title: 'shop.example 로그인 방법', rows: [{ label: '사이트', value: 'shop.example' }], options: [{ id: 'o1', label: '아이디' }, { id: 'o2', label: '구글' }, { id: 'o3', label: '애플' }, { id: 'o4', label: '그만두기', declines: true }] });
    expect((await cardsOf(taskId)).task.currentLabel).toBe('선택을 기다리는 중');
    expect((await promptState(e.t.db, userId)).waiting).toMatchObject([{ choice: true }]);
    expect(permissionDataOf(pushedChoice)).toMatchObject({ input: '1', choice: '1' });

    await e.t.db.update(permissionRequests).set({ status: 'answered', answeredBy: 'button', optionId: 'o2', answerText: '구글', answeredAt: new Date() }).where(eq(permissionRequests.id, request!.id));
    await e.redis.publish(permissionChannel(taskId), 'x');
    await done;

    expect((await taskRow(taskId)).status).toBe('succeeded');
    expect(await everApproved(e.t.db, taskId)).toBe(false);
    expect(await purchaseApproval(e.t.db, taskId)).toBeNull();
    expect(await requestCount(e.t.db, taskId, 'permission')).toBe(0);
  });

  it('고르기 카드의 「그만두기」로 끝낸 일은 그만둔 일이다', async () => {
    const { userId } = await userWithItem();
    computer.screen = new FakeVaultComputer();
    const choose = { id: 'm1', name: 'choose_login_method', input: { methods: ['아이디', '구글'] } };
    handler = (p) => (p.json.includes('허락도 아니다') ? textReply('그만뒀어요') : toolReply([choose]));
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    let notify!: () => void;
    const asked = new Promise<void>((r) => (notify = r));
    const done = runTask({ ...deps(), push: { ...push, sendPermissionRequest: async () => notify() } }, taskId);
    await asked;

    const [request] = await requestsOf(taskId);
    await e.t.db.update(permissionRequests).set({ status: 'answered', answeredBy: 'button', optionId: 'o3', answerText: '그만두기', answeredAt: new Date() }).where(eq(permissionRequests.id, request!.id));
    await e.redis.publish(permissionChannel(taskId), 'x');
    await done;

    const row = await taskRow(taskId);
    expect(taskOutcome(row, (await cardsOf(taskId)).task)).toBe('declined');
  });

  it('고르기 카드가 함께 떠 있어도 결제 카드의 승인 안전장치는 느슨해지지 않는다', () => {
    const pay = { requestId: 'p', title: '컵 결제', options: [{ id: 'o1', label: '결제하기' }, { id: 'o2', label: '그만두기', declines: true }] };
    const choice = { requestId: 'c', title: 'shop.example 로그인 방법', choice: true, options: [{ id: 'o1', label: '구글' }] };
    for (const text of ['응', '구글', '구글로 해 줘', '전부 구글로 해']) {
      expect(canApprove(text, pay, [pay, choice], false), text).toBe(false);
    }
  });
});

describe('입력 대기', () => {
  it('request_login: 입력 카드를 띄우고 기다리다가, 저장하면 결과를 받아 비밀번호를 넣고 마친다', async () => {
    const { userId, itemId } = await userWithItem();
    computer.screen = new FakeVaultComputer();
    handler = loginFlow(itemId);
    pushed.length = 0;
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    const c = await collectEvents(e, userId);
    const done = runTask(deps(), taskId);
    await inputCardShown(c);

    const [request] = await requestsOf(taskId);
    expect(request).toMatchObject({ kind: 'vault', title: 'shop.example 로그인', vault: { form: 'login', site: 'shop.example', result: null } });
    expect(await taskRow(taskId)).toMatchObject({ status: 'awaiting_permission', title: '맛집 조사' });
    const waiting = await cardsOf(taskId);
    expect(waiting.task.currentLabel).toBe('입력을 기다리는 중');
    expect(waiting.input!.state).toMatchObject({ form: 'login', site: 'shop.example', status: 'open' });
    expect(computer.screen.mark().screenshotBlocked).toBe(true);
    const said = await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.clientId, `vault-ask:${taskId}:shop.example`));
    expect(said).toEqual([{ body: { text: 'shop.example 로그인 정보를 넣어 주세요.', system: true } }]);
    expect((await promptState(e.t.db, userId)).waiting).toMatchObject([{ title: 'shop.example 로그인', input: true }]);

    await complete(request!.id, 'saved', itemId);
    await done;

    expect(pushed).toHaveLength(1);
    expect(permissionDataOf(pushed[0]!)).toMatchObject({ input: '1', title: 'shop.example 로그인' });
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', resume: null });
    expect(computer.screen.filled.map((f) => f.value)).toEqual([PASSWORD]);
    expect(vault.calls.at(-1)).toMatchObject({ method: 'release', args: { userId, field: 'value', origin: 'https://shop.example', context: '「맛집 조사」 작업에서 shop.example에 저장한 값을 넣음' } });
    expect((await stepsOf(taskId)).map((s) => [s.tool, s.label])).toEqual([
      ['browser_open', 'browser_open 했어요'],
      ['request_login', '로그인 정보를 여쭤봤어요'],
      ['vault_fill', 'shop.example에 비밀번호를 넣었어요'],
    ]);
    // 값을 넣은 것은 한 일이다: 「완료」로 남는다.
    expect((await cardsOf(taskId)).task.declined).toBeFalsy();
    const history = await historyOf({ db: e.t.db }, await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq));
    expect(history.map((h) => h.text).join('\n')).toContain('[입력 카드] 로그인 shop.example — ');
    expect(scripted.seen.map((p) => p.json).join()).not.toContain(PASSWORD);
    expect(scripted.seen.at(-1)!.system).toContain(itemId);
    // 입력 카드의 기록은 허락 기록에 섞이지 않는다.
    expect((await promptState(e.t.db, userId)).records).toEqual([]);
  });

  it('컨테이너를 내린 뒤 답이 오면 새 컴퓨터에서 원래 도구의 결과로 이어 간다', async () => {
    const { userId, itemId } = await userWithItem();
    computer.screen = new FakeVaultComputer();
    handler = loginFlow(itemId);
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    computer.opened.length = 0;
    await runTask({ ...deps(), permission: { maxHolding: 0 } }, taskId);
    const [request] = await requestsOf(taskId);
    expect(request!.containerReleasedAt).not.toBeNull();

    computer.screen = new FakeVaultComputer();
    await complete(request!.id, 'saved', itemId);
    await resumeTask(deps(), taskId, request!.id);

    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', resume: null });
    expect(computer.opened).toHaveLength(2);
    expect(computer.screen.filled).toHaveLength(1);
    const resumed = scripted.seen.find((p) => p.json.includes('[재개]'))!.json;
    expect(resumed).toContain('"toolName":"request_login"');
    expect(resumed).toContain(`saved: ${itemId}, 아이디 「fake-user」`);
    expect(resumed).toContain('browser_read 로 다시 읽는다');
  });

  it('목록 서비스의 로그인 카드에는 받아 둔 파비콘을 싣는다(명세 20 §2)', async () => {
    const { userId, itemId } = await userWithItem();
    computer.screen = new FakeVaultComputer();
    computer.screen.page = { origin: 'https://accounts.google.com', host: 'accounts.google.com', topHost: 'accounts.google.com', chain: [] };
    computer.screen.icon = 'fake-icon';
    handler = loginFlow(itemId);
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    const c = await collectEvents(e, userId);
    const done = runTask(deps(), taskId);
    await inputCardShown(c);
    expect((await cardsOf(taskId)).input!.state).toMatchObject({ icon: 'fake-icon' });
    await complete((await requestsOf(taskId))[0]!.id, 'saved', itemId);
    await done;
  });

  it('새 일이 락을 기다리면 비켜 주고, 저장하면 이어 간다(preempt)', async () => {
    const { userId, itemId } = await userWithItem();
    computer.screen = new FakeVaultComputer();
    handler = (p) => (p.json.includes('기다려') ? loginFlow(itemId)(p) : textReply('끝'));
    const a = await seedTask(e, userId, [SEARCH]);
    await e.t.db.update(tasks).set({ handoff: { messages: [{ role: 'user', content: '기다려' }, { role: 'assistant', content: [{ type: 'tool-call', toolCallId: SEARCH.id, toolName: SEARCH.name, input: SEARCH.input }] }], calls: [SEARCH] } }).where(eq(tasks.id, a.taskId));
    const c = await collectEvents(e, userId);
    const workers = startWorkers({ ...deps(), prefix: e.prefix, busyRetryMs: 20 });
    try {
      await e.queues.computerQueue.enqueue(a.taskId, userId);
      await inputCardShown(c);
      const succeeded = (cardId: string) => c.until(() => c.got.some((g) => g.type === 'card.patch' && (g.payload as { cardId: string }).cardId === cardId && JSON.stringify(g.payload).includes('"succeeded"')));
      const b = await seedTask(e, userId);
      await e.queues.computerQueue.enqueue(b.taskId, userId);
      await succeeded(b.cardId);
      const [request] = await requestsOf(a.taskId);
      expect(request!.containerReleasedAt).not.toBeNull();

      await complete(request!.id, 'saved', itemId);
      await e.queues.computerQueue.enqueueResume(a.taskId, userId, request!.id);
      await succeeded(a.cardId);
    } finally {
      await workers.close();
    }
    expect(computer.screen.filled).toHaveLength(1);
  });

  it('request_access: 컴퓨터 없이 묻고, 켜지면 「on」을 받아 이어 간다', async () => {
    const { userId } = await userWithItem();
    vault.off.add(userId);
    handler = (p) => (p.json.includes('접근이 켜졌다') ? textReply('켜졌네요') : toolReply([access]));
    const { taskId } = await seedTask(e, userId, [access]);
    computer.opened.length = 0;
    await runTask(deps(), taskId);
    const [request] = await requestsOf(taskId);
    expect(request).toMatchObject({ title: '접근이 꺼져 있어요', vault: { form: 'access', site: null } });
    expect(computer.opened).toHaveLength(0);
    await complete(request!.id, 'on');
    await resumeTask(deps(), taskId, request!.id);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect((await stepsOf(taskId)).map((s) => s.tool)).toEqual(['request_access']);
    expect(scripted.seen.at(-1)!.json).toContain('"toolName":"request_access"');
  });

  it('forgot·dismissed 도 도구 결과로 받는다', async () => {
    for (const [result, text] of [['forgot', '비밀번호를 모른다'], ['dismissed', '입력하지 않고 닫았다']] as const) {
      const { userId } = await userWithItem();
      vault.off.add(userId);
      handler = (p) => (p.json.includes(text) ? textReply('로그인 없이 마쳤어요') : toolReply([access]));
      const { taskId } = await seedTask(e, userId, [access]);
      await runTask(deps(), taskId);
      const [request] = await requestsOf(taskId);
      await complete(request!.id, result);
      await resumeTask(deps(), taskId, request!.id);
      expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
      expect(scripted.seen.at(-1)!.json).toContain(text);
    }
  });

  it('접근이 켜져 있으면 request_access 를 불러도 카드를 띄우지 않고 그렇다고 돌려준다(#286)', async () => {
    const { userId } = await userWithItem();
    computer.screen = new FakeVaultComputer();
    handler = (p) => (p.json.includes('접근은 이미 켜져 있') ? textReply('이어서 할게요') : toolReply([access]));
    const { taskId } = await seedTask(e, userId, [access]);
    await runTask(deps(), taskId);
    expect(await requestsOf(taskId)).toEqual([]);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect(scripted.seen.at(-1)!.json).toContain('접근은 이미 켜져 있');
  });

  it('앞에서 기능이 없다고 말한 이력이 있어도 작업의 지시문은 가진 도구를 알린다(#286)', async () => {
    const { userId } = await userWithItem();
    computer.screen = new FakeVaultComputer();
    handler = () => textReply('네');
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    await e.t.db.update(tasks).set({ handoff: { messages: [{ role: 'user', content: '로그인해 줘' }, { role: 'assistant', content: '로그인 카드를 띄우는 기능을 쓸 수 없는 상태예요' }, { role: 'user', content: '다시 해 줘' }, { role: 'assistant', content: [{ type: 'tool-call', toolCallId: SEARCH.id, toolName: SEARCH.name, input: SEARCH.input }] }], calls: [SEARCH] } }).where(eq(tasks.id, taskId));
    await runTask(deps(), taskId);
    const last = scripted.seen.at(-1)!;
    expect(last.tools).toEqual(expect.arrayContaining(['request_login', 'vault_fill', 'request_code']));
    expect(last.system).toContain('기능이 없거나 쓸 수 없다고 말했거나 생각했어도 틀린 것이다');
  });

  it.each([
    ['forgot', { declined: true, unable: true }],
    ['dismissed', { declined: true }],
  ] as const)('저장한 비밀번호를 넣은 뒤 다시 띄운 로그인 카드만 까닭과 아이디를 싣고, %s 로 닫히면 거절일 때만 「그만뒀어요」다(#286, #324)', async (result, ended) => {
    const { userId, itemId } = await userWithItem();
    computer.screen = new FakeVaultComputer();
    let n = 0;
    const calls = [[fill(itemId)], [login()]];
    handler = () => (n < calls.length ? toolReply(calls[n++]!) : textReply('로그인하지 못했어요'));
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    await runTask({ ...deps(), permission: { maxHolding: 0 } }, taskId);
    const [request] = await requestsOf(taskId);
    expect((await cardsOf(taskId)).input!.state).toMatchObject({ form: 'login', reason: 'wrong_password', username: 'fake-user' });
    await complete(request!.id, result);
    await resumeTask(deps(), taskId, request!.id);
    const done = (await cardsOf(taskId)).task;
    expect(done).toMatchObject({ status: 'succeeded', ...ended });
    expect('unable' in done).toBe('unable' in ended);

    const first = await userWithItem();
    computer.screen = new FakeVaultComputer();
    handler = () => toolReply([login()]);
    const other = await seedTask(e, first.userId, [SEARCH]);
    await runTask({ ...deps(), permission: { maxHolding: 0 } }, other.taskId);
    expect((await cardsOf(other.taskId)).input!.state).not.toHaveProperty('reason');
  });

  it('입력 요청은 허락과 따로 세고, 다른 도구와 함께 부르면 실행하지 않는다', async () => {
    const { userId } = await userWithItem();
    vault.off.add(userId);
    handler = (p) => (p.json.includes('입력 요청은 한 작업에') ? textReply('그만할게요') : toolReply([{ ...access, id: `a${p.roles.length}` }]));
    const { taskId } = await seedTask(e, userId, [access]);
    await runTask(deps(), taskId);
    for (let i = 0; i < 10; i++) {
      const open = (await requestsOf(taskId)).find((r) => r.status === 'open');
      if (!open) break;
      await complete(open.id, 'on');
      // 재개한 작업이 컨테이너를 쥐고 기다리지 않게 한다.
      await resumeTask({ ...deps(), permission: { maxHolding: 0 } }, taskId, open.id);
    }
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    const requests = await requestsOf(taskId);
    expect(requests).toHaveLength(VAULT_LIMITS.inputRequestsPerTask);
    expect(requests.every((r) => r.kind === 'vault')).toBe(true);

    const mixed = await seedTask(e, userId, [SEARCH, access]);
    handler = () => textReply('다시 할게요');
    computer.runs.length = 0;
    await runTask(deps(), mixed.taskId);
    expect(computer.runs).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json).toContain(INPUT_ALONE_TEXT);
  });
});

describe('vault_fill', () => {
  /** 화면을 연 뒤 `item` 을 한 번 넣어 보고 마친다. 모델이 받은 마지막 입력을 돌려준다. */
  const tryFill = async (userId: string, item: string, screen = new FakeVaultComputer()) => {
    computer.screen = screen;
    handler = (p) => (p.json.includes('"f1"') ? textReply('마쳤어요') : toolReply([fill(item)]));
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    vault.calls.length = 0;
    await runTask(deps(), taskId);
    return { taskId, prompt: scripted.seen.at(-1)!.json, releases: vault.calls.filter((c) => c.method === 'release').length };
  };

  it('목록에 없는 항목·남의 항목·옛 키·틀린 서명·다른 사이트는 release 를 부르지 않는다', async () => {
    const { userId, itemId } = await userWithItem();
    const other = await userWithItem();
    const phishing = new FakeVaultComputer();
    phishing.page = { origin: 'https://shop.example.evil.test', host: 'shop.example.evil.test', topHost: 'shop.example.evil.test', chain: [] };
    for (const [item, text, screen] of [
      [other.itemId, NOT_LISTED_TEXT, undefined],
      ['not-a-uuid', NOT_LISTED_TEXT, undefined],
      [await addItem(userId, { keyId: 'fake-old-key', username: 'fake-keyId' }), OLD_KEY_TEXT, undefined],
      [await addItem(userId, { allowPlain: true, username: 'fake-allowPlain' }), BAD_SIGNATURE_TEXT, undefined],
      [await addItem(userId, { site: 'other.example', username: 'fake-site' }), BAD_SIGNATURE_TEXT, undefined],
      [itemId, '저장한 사이트의 화면이 아니다', phishing],
    ] as const) {
      const r = await tryFill(userId, item, screen);
      expect(r.prompt).toContain(text);
      expect(r.releases).toBe(0);
      expect((screen ?? computer.screen).filled).toHaveLength(0);
    }
  });

  it('다시 해 볼 만한 실패는 한 번 더 하고, 접근이 꺼졌으면 request_access 를 알린다', async () => {
    const { userId, itemId } = await userWithItem();
    vault.failNext('release', 'unreachable');
    const once = await tryFill(userId, itemId);
    expect(once.releases).toBe(2);
    expect(computer.screen.filled).toHaveLength(1);

    vault.off.add(userId);
    const off = await tryFill(userId, itemId);
    vault.off.delete(userId);
    expect(off.releases).toBe(1);
    expect(off.prompt).toContain('request_access 를 부른다');
    expect((await stepsOf(off.taskId)).at(-1)).toMatchObject({ tool: 'vault_fill', label: '비밀번호를 넣지 못했어요' });
  });

  it('넣은 값이 페이지 글로 돌아와도 모델·기록에는 가려진다', async () => {
    const { userId, itemId } = await userWithItem();
    computer.screen = new FakeVaultComputer();
    computer.outcome = (tool) => ({ ok: true, label: `${tool} 했어요`, text: '본문' });
    handler = (p) => (p.json.includes('"f1"') ? textReply(`넣은 값은 ${PASSWORD} 예요`) : toolReply([fill(itemId)]));
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    await runTask(deps(), taskId);
    const said = await e.t.db.select().from(messages).where(eq(messages.userId, userId));
    expect(JSON.stringify(said)).not.toContain(PASSWORD);
    expect(JSON.stringify(await stepsOf(taskId))).not.toContain(PASSWORD);
  });
});

describe('vault_read: 개인 정보(21 §16.14)', () => {
  const addInfo = async (userId: string) => {
    const record = fakeRecord({ id: `fake-info-${randomBytes(4).toString('hex')}`, userId, keyId: keys.keyId });
    const bind = signed(keys, '', itemBindBytes({ userId, recordIds: [record.id], sites: [], allowPlain: false })).sig;
    const [item] = await e.t.db.insert(vaultItems).values({ userId, keyId: keys.keyId, kind: 'info', label: '집 주소', sites: [], record, bind }).returning({ id: vaultItems.id });
    vault.put(userId, record.id, 'value', '가짜시 가짜로 1');
    return item!.id;
  };
  const tryRead = async (userId: string, item: string) => {
    handler = (p) => (p.json.includes('"r1"') ? textReply('마쳤어요') : toolReply([{ id: 'r1', name: 'vault_read', input: { item } }]));
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    vault.calls.length = 0;
    await runTask(deps(), taskId);
    return { first: scripted.seen.at(-2)!.json, prompt: scripted.seen.at(-1)!.json };
  };

  it('목록에는 이름만 싣고, 부르면 값을 읽어 준다. 남의 것과 접근이 꺼진 것은 읽지 않는다', async () => {
    const { userId } = await userWithItem();
    const itemId = await addInfo(userId);
    const read = await tryRead(userId, itemId);
    expect(read.first).toContain('개인 정보 「집 주소」');
    expect(read.first).not.toContain('가짜로 1');
    expect(read.prompt).toContain('가짜시 가짜로 1');

    const other = await addInfo((await userWithItem()).userId);
    expect((await tryRead(userId, other)).prompt).not.toContain('가짜로 1');

    vault.off.add(userId);
    const off = await tryRead(userId, itemId);
    vault.off.delete(userId);
    expect(off.prompt).toContain('request_access 를 부른다');

    const pcTask = await seedTask(e, userId, [SEARCH]);
    await e.t.db.update(tasks).set({ pcTask: true }).where(eq(tasks.id, pcTask.taskId));
    vault.calls.length = 0;
    await runTask(deps(), pcTask.taskId);
    expect(vault.calls.filter((c) => c.method === 'release')).toEqual([]);
  });
});

describe('같은 서비스의 나라별 사이트(21 §9)', () => {
  const at = (host: string, topHost = host) => {
    const screen = new FakeVaultComputer();
    screen.page = { origin: `https://${host}`, host, topHost, chain: [] };
    return screen;
  };
  const login = async (site = 'amazon.com') => {
    const { userId, itemId } = await userWithItem();
    const record = fakeRecord({ id: `fake-record-${randomBytes(4).toString('hex')}`, userId, keyId: keys.keyId });
    const bind = signed(keys, '', itemBindBytes({ userId, recordIds: [record.id], sites: [site], allowPlain: false })).sig;
    await e.t.db.update(vaultItems).set({ site, record, bind }).where(eq(vaultItems.id, itemId));
    vault.put(userId, record.id, 'value', PASSWORD);
    return { userId, itemId, recordId: record.id };
  };
  const fillOn = async (o: { userId: string; itemId: string }, screen: FakeVaultComputer) => {
    const { taskId } = await seedTask(e, o.userId, [SEARCH]);
    vault.calls.length = 0;
    return vaultFill({ db: e.t.db, vault, computer: screen, userId: o.userId, taskId, title: '장보기' }, { item: o.itemId, field: 'password', refs: ['e2'] });
  };
  const releases = () => vault.calls.filter((c) => c.method === 'release');

  it('표의 다른 사이트에는 확인 없이 넣고, 노드에는 값이 들어가는 origin 을 말한다', async () => {
    const item = await login();
    const screen = at('www.amazon.co.jp');
    expect(await loginsFor(e.t.db, item.userId, 'www.amazon.co.jp')).toHaveLength(1);
    expect(await fillOn(item, screen)).toMatchObject({ ok: true });
    expect(releases()).toMatchObject([{ args: { origin: 'https://www.amazon.co.jp', context: '「장보기」 작업에서 www.amazon.co.jp에 저장한 값을 넣음' } }]);
    expect(screen.filled).toHaveLength(1);
  });

  it('저장한 사이트와 하위 주소는 확인 없이 넣는다', async () => {
    const item = await login();
    expect(await fillOn(item, at('www.amazon.com'))).toMatchObject({ ok: true });
    expect(releases()).toMatchObject([{ args: { origin: 'https://www.amazon.com' } }]);
  });

  it.each([
    ['amazon.com', 'amazon-login.com'],
    ['amazon.com', 'amazon.co'],
    ['amazon.com', 'amazon.de.evil.test'],
    ['yahoo.com', 'yahoo.co.jp'],
  ])('표에 없는 비슷한 이름에는 넣지 않는다: %s → %s', async (saved, host) => {
    const item = await login(saved);
    const screen = at(host);
    expect(await fillOn(item, screen)).toMatchObject({ ok: false });
    expect(releases()).toHaveLength(0);
    expect(screen.filled).toHaveLength(0);
  });
});

describe('사이트를 정하지 않은 값(21 §9)', () => {
  const screenAt = (host: string) => {
    const screen = new FakeVaultComputer();
    screen.page = { origin: `https://${host}`, host, topHost: host, chain: [] };
    return screen;
  };
  const fillOn = async (userId: string, item: string, screen: FakeVaultComputer) => {
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    vault.calls.length = 0;
    return vaultFill({ db: e.t.db, vault, computer: screen, userId, taskId, title: '장보기' }, { item, field: 'value', refs: ['e2'] });
  };
  const releases = () => vault.calls.filter((c) => c.method === 'release');
  const secret = async () => {
    const { userId } = await userWithItem();
    const record = fakeRecord({ id: `fake-record-${randomBytes(4).toString('hex')}`, userId, keyId: keys.keyId });
    const bind = signed(keys, '', itemBindBytes({ userId, recordIds: [record.id], sites: [], allowPlain: false })).sig;
    const [row] = await e.t.db.insert(vaultItems).values({ userId, kind: 'secret', keyId: keys.keyId, record, bind, label: '가짜 값', sites: [] }).returning();
    vault.put(userId, record.id, 'value', PASSWORD);
    return { userId, itemId: row!.id, recordId: record.id };
  };

  it('넣는 곳마다 처음 한 번 확인 카드를 띄우고, 서명이 없거나 다른 것의 서명이면 열지 않는다', async () => {
    const item = await secret();
    const screen = screenAt('pay.example');
    const confirm = { form: 'item_site', site: 'pay.example', itemId: item.itemId, recordId: item.recordId, chain: ['pay.example'], label: '가짜 값' };
    expect(await fillOn(item.userId, item.itemId, screen)).toEqual({ confirm });
    const place = { userId: item.userId, recordId: item.recordId, chain: ['pay.example'] };
    await e.t.db.insert(vaultCardSites).values({ itemId: item.itemId, chain: place.chain, bind: signed(keys, '', cardSiteBindBytes(place)).sig });
    expect(await fillOn(item.userId, item.itemId, screen)).toEqual({ confirm });
    expect(releases()).toHaveLength(0);
    expect(screen.filled).toHaveLength(0);

    await e.t.db.update(vaultCardSites).set({ bind: signed(keys, '', itemSiteBindBytes(place)).sig }).where(eq(vaultCardSites.itemId, item.itemId));
    expect(await fillOn(item.userId, item.itemId, screen)).toMatchObject({ ok: true });
    expect(releases()).toMatchObject([{ args: { origin: 'https://pay.example' } }]);
    expect(await fillOn(item.userId, item.itemId, screenAt('other.example'))).toHaveProperty('confirm');
  });

  it('사이트 없이 맡긴 값은 다른 작업에서도 확인한 곳에 넣고 지운다. 하루가 지나면 거둔다', async () => {
    const { userId } = await userWithItem();
    const hold = async (id: string, expiresAt: Date) => {
      await e.t.db.insert(vaultOneTime).values({ id, userId, keyId: keys.keyId, label: '가짜 한 번 값', expiresAt });
      vault.put(userId, id, 'value', PASSWORD);
    };
    const id = `ONCE_${randomBytes(8).toString('hex')}`;
    await hold(id, new Date(Date.now() + 60_000));
    expect(await vaultSecrets(e.t.db, userId)).toContainEqual({ id, kind: 'once', label: '가짜 한 번 값' });
    const screen = screenAt('pay.example');
    expect(await fillOn(userId, id, screen)).toEqual({ confirm: { form: 'item_site', site: 'pay.example', itemId: id, recordId: id, chain: ['pay.example'], label: '가짜 한 번 값' } });
    const bind = signed(keys, '', itemSiteBindBytes({ userId, recordId: id, chain: ['pay.example'] })).sig;
    await e.t.db.update(vaultOneTime).set({ confirmed: [{ chain: ['pay.example'], bind }] }).where(eq(vaultOneTime.id, id));
    expect(await fillOn(userId, id, screen)).toMatchObject({ ok: true });
    expect(await e.t.db.select().from(vaultOneTime).where(eq(vaultOneTime.userId, userId))).toHaveLength(0);

    await hold(`${id}-old`, new Date(Date.now() - 1));
    await discardOneTime(e.t.db, vault);
    expect(await e.t.db.select().from(vaultOneTime).where(eq(vaultOneTime.userId, userId))).toHaveLength(0);
  });
});

describe('입력 대기와 채팅', () => {
  /** 입력 대기 중인 사용자가 채팅으로 말한다. */
  const waitingSays = async (text: string) => {
    const { userId } = await userWithItem();
    vault.off.add(userId);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    handler = () => toolReply([access]);
    const { taskId } = await seedTask(e, userId, [access]);
    await runTask(deps(), taskId);
    const [request] = await requestsOf(taskId);
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: 'say' });
    return { userId, taskId, requestId: request!.id, messageId: message.id, seq: message.seq!, open: (await promptState(e.t.db, userId)).open };
  };
  /** 대화 모델이 이 카드 도구를 부른 것처럼 실행한다. */
  const calls = async (w: Awaited<ReturnType<typeof waitingSays>>, text: string, name: string, input: Record<string, unknown>) =>
    runCardCalls({ db: e.t.db, redis: e.redis }, { userId: w.userId, messageId: w.messageId, text, firstSeq: w.seq, said: null, open: w.open, running: [] }, [{ id: 'k', name, input: { ...input, quote: text } }]);

  it('「저장했어」에 승인 도구를 불러도 입력 카드는 남는다', async () => {
    const w = await waitingSays('저장했어');
    const out = await calls(w, '저장했어', 'approve_card', { card: w.requestId });
    expect(out.moved).toBe(false);
    expect((await requestsOf(w.taskId))[0]).toMatchObject({ status: 'open' });
  });

  it('「그만둬」는 카드를 닫고 작업이 dismissed 를 받아 이어 간다', async () => {
    const w = await waitingSays('그만둬');
    expect((await calls(w, '그만둬', 'cancel_work', { ids: [w.requestId] })).moved).toBe(true);
    expect((await requestsOf(w.taskId))[0]).toMatchObject({ status: 'answered', vault: { result: 'dismissed' } });
    expect((await cardsOf(w.taskId)).input!.state).toMatchObject({ status: 'closed' });
    handler = () => textReply('그만뒀어요');
    await resumeTask(deps(), w.taskId, w.requestId);
    expect(scripted.seen.at(-1)!.json).toContain('dismissed — 사용자가 채팅으로 「그만둬」');
  });

  it('바꾸는 말은 입력 카드를 닫고 작업이 이어 간다', async () => {
    const w = await waitingSays('그거 말고');
    expect((await calls(w, '그거 말고', 'change_work', { id: w.requestId, instruction: '다른 방법으로' })).moved).toBe(true);
    expect((await requestsOf(w.taskId))[0]).toMatchObject({ status: 'answered', vault: { result: null } }); // 바꾸는 말은 거절이 아니다(명세 §9).
    expect((await cardsOf(w.taskId)).input!.state).toMatchObject({ status: 'closed' });
  });

  it('접근 기록의 말은 값을 받은 프레임의 호스트를 적고, 상위 문서가 다르면 거친 곳을 덧붙인다(#298)', async () => {
    const { userId, itemId } = await userWithItem();
    computer.screen = new FakeVaultComputer();
    computer.screen.page = { ...computer.screen.page, topHost: 'mall.example' };
    handler = (p) => (p.json.includes('"f1"') ? textReply('로그인했어요') : toolReply([fill(itemId)]));
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    await runTask(deps(), taskId);
    expect(vault.calls.at(-1)).toMatchObject({ method: 'release', args: { context: '「맛집 조사」 작업에서 mall.example를 거쳐 shop.example에 저장한 값을 넣음' } });
  });

  it('접근이 꺼져 있으면 저장한 카드로 낸다는 허락 카드보다 접근을 먼저 묻는다(#298)', async () => {
    const { userId, itemId } = await userWithItem({ kind: 'card', site: null, username: null, cardLast4: '1111' });
    expect(itemId).toBeTruthy();
    vault.off.add(userId);
    computer.screen = new FakeVaultComputer();
    const pay = { id: 'p1', name: 'ask_permission', input: { emoji: '🛒', title: '차 1개 결제하기', rows: [{ label: '결제 수단', value: '저장한 카드 끝 1111' }], options: [{ label: '결제하기' }, { label: '결제하지 않기' }] } };
    handler = (p) => (p.json.includes('request_access 를 먼저') ? toolReply([access]) : toolReply([pay]));
    const { taskId } = await seedTask(e, userId, [pay]);
    await runTask({ ...deps(), permission: { maxHolding: 0 } }, taskId);
    expect(await requestsOf(taskId)).toMatchObject([{ kind: 'vault', vault: { form: 'access' } }]);
  });

  it('대화 차례는 비밀 목록(값 없이)을 프롬프트에 넣고 request_access 를 보인다', async () => {
    const { userId, itemId } = await userWithItem();
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    for (const on of [true, false]) {
      let seen: Prompt | undefined;
      const { router } = scriptedRouter((p) => ((seen ??= p), textReply('네')));
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '안녕' }, clientId: `v${on}` });
      await createTurnRunner(router, { vault: on, computerQueue: { enqueue: async () => {} } })({ db: e.t.db, redis: e.redis }, userId, message.id);
      expect(seen!.system.includes(itemId)).toBe(on);
      expect(seen!.tools.includes('request_access')).toBe(on);
      expect(seen!.tools).not.toContain('vault_fill');
      // 지시문이 없는 도구를 부르라고 하지 않는다(#286).
      expect(seen!.system).not.toContain('request_login 을 부른다');
      expect(seen!.system).not.toContain('vault_fill 로 넣고');
      expect(seen!.system.includes('로그인 카드를 띄워 달라면 그 사이트를 browser_open 으로 연다')).toBe(on);
      expect(seen!.json).not.toContain(PASSWORD);
    }
  });

  it('대화에서 request_secret 을 부르면 작업에 넘긴다', async () => {
    const { userId } = await userWithItem();
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    const { router } = scriptedRouter(() => toolReply([{ id: 's1', name: 'request_secret', input: { label: '가짜 값', anywhere: true } }]));
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '가짜 값 맡길게' }, clientId: 'secret' });
    const queued: unknown[] = [];
    await createTurnRunner(router, { vault: true, computerQueue: { enqueue: async (j) => void queued.push(j) } })({ db: e.t.db, redis: e.redis }, userId, message.id);
    expect(queued).toHaveLength(1);
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, userId))).toHaveLength(1);
  });
});
