import { randomBytes } from 'node:crypto';
import { isNull, and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeVaultComputer } from '@pickle/computer/testing';
import { cards, permissionRequests, taskSteps, tasks, vaultCardSites, vaultItems, vaultKeys, vaultOneTime } from '@pickle/db';
import { permissionChannel } from '@pickle/events';
import { cardSiteBindBytes, itemBindBytes } from '@pickle/vault';
import { deviceKeys, fakeRecord, FakeSecretVault, signed } from '@pickle/vault/testing';
import { closeOrphanCodeWaits } from '../../src/run/recovery.js';
import { taskRunLock } from '../../src/run/userLocks.js';
import { startWorkers } from '../../src/workers.js';
import { resumeTask, runTask, type TaskDeps } from '../../src/run/task.js';
import { CARD_REJECTED_TEXT } from '@pickle/core/purchase/vaultInput.js';
import { StubPaymentWallet } from '@pickle/core/purchase/wallet.js';
import { NEEDS_PERMISSION_TEXT, WRONG_FIELD_TEXT } from '../../src/purchase/vaultFill.js';
import { CODE_BUSY_TEXT } from '@pickle/core/task/permission.js';
import { FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

/** 누가 봐도 가짜인 값. */
const CARD = 'fake-card-number-not-real';
const TOTP = 'fake-totp-not-real';
const CODE = 'fake-code-not-real';
const keys = deviceKeys(randomBytes(32));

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
const scripted = scriptedRouter((p, n) => handler(p, n), '💳 결제');
const deps = (over: Partial<NonNullable<TaskDeps['permission']>> = {}): TaskDeps => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, vault, vaultRetryMs: 0, permission: { maxHolding: 0, ...over } });

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const requestsOf = (taskId: string) => e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(asc(permissionRequests.createdAt));
const stepsOf = async (taskId: string) => (await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq))).map((s) => s.tool);
const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const releases = () => vault.calls.filter((c) => c.method === 'release');
// 카드는 바뀔 때 행이 뒤로 밀려 순서 없이 읽으면 앞 카드가 끝에 온다. 마지막 요청의 카드를 고른다.
const inputCard = async (taskId: string) => {
  const last = (await requestsOf(taskId)).at(-1)!.id;
  return (await e.t.db.select().from(cards).where(eq(cards.requestId, last)))[0]!.state;
};

async function newUser() {
  const userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: keys.keyId, signPk: keys.signPk.toString('base64url'), logPk: keys.logPk.toString('base64url') });
  return userId;
}
const record = (userId: string) => fakeRecord({ id: `fake-record-${randomBytes(4).toString('hex')}`, userId, keyId: keys.keyId });
async function addCard(userId: string) {
  const r = record(userId);
  const [item] = await e.t.db.insert(vaultItems).values({ userId, keyId: keys.keyId, kind: 'card', record: r, cardLast4: '0000', cardExp: '01/99', cardHolder: 'FAKE' }).returning({ id: vaultItems.id });
  vault.put(userId, r.id, 'card_number', CARD);
  vault.put(userId, r.id, 'card_cvc', 'fake-cvc');
  return { itemId: item!.id, recordId: r.id };
}

type Call = { id: string; name: string; input: Record<string, unknown> };
const fill = (id: string, item: string, field: string, purchase?: unknown): Call => ({ id, name: 'vault_fill', input: { refs: ['e2'], item, field, ...(purchase ? { purchase } : {}) } });
const PURCHASE = { title: '가짜 상품', lines: ['1,000원'] };

/** 차례대로 `calls` 를 부르고 마치는 모델. */
const script = (...calls: Call[][]) => {
  let n = 0;
  handler = () => (n < calls.length ? toolReply(calls[n++]!) : textReply('마쳤어요'));
};

/** api 가 카드에 답할 때 하는 일. */
async function answer(requestId: string, result: string, itemId?: string) {
  const [r] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, requestId));
  await e.t.db.update(permissionRequests).set({ status: 'answered', answeredBy: 'app', answeredAt: new Date(), vault: { ...(r!.vault as object), result, ...(itemId ? { itemId } : {}) } as never }).where(eq(permissionRequests.id, requestId));
  await e.redis.publish(permissionChannel(r!.taskId), 'x');
}
const confirm = async (userId: string, card: { itemId: string; recordId: string }, chain: string[]) =>
  e.t.db.insert(vaultCardSites).values({ itemId: card.itemId, chain, bind: signed(keys, '', cardSiteBindBytes({ userId, recordId: card.recordId, chain })).sig, confirmedAt: new Date() });

async function start(userId: string) {
  computer.screen = new FakeVaultComputer();
  vault.calls.length = 0;
  return (await seedTask(e, userId, [SEARCH])).taskId;
}

describe('카드를 넣는 곳', () => {
  it('처음 넣는 곳이면 아무것도 풀지 않고 확인 카드를 띄우며, 같은 응답의 남은 호출은 실행하지 않는다. 확인하면 다시 불러 넣는다', async () => {
    const userId = await newUser();
    const card = await addCard(userId);
    const taskId = await start(userId);
    script([fill('f1', card.itemId, 'card_number', PURCHASE), fill('f2', card.itemId, 'card_cvc')], [fill('f3', card.itemId, 'card_number')]);
    await runTask(deps(), taskId);

    expect(releases()).toHaveLength(0);
    const [request] = await requestsOf(taskId);
    expect(request).toMatchObject({ title: '처음 넣는 곳이에요', vault: { form: 'card_site', site: 'shop.example', itemId: card.itemId, recordId: card.recordId, chain: ['shop.example'], purchase: PURCHASE } });
    expect(await inputCard(taskId)).toMatchObject({ form: 'card_site', cardLast4: '0000', chain: ['shop.example'], purchase: PURCHASE });
    expect(await stepsOf(taskId)).toEqual(['browser_open', 'vault_confirm']);

    await confirm(userId, card, ['shop.example']);
    await answer(request!.id, 'confirmed');
    await resumeTask(deps(), taskId, request!.id);

    const resumed = scripted.seen.find((p) => p.json.includes('[재개]'))!.json;
    expect(resumed).toContain('승인된 구매 내용: 「가짜 상품」');
    expect(resumed).toContain('카드를 넣는 곳의 확인을 먼저 받느라');
    expect(releases()).toHaveLength(1);
    expect(computer.screen.filled.map((f) => f.value)).toEqual([CARD]);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect(scripted.seen.map((p) => p.json).join()).not.toContain(CARD);
  });

  it('접근이 꺼져 있으면 확인 카드를 띄우기 전에 request_access 를 알린다(#316)', async () => {
    const userId = await newUser();
    const card = await addCard(userId);
    const taskId = await start(userId);
    script([fill('f1', card.itemId, 'card_number', PURCHASE)]);
    vault.off.add(userId);
    await runTask(deps(), taskId);
    vault.off.delete(userId);
    expect(await requestsOf(taskId)).toHaveLength(0);
    expect(releases()).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json).toContain('request_access 를 부른다');
  });

  it('확인한 곳에 purchase 를 담으면 풀지 않고, 체인이 다르거나 서명이 틀리면 다시 묻고, kind·field 가 다르면 거절한다', async () => {
    const userId = await newUser();
    const card = await addCard(userId);
    await confirm(userId, card, ['shop.example']);

    let taskId = await start(userId);
    script([fill('f1', card.itemId, 'card_number', PURCHASE)], [fill('f2', card.itemId, 'password')], [fill('f3', card.itemId, 'value')]);
    await runTask(deps(), taskId);
    expect(releases()).toHaveLength(0);
    const last = scripted.seen.at(-1)!;
    expect(last.json).toContain(NEEDS_PERMISSION_TEXT);
    expect(last.json.split(WRONG_FIELD_TEXT)).toHaveLength(3);
    expect(last.system).toContain('확인한 곳: 「shop.example」');

    taskId = await start(userId);
    computer.screen.page.chain = ['other.example', 'shop.example'];
    script([fill('f1', card.itemId, 'card_number')]);
    await runTask(deps(), taskId);
    expect(releases()).toHaveLength(0);
    expect(await requestsOf(taskId)).toMatchObject([{ status: 'open', vault: { chain: ['other.example', 'shop.example'] } }]);

    await e.t.db.update(vaultCardSites).set({ bind: 'fake-bad-signature' }).where(eq(vaultCardSites.itemId, card.itemId));
    taskId = await start(userId);
    script([fill('f1', card.itemId, 'card_number')]);
    await runTask(deps(), taskId);
    expect(releases()).toHaveLength(0);
    expect(await requestsOf(taskId)).toHaveLength(1);
  });

  it('넣지 않기로 한 곳은 그 작업에서 어느 카드로도 다시 묻지 않는다', async () => {
    const userId = await newUser();
    const first = await addCard(userId);
    const second = await addCard(userId);
    const taskId = await start(userId);
    script([fill('f1', first.itemId, 'card_number')], [fill('f2', second.itemId, 'card_number')]);
    await runTask(deps(), taskId);
    const [request] = await requestsOf(taskId);
    await answer(request!.id, 'dismissed');
    await resumeTask(deps(), taskId, request!.id);

    expect(await requestsOf(taskId)).toHaveLength(1);
    expect(releases()).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json.split(CARD_REJECTED_TEXT)).toHaveLength(3);
  });
});

describe('거절한 결제(#324)', () => {
  it('「넣지 않기」로 끝낸 작업은 「하지 못했어요」가 아니라 「그만뒀어요」다', async () => {
    const userId = await newUser();
    const { itemId } = await addCard(userId);
    const taskId = await start(userId);
    script([fill('f1', itemId, 'card_number')], [{ id: 'd1', name: 'end_declined', input: {} }]);
    await runTask(deps(), taskId);
    const [request] = await requestsOf(taskId);
    await answer(request!.id, 'dismissed');
    await resumeTask(deps(), taskId, request!.id);

    const [card] = await e.t.db.select().from(cards).where(and(eq(cards.taskId, taskId), isNull(cards.requestId)));
    expect(card!.state).toMatchObject({ status: 'succeeded', declined: true });
    expect(card!.state).not.toHaveProperty('unable');
  });
});

describe('입력 카드', () => {
  it('request_card 는 저장한 카드의 끝 네 자리를, request_secret 은 지금 화면의 사이트를 싣는다', async () => {
    const userId = await newUser();
    const taskId = await start(userId);
    script([{ id: 'c1', name: 'request_card', input: {} }], [{ id: 's1', name: 'request_secret', input: { label: '결제 비밀번호' } }]);
    await runTask(deps(), taskId);
    const [asked] = await requestsOf(taskId);
    const card = await addCard(userId);
    await answer(asked!.id, 'saved', card.itemId);
    await resumeTask(deps(), taskId, asked!.id);
    expect(scripted.seen.at(-1)!.json).toContain(`saved: ${card.itemId}, 끝 네 자리 0000`);
    expect((await requestsOf(taskId))[1]).toMatchObject({ title: '결제 비밀번호', vault: { form: 'secret', site: 'shop.example', label: '결제 비밀번호', once: false } });
  });

  it('request_code: 답하면 넣고 지운다. 내리면 카드가 expired 가 되고, 자리가 없으면 띄우지 않는다', async () => {
    const userId = await newUser();
    const code = { id: 'c1', name: 'request_code', input: {} };
    let taskId = await start(userId);
    script([code]);
    await runTask(deps({ holdSeconds: 0 }), taskId);
    const [expired] = await requestsOf(taskId);
    expect(expired).toMatchObject({ status: 'answered', vault: { form: 'code', result: 'expired' } });
    expect(await inputCard(taskId)).toMatchObject({ status: 'expired' });
    script();
    await resumeTask(deps(), taskId, expired!.id);
    expect(scripted.seen.at(-1)!.json).toContain('인증 화면이 사라졌다');

    taskId = await start(userId);
    script([code]);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await runTask(deps({ maxCodeHolding: 0 }), taskId);
    expect(warned.mock.calls.map(([line]) => JSON.parse(line as string) as unknown)).toContainEqual({ level: 'warn', event: 'tool_call_failed', taskId, tool: 'request_code', reason: 'code_slot_taken' });
    warned.mockRestore();
    expect(await requestsOf(taskId)).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json).toContain(CODE_BUSY_TEXT);

    taskId = await start(userId);
    const oneTimeId = `fake-once-${randomBytes(4).toString('hex')}`;
    let n = 0;
    handler = () => (++n === 1 ? toolReply([code]) : n === 2 ? toolReply([fill('f1', oneTimeId, 'value')]) : textReply('확인했어요'));
    const running = runTask(deps(), taskId);
    let open;
    while (!(open = (await requestsOf(taskId))[0])) await new Promise((resolve) => setImmediate(resolve));
    await e.t.db.insert(vaultOneTime).values({ id: oneTimeId, userId, taskId, keyId: keys.keyId, label: '인증번호', site: 'shop.example', expiresAt: new Date(Date.now() + 60_000) });
    vault.put(userId, oneTimeId, 'value', CODE);
    await answer(open.id, 'ready', oneTimeId);
    await running;
    expect(computer.screen.filled).toMatchObject([{ value: CODE, target: { allowPlain: true, sites: ['shop.example'] } }]);
    expect(vault.calls.filter((c) => c.method === 'discard')).toHaveLength(1);
    expect(await e.t.db.select().from(vaultOneTime).where(eq(vaultOneTime.userId, userId))).toHaveLength(0);
  });

  it('맡긴 인증번호의 기록은 앞에 표시를 두고, 틀려 다시 띄운 카드는 까닭과 보낸 곳을 싣는다(#286)', async () => {
    const userId = await newUser();
    const oneTimeId = `fake-once-${randomBytes(4).toString('hex')}`;
    const taskId = await start(userId);
    const ask = (wrong: boolean) => ({ id: wrong ? 'c2' : 'c1', name: 'request_code', input: { channel: 'sms', wrong } });
    script([ask(false)], [fill('f1', oneTimeId, 'value')], [ask(true)]);
    const running = runTask({ ...deps(), permission: { maxHolding: 100, slots: 101 } }, taskId);
    const opened = async (n: number) => {
      let rows;
      while ((rows = await requestsOf(taskId)).length < n) await new Promise((resolve) => setImmediate(resolve));
      return rows[n - 1]!;
    };
    const first = await opened(1);
    expect(await inputCard(taskId)).toMatchObject({ form: 'code', channel: 'sms' });
    expect(await inputCard(taskId)).not.toHaveProperty('reason');
    await e.t.db.insert(vaultOneTime).values({ id: oneTimeId, userId, taskId, keyId: keys.keyId, label: '인증번호', site: 'shop.example', expiresAt: new Date(Date.now() + 60_000) });
    vault.put(userId, oneTimeId, 'value', CODE);
    await answer(first.id, 'ready', oneTimeId);
    const second = await opened(2);
    expect(await inputCard(taskId)).toMatchObject({ form: 'code', reason: 'wrong_code', channel: 'sms' });
    await answer(second.id, 'dismissed');
    await running;
    expect(releases().at(-1)!.args).toMatchObject({ context: '[인증번호] 「맛집 조사」 작업에서 shop.example에 저장한 값을 넣음' });
    expect(vault.calls.find((c) => c.method === 'discard')!.args).toMatchObject({ context: '[인증번호] 맡긴 값을 쓴 뒤 지움' });
  });

  it('totp 는 묻지 않고 넣고, 작업이 끝나면 남은 맡긴 값을 지운다', async () => {
    const userId = await newUser();
    const password = record(userId);
    const totp = record(userId);
    const bind = signed(keys, '', itemBindBytes({ userId, recordIds: [password.id, totp.id], sites: ['shop.example'], allowPlain: false })).sig;
    const [item] = await e.t.db.insert(vaultItems).values({ userId, keyId: keys.keyId, kind: 'login', site: 'shop.example', username: 'fake-user', record: password, totpRecord: totp, bind }).returning({ id: vaultItems.id });
    vault.put(userId, totp.id, 'totp', TOTP);
    const taskId = await start(userId);
    await e.t.db.insert(vaultOneTime).values({ id: `fake-left-${taskId}`, userId, taskId, keyId: keys.keyId, label: '가짜', site: 'shop.example', expiresAt: new Date(Date.now() + 60_000) });
    script([fill('f1', item!.id, 'totp')]);
    await runTask(deps(), taskId);
    expect(computer.screen.filled.map((f) => f.value)).toEqual([TOTP]);
    expect(await requestsOf(taskId)).toHaveLength(0);
    expect(await e.t.db.select().from(vaultOneTime).where(eq(vaultOneTime.taskId, taskId))).toHaveLength(0);
  });
});

describe('인증번호를 기다리던 worker 가 끊긴 뒤', () => {
  const code = { id: 'c1', name: 'request_code', input: {} };
  const opened = async (taskId: string) => {
    for (;;) {
      if ((await taskRow(taskId)).status === 'awaiting_permission') return (await requestsOf(taskId))[0]!;
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  /** 다시 뜬 worker. `done` 은 첫 컴퓨터 job 이 끝나면 풀린다. */
  const boot = () => {
    let end = () => {};
    const done = new Promise<void>((resolve) => (end = resolve));
    const workers = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, router: scripted.router, computer, vault, vaultRetryMs: 0, resumeQueue: e.queues.computerQueue, onComputerJob: (_, phase) => void (phase === 'end' && end()) });
    return { workers, done };
  };
  const resumesWithExpiredCard = async (taskId: string) => {
    expect(await inputCard(taskId)).toMatchObject({ status: 'expired' });
    expect((await requestsOf(taskId))[0]).toMatchObject({ status: 'answered', vault: { result: 'expired' } });
  };

  it('배포로 내려가면(SIGTERM) 카드를 만료로 닫고, 다시 뜬 worker 가 잇는다', async () => {
    const userId = await newUser();
    const taskId = await start(userId);
    script([code]);
    const first = boot();
    await e.queues.computerQueue.enqueue(taskId, userId);
    await opened(taskId);
    await first.workers.close();
    await resumesWithExpiredCard(taskId);

    const second = boot();
    await second.done;
    await second.workers.close();
    expect(scripted.seen.at(-1)!.json).toContain('인증 화면이 사라졌다');
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
  });

  it('죽었으면 그 worker 의 잠금이 풀린 뒤에 카드를 닫고 이어 가며, 새 카드로 다시 묻는다', async () => {
    const userId = await newUser();
    const taskId = await start(userId);
    script([code], [{ ...code, id: 'c2' }]);
    // 죽은 worker: 알림을 듣지 않고 기다리기만 한다.
    const deaf = Object.assign(e.redis.duplicate(), { duplicate: () => ({ on() {}, subscribe: async () => {}, disconnect() {} }) });
    const stop = new AbortController();
    const dead = runTask({ ...deps({ maxHolding: 1 }), redis: deaf as never, stop: stop.signal }, taskId);
    await opened(taskId);
    const sweep = () => closeOrphanCodeWaits({ db: e.t.db, redis: e.redis, lock: taskRunLock(e.redis, e.prefix), queue: e.queues.computerQueue });
    const lockKey = `${e.prefix}:task-lock:${taskId}`;
    await e.redis.set(lockKey, 'fake-dead-worker');
    expect(await sweep()).toEqual([]);
    await e.redis.del(lockKey);
    expect(await sweep()).toEqual([taskId]);
    await resumesWithExpiredCard(taskId);

    const next = boot();
    while ((await requestsOf(taskId)).length < 2) await new Promise((resolve) => setImmediate(resolve));
    expect((await requestsOf(taskId))[1]).toMatchObject({ status: 'open', vault: { form: 'code' } });
    expect(scripted.seen.at(-1)!.json).toContain('인증 화면이 사라졌다');
    await next.workers.close();
    stop.abort();
    await dead;
    deaf.disconnect();
  });
});

describe('한 구매에 허락은 한 번', () => {
  const payAsk = (id: string, amount = '1,000원', card?: string): Call => ({
    id,
    name: 'ask_permission',
    input: { emoji: '🛒', title: '가짜 상품을 결제할까요?', rows: [{ label: '합계', value: amount }, ...(card ? [{ label: '결제 카드', value: card }] : [])], options: [{ label: '결제하기' }, { label: '그만두기', declines: true }] },
  });
  /** 사용자가 허락 카드의 버튼을 누른 것. */
  async function press(taskId: string, optionId = 'o1') {
    const open = (await requestsOf(taskId)).find((r) => r.status === 'open')!;
    await e.t.db.update(permissionRequests).set({ status: 'answered', optionId, answerText: '버튼', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.id, open.id));
    await e.redis.publish(permissionChannel(taskId), 'x');
    await resumeTask(deps(), taskId, open.id);
  }
  /** 확인 카드에 「이곳에 넣기」로 답한 것. */
  async function confirmSite(taskId: string, userId: string, card: { itemId: string; recordId: string }) {
    const open = (await requestsOf(taskId)).find((r) => r.status === 'open')!;
    await confirm(userId, card, ['shop.example']);
    await answer(open.id, 'confirmed');
    await resumeTask(deps(), taskId, open.id);
  }
  const kinds = async (taskId: string) => (await requestsOf(taskId)).map((r) => r.kind);

  it('확인 카드로 승인했으면 허락 카드를 다시 띄우지 않는다. 그래도 또 물으면 띄운다', async () => {
    const userId = await newUser();
    const card = await addCard(userId);
    const taskId = await start(userId);
    script([fill('f1', card.itemId, 'card_number', PURCHASE)], [fill('f2', card.itemId, 'card_number')], [payAsk('p1')], [payAsk('p2')]);
    await runTask(deps(), taskId);
    await confirmSite(taskId, userId, card);

    expect(await kinds(taskId)).toEqual(['vault', 'permission']);
    expect(scripted.seen.at(-1)!.json).toContain('카드를 띄우지 않았다. 이 작업에서 이미 구매 허락을 받았다: 「가짜 상품」');
    expect(releases()).toHaveLength(1);
  });

  it('허락을 먼저 받았으면 확인 카드는 주소만 묻고, 확인된 곳에 purchase 를 담아도 넣는다', async () => {
    const userId = await newUser();
    const card = await addCard(userId);
    const taskId = await start(userId);
    script([payAsk('p1')], [fill('f1', card.itemId, 'card_number', PURCHASE)], [fill('f2', card.itemId, 'card_number', PURCHASE)]);
    await runTask(deps(), taskId);
    await press(taskId);
    expect((await requestsOf(taskId))[1]).toMatchObject({ status: 'open', vault: { form: 'card_site', purchase: null } });
    await confirmSite(taskId, userId, card);

    expect(await kinds(taskId)).toEqual(['permission', 'vault']);
    expect(releases()).toHaveLength(1);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
  });

  it.each([
    ['금액이 달라졌으면', 'o1', { ...PURCHASE, lines: ['2,000원'] }],
    ['거절했으면', 'o2', PURCHASE],
  ])('%s 확인 카드가 구매를 다시 묻고, 확인된 곳에서는 넣지 않는다', async (_, option, purchase) => {
    const userId = await newUser();
    const card = await addCard(userId);
    let taskId = await start(userId);
    script([payAsk('p1')], [fill('f1', card.itemId, 'card_number', purchase)]);
    await runTask(deps(), taskId);
    await press(taskId, option);
    expect((await requestsOf(taskId))[1]).toMatchObject({ vault: { form: 'card_site', purchase } });

    await confirm(userId, card, ['shop.example']);
    taskId = await start(userId);
    script([payAsk('p1')], [fill('f2', card.itemId, 'card_number', purchase)]);
    await runTask(deps(), taskId);
    await press(taskId, option);
    expect(scripted.seen.at(-1)!.json).toContain(NEEDS_PERMISSION_TEXT);
    expect(releases()).toHaveLength(0);
  });

  it('간편결제를 고른 결제에는 확인한 곳이어도 저장한 카드를 넣지 않는다', async () => {
    const userId = await newUser();
    const card = await addCard(userId);
    await confirm(userId, card, ['shop.example']);
    const wallet = new StubPaymentWallet();
    await wallet.connect(userId);
    const taskId = await start(userId);
    script([payAsk('p1')], [fill('f1', card.itemId, 'card_number')]);
    await runTask({ ...deps(), wallet }, taskId);
    const [open] = await requestsOf(taskId);
    await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: 'o3', answerText: '버튼', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.id, open!.id));
    await resumeTask({ ...deps(), wallet }, taskId, open!.id);

    expect(scripted.seen.at(-1)!.json).toContain('저장한 카드를 넣지 않았다');
    expect(releases()).toHaveLength(0);
  });

  const click = (id: string, ref: string): Call => ({ id, name: 'browser_click', input: { ref } });
  const read: Call = { id: 'r1', name: 'browser_read', input: {} };
  const SNAPSHOT = ['- button "결제하기" [ref=e9]', '- button "확인" [ref=e3]', '- radio "카드 결제" [ref=e4]'].join('\n');
  /** 단추가 있는 결제 화면. `receipt` 는 누른 뒤에 새로 뜨는 주문 번호. */
  async function payPage<T>(run: () => Promise<T>, receipt?: string): Promise<T> {
    const before = computer.outcome;
    computer.outcome = (tool, input) => ({ ...before(tool, input), ...(tool === 'browser_read' ? { text: SNAPSHOT } : {}), ...(tool === 'browser_click' && receipt ? { receipts: [receipt] } : {}) });
    try {
      return await run();
    } finally {
      computer.outcome = before;
    }
  }
  /** 확인한 곳에서: 화면을 읽고 구매를 허락받은 뒤 `calls` 를 부른다. */
  async function approvedThen(calls: Call[], receipt?: string) {
    const userId = await newUser();
    const card = await addCard(userId);
    await confirm(userId, card, ['shop.example']);
    const taskId = await start(userId);
    const pay = (id: string) => fill(id, card.itemId, 'card_number', PURCHASE);
    script([read], [payAsk('p1')], ...calls.map((c) => [c.name === 'vault_fill' ? pay(c.id) : c]));
    await payPage(async () => {
      await runTask(deps(), taskId);
      await press(taskId);
    }, receipt);
    return { taskId, pay };
  }
  const PAY: Call = { id: 'v', name: 'vault_fill', input: {} };

  it.each([
    ['카드를 넣고 누른 뒤', [{ ...PAY, id: 'v1' }, click('b1', 'e3')], undefined, 1],
    ['카드를 넣지 않고 결제 단추를 누른 뒤', [click('b1', 'e9')], undefined, 0],
    ['무엇인지 모르는 것을 누른 뒤', [click('b1', 'e77')], undefined, 0],
    ['주문 번호가 새로 뜬 뒤', [click('b1', 'e3')], '주문 번호 P-1', 0],
  ])('%s의 두 번째 구매는 허락을 다시 받고, 다시 떠도 앞 승인은 살아나지 않는다', async (_, first, receipt, filled) => {
    const second = [{ ...payAsk('p2'), input: { ...(payAsk('p2').input as object), previous: 'another' } }, { ...PAY, id: 'v2' }];
    const { taskId } = await approvedThen([...first, ...second], receipt);
    expect(await kinds(taskId)).toEqual(['permission', 'permission']);

    await press(taskId, 'o2');
    expect(scripted.seen.at(-1)!.json).toContain(NEEDS_PERMISSION_TEXT);
    expect(releases()).toHaveLength(filled);
  });

  const rowsOf = async (taskId: string) => (await requestsOf(taskId)).at(-1)!.rows as Array<{ label: string; value: string }>;
  const after = (more: object) => ({ ...payAsk('p2'), input: { ...(payAsk('p2').input as object), ...more } });

  it('누른 결제와 같은 것을 까닭 없이 다시 물으면 카드를 띄우지 않는다', async () => {
    const { taskId } = await approvedThen([click('b1', 'e9'), payAsk('p2')]);
    expect(await kinds(taskId)).toEqual(['permission']);
    expect(scripted.seen.at(-1)!.json).toContain('결제 단추를 이미 한 번 눌렀다');
  });

  it('실패해서 다시 묻는 카드에는 앞의 결제가 실패했다는 줄과 까닭이 함께 보인다', async () => {
    const { taskId } = await approvedThen([click('b1', 'e9'), after({ previous: 'failed', failure: '카드 정보가 맞지 않아요' })]);
    expect(await rowsOf(taskId)).toContainEqual({ label: '앞의 결제', value: '앞의 결제가 실패했어요: 카드 정보가 맞지 않아요' });
  });

  it('누른 적이 없으면 실패했다고 적지 않는다', async () => {
    const { taskId } = await approvedThen([after({ previous: 'failed', failure: '카드 정보가 맞지 않아요', rows: [{ label: '합계', value: '2,000원' }, { label: '앞의 결제', value: '앞의 결제가 실패했어요' }] })]);
    expect((await rowsOf(taskId)).map((r) => r.label)).not.toContain('앞의 결제');
  });

  it('결제를 누르기 전에 다시 넣는 것은 같은 결제다', async () => {
    const reopen: Call = { id: 'o1', name: 'browser_open', input: SEARCH.input };
    const { taskId } = await approvedThen([click('b0', 'e3'), click('b1', 'e4'), { ...PAY, id: 'v1' }, click('b2', 'e4'), reopen, { ...PAY, id: 'v2' }, payAsk('p2')]);
    expect(releases()).toHaveLength(2);
    expect(await kinds(taskId)).toEqual(['permission']);
    expect(scripted.seen.at(-1)!.json).toContain('이 작업에서 이미 구매 허락을 받았다');
  });

  it('지워진 카드를 적은 허락 카드는 띄우지 않고, 저장한 카드가 없다고 모델에게 알린다', async () => {
    const userId = await newUser();
    const taskId = await start(userId);
    script([payAsk('p1', '1,000원', '저장한 카드 끝 1111')]);
    const from = scripted.seen.length;
    await runTask(deps(), taskId);
    expect(await requestsOf(taskId)).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json).toContain('저장한 카드 가운데 끝 1111 은 없다');
    expect(scripted.seen[from]!.system).toContain('지금 저장한 카드는 없다');

    await addCard(userId);
    const saved = await start(userId);
    script([payAsk('p2', '1,000원', '저장한 카드 끝 0000')]);
    await runTask(deps(), saved);
    expect(await requestsOf(saved)).toHaveLength(1);
    expect(scripted.seen.at(-1)!.system).not.toContain('지금 저장한 카드는 없다');
  });
});

describe('거절한 입력 카드(#333)', () => {
  const note: Call = { id: 'n1', name: 'browser_click', input: {} };
  const declinedOf = async (taskId: string) => ((await e.t.db.select().from(cards).where(eq(cards.taskId, taskId))).find((c) => !c.requestId)!.state as { declined?: boolean }).declined === true;
  /** 카드를 띄울 때까지 돌리고, ✕ 로 답한 뒤 이어 간다. */
  async function refuse(userId: string, taskId: string) {
    await runTask(deps(), taskId);
    const request = (await requestsOf(taskId))[0]!;
    await answer(request.id, 'dismissed');
    await resumeTask(deps(), taskId, request.id);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    return request;
  }

  it.each(['access', 'login', 'card', 'secret', 'card_site'] as const)('%s 카드를 거절하고 아무것도 하지 않으면 「그만뒀어요」다', async (form) => {
    const userId = await newUser();
    const card = await addCard(userId);
    const taskId = await start(userId);
    if (form === 'access') vault.off.add(userId);
    script([form === 'card_site' ? fill('f1', card.itemId, 'card_number', PURCHASE) : { id: 'i1', name: `request_${form}`, input: form === 'secret' ? { label: '결제 비밀번호' } : {} }]);
    expect((await refuse(userId, taskId)).vault).toMatchObject({ form });
    vault.off.delete(userId);
    expect(await declinedOf(taskId)).toBe(true);
  });

  // 인증번호 카드는 컨테이너를 쥔 채 답을 받는다.
  it('code 카드를 거절하고 아무것도 하지 않으면 「그만뒀어요」다', async () => {
    const userId = await newUser();
    const taskId = await start(userId);
    script([{ id: 'i1', name: 'request_code', input: {} }]);
    const running = runTask(deps({ maxHolding: 100, slots: 101 }), taskId);
    let open;
    while (!(open = (await requestsOf(taskId))[0])) await new Promise((resolve) => setImmediate(resolve));
    await answer(open.id, 'dismissed');
    await running;
    expect(await declinedOf(taskId)).toBe(true);
  });

  it('접근 카드를 거절해도 그 뒤 할 수 있는 일을 마저 했으면 「완료」다', async () => {
    const userId = await newUser();
    const taskId = await start(userId);
    vault.off.add(userId);
    script([{ id: 'i1', name: 'request_access', input: {} }], [note]);
    await refuse(userId, taskId);
    vault.off.delete(userId);
    expect(await stepsOf(taskId)).toContain('browser_click');
    expect(await declinedOf(taskId)).toBe(false);
  });
});
