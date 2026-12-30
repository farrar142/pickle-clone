import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Press } from '@pickle/computer';
import { permissionRequests, permissionRules, pickles } from '@pickle/db';
import { permissionChannel } from '@pickle/events';
import { judgePress, PAY_APPROVAL_TEXT, PAY_DECLINED_TEXT, spendIfDone } from '@pickle/core/purchase/payGate.js';
import { runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const PAGE = ['주문하기', '결제하기', '송금하기', 'Pay $900', '장바구니 담기'].map((name, i) => `- button "${name}" [ref=e${i + 1}]`).join('\n');
const [ORDER, PAY, SEND, DOLLAR, CART] = ['e1', 'e2', 'e3', 'e4', 'e5'];

type Call = { name: string; input: unknown };
const open = (host: string): Call => ({ name: 'browser_open', input: { url: `https://${host}/` } });
const click = (ref: string): Call => ({ name: 'browser_click', input: { ref } });
const ask = (amount: string, verb = '결제'): Call => ({ name: 'ask_permission', input: { emoji: '🛒', title: `${verb}할까요?`, rows: [{ label: '금액', value: amount }], options: [{ label: `${verb}하기` }, { label: '그만두기', declines: true }] } });

async function userAt(autonomy: string) {
  const userId = await newSettingUser(e);
  await e.t.db.insert(pickles).values({ userId, name: '콩이', autonomy }).onConflictDoUpdate({ target: pickles.userId, set: { autonomy } });
  return userId;
}

/** 모델이 `calls` 를 차례로 부른다. 카드는 `answers` 차례대로 답한다. */
async function flow(calls: Call[], answers: Array<'yes' | 'no'> = ['yes'], setup: (c: FakeComputer) => void = () => {}) {
  const computer = new FakeComputer();
  let at = 'https://shop.example/';
  computer.outcome = (tool, input) => {
    if (tool === 'browser_open') at = (input as { url: string }).url;
    return { ok: true, label: `${tool} 했어요`, text: PAGE, pageUrl: at };
  };
  setup(computer);
  const ids = (i: number) => `k${i + 1}`;
  const scripted = scriptedRouter((p) => {
    const next = calls.findIndex((_, i) => !p.json.includes(`"${ids(i)}"`));
    return next < 0 ? textReply('끝') : toolReply([{ id: ids(next), ...calls[next]! }]);
  }, '🛒 주문');
  const userId = await userAt('ask_always');
  const { taskId } = await seedTask(e, userId, [{ id: 'k0', ...open('shop.example') }] as never);
  let cards = 0;
  const answer = async () => {
    const yes = answers[cards++] === 'yes';
    const [row] = (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId))).filter((r) => r.status === 'open');
    await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: yes ? 'o1' : 'o2', answerText: yes ? '승인' : '그만두기', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.id, row!.id));
    await e.redis.publish(permissionChannel(taskId), 'x');
  };
  await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, permission: { maxHolding: 100, slots: 101 }, push: { sendTaskDone: async () => {}, sendTaskFinished: async () => {}, sendPermissionRequest: async () => void answer() } as never }, taskId);
  const pressed = computer.runs.filter((r) => r.tool === 'browser_click').map((r) => (r.input as { ref: string }).ref);
  return { pressed, cards, last: scripted.seen.at(-1)!.json };
}

describe('결제 흐름', () => {
  it('2단계 결제는 승인 하나로 지나가고, 같은 버튼은 두 번 누르지 않는다', async () => {
    const { pressed, cards } = await flow([ask('12,000원'), click(ORDER), click(CART), click(PAY), click(PAY)]);
    expect(pressed).toEqual([ORDER, CART, PAY]);
    expect(cards).toBe(1);
  });

  it('송금도 승인하면 누른다', async () => {
    expect((await flow([ask('50,000원', '송금'), click(SEND)])).pressed).toEqual([SEND]);
  });

  it('요소를 못 찾은 실패는 승인을 쓰지 않는다', async () => {
    const { pressed } = await flow([ask('12,000원'), click(PAY), click(PAY)], ['yes'], (c) => (c.missNext = true));
    expect(pressed).toEqual([PAY]);
  });

  it('다른 사이트에서는 다시 묻는다', async () => {
    const { pressed, cards } = await flow([open('shop.example'), ask('12,000원'), open('other.example'), click(PAY), ask('12,000원'), click(PAY)], ['yes', 'yes']);
    expect(pressed).toEqual([PAY]);
    expect(cards).toBe(2);
  });

  it('통화가 다르면 다시 묻고, 그 금액의 카드를 승인하면 누른다', async () => {
    const { pressed, cards } = await flow([ask('12,000원'), click(DOLLAR), ask('$900'), click(DOLLAR)], ['yes', 'yes']);
    expect(pressed).toEqual([DOLLAR]);
    expect(cards).toBe(2);
  });

  it('거절한 뒤에는 그만두라고 하고, 거듭 누르면 끝낸다', async () => {
    const { pressed, cards, last } = await flow([ask('12,000원'), click(PAY), click(PAY), click(PAY), click(PAY), click(PAY), click(PAY)], ['no']);
    expect(pressed).toEqual([]);
    expect(cards).toBe(1);
    expect(last).toContain(PAY_DECLINED_TEXT);
    // 막힌 것이 세 번 세이면 모델을 더 부르지 않는다.
    expect(last).not.toContain('"k7"');
  });

  it('Enter 보내기도 결제 화면에서는 승인이 있어야 한다', async () => {
    const computer = (c: FakeComputer) => (c.press = () => ({ names: [], pick: false, url: 'https://shop.example/checkout', cardField: true, headings: [], text: '' }));
    const { last } = await flow([{ name: 'browser_type', input: { ref: 'e9', text: '1', submit: true } }], [], computer);
    expect(last).toContain(PAY_APPROVAL_TEXT);
  });
});

describe('판정', () => {
  const press = (over: Partial<Press> = {}): Press => ({ names: ['12,000원 결제하기'], pick: false, url: 'https://shop.example/', cardField: false, headings: [], text: '', ...over });

  async function seeded(autonomy = 'ask_always', rule?: Partial<typeof permissionRules.$inferInsert>) {
    const userId = await userAt(autonomy);
    if (rule) await e.t.db.insert(permissionRules).values({ userId, no: 1, text: '결제는 묻지 말고 해', ...rule });
    const { taskId } = await seedTask(e, userId);
    const judge = (over: { fromCall?: boolean; after?: Date; press?: Partial<Press> } = {}) => judgePress(e.t.db, { userId, taskId, fromCall: over.fromCall ?? false, press: press(over.press), after: over.after ?? null, at: new Date() });
    const approve = (answeredAt = new Date()) =>
      e.t.db.insert(permissionRequests).values({ userId, taskId, callId: `c${answeredAt.getTime()}`, emoji: '🛒', title: '결제할까요?', rows: [{ label: '금액', value: '12,000원' }], options: [{ id: 'o1', label: '결제하기' }], status: 'answered', optionId: 'o1', answeredBy: 'button', answeredAt, holdUntil: answeredAt });
    return { userId, taskId, judge, approve };
  }

  it('예외는 일시 정지·바깥 글·통화에서는 쓰지 않는다', async () => {
    expect(await (await seeded('ask_always', {})).judge()).toBeNull();
    expect(await (await seeded('ask_always', {})).judge({ fromCall: true })).not.toBeNull();
    expect(await (await seeded('ask_always', { pausedAt: new Date() })).judge()).not.toBeNull();
    expect(await (await seeded('ask_always', { tainted: true })).judge()).not.toBeNull();
    // 통화에서 시작한 일은 더 엄한 수준으로 본다.
    expect(await (await seeded('ask_when_needed')).judge()).toBeNull();
    expect(await (await seeded('ask_when_needed')).judge({ fromCall: true })).not.toBeNull();
  });

  it('바꾸는 말 앞의 승인과 직접 조작 앞의 승인은 쓰지 않는다', async () => {
    const changed = await seeded();
    await changed.approve(new Date(Date.now() - 60_000));
    expect(await changed.judge({ after: new Date() })).not.toBeNull();

    const handed = await seeded();
    await handed.approve(new Date(Date.now() - 60_000));
    await e.t.db.insert(permissionRequests).values({ userId: handed.userId, taskId: handed.taskId, callId: 't1', emoji: '✋', title: '직접 해 주세요', rows: [], options: [], kind: 'takeover', takeover: { openedAt: new Date().toISOString() } as never, status: 'answered', answeredBy: 'button', answeredAt: new Date(), holdUntil: new Date() });
    expect(await handed.judge()).not.toBeNull();
    await handed.approve(new Date(Date.now() + 1_000));
    expect(await handed.judge()).toBeNull();
  });

  it('버튼이나 화면의 금액이 승인과 다르면 막는다', async () => {
    const t = await seeded();
    await t.approve();
    expect(await t.judge({ press: { names: ['9,000원 결제하기'] } })).not.toBeNull();
    expect(await t.judge({ press: { names: ['결제하기'], text: '총 결제 금액 9,000원' } })).not.toBeNull();
    expect(await t.judge({ press: { names: ['결제하기'], text: '총 결제 금액 12,000원' } })).toBeNull();
  });

  it('주문이 끝났다고 보이면 승인을 쓴 것이 된다', async () => {
    const t = await seeded();
    await t.approve();
    expect(await t.judge({ press: { names: ['주문하기'] } })).toBeNull();
    await spendIfDone(e.t.db, t.taskId, '- heading "주문이 완료되었습니다"', new Date());
    expect(await t.judge()).not.toBeNull();
  });
});
