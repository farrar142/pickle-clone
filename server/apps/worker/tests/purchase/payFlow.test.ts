import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PayJudgeInput, PayVerdict } from '@pickle/agent';
import { messages, permissionRequests, pickles, taskSteps } from '@pickle/db';
import { permissionChannel } from '@pickle/events';
import { StubPaymentWallet } from '@pickle/core/purchase/wallet.js';
import { PAY_APPROVAL_TEXT, PAY_DECLINED_TEXT, PAY_STOPPED_TEXT } from '@pickle/core/purchase/payGate.js';
import { runTask } from '../../src/run/task.js';
import { FakeComputer, fakePayVerdict, scriptedRouter, seedTask, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

type Call = { name: string; input: unknown };
type Page = { url: string; heading: string; amount: string; buttons: string[] };
const click = (name: string): Call => ({ name: 'browser_click', input: { ref: name } });
const open = (url: string): Call => ({ name: 'browser_open', input: { url } });
const ask = (amount: string, verb = '결제'): Call => ({ name: 'ask_permission', input: { emoji: '🛒', title: `${verb}할까요?`, rows: [{ label: '금액', value: amount }], options: [{ label: `${verb}하기` }, { label: '그만두기', declines: true }] } });

interface Flow {
  calls: Call[];
  answers?: Array<'yes' | 'no' | 'wallet'>;
  wallet?: StubPaymentWallet;
  /** 간편결제를 연결했는가. */
  connected?: boolean;
  autonomy?: string;
  /** 누르면 넘어가는 화면. 이름이 ref 다. */
  pages?: Record<string, Page>;
  say?: (i: PayJudgeInput) => PayVerdict;
  setup?: (c: FakeComputer) => void;
}

/** 모델이 `calls` 를 차례로 부른다. 카드는 `answers` 차례대로 답한다. */
async function flow({ calls, answers = ['yes'], pages = {}, say = fakePayVerdict, setup, wallet, connected = true, autonomy = 'ask_always' }: Flow) {
  const computer = new FakeComputer();
  let at: Page = { url: 'https://shop.example/', heading: '상품', amount: '', buttons: [] };
  const names = calls.flatMap((c) => (c.name === 'browser_click' ? [(c.input as { ref: string }).ref] : []));
  const textOf = (p: Page) => [`- heading "${p.heading}" [ref=h]`, p.amount && `- text "${p.amount}"`, ...[...names, ...p.buttons].map((n) => `- button "${n}" [ref=${n}]`)].filter(Boolean).join('\n');
  computer.outcome = (tool, input) => {
    const to = tool === 'browser_open' ? (input as { url: string }).url : tool === 'browser_click' ? pages[(input as { ref: string }).ref] : undefined;
    if (typeof to === 'string') at = { ...at, url: to };
    else if (to) at = to;
    return { ok: true, label: `${tool} 했어요`, text: textOf(at), pageUrl: at.url };
  };
  computer.press = (_, input) => {
    const ref = (input as { ref: string }).ref;
    return { names: names.includes(ref) ? [ref] : [], pick: false, role: 'button', around: '', title: '', url: at.url, cardField: false, headings: [at.heading], text: textOf(at) };
  };
  setup?.(computer);
  const ids = (i: number) => `k${i + 1}`;
  const scripted = scriptedRouter((p) => {
    const todo = calls.findIndex((_, i) => !p.json.includes(`"${ids(i)}"`));
    return todo < 0 ? textReply('') : toolReply([{ id: ids(todo), ...calls[todo]! }]);
  }, '🛒 주문', say);
  const userId = await newSettingUser(e);
  await e.t.db.insert(pickles).values({ userId, name: '콩이', autonomy }).onConflictDoUpdate({ target: pickles.userId, set: { autonomy } });
  if (wallet && connected) await wallet.connect(userId);
  const { taskId } = await seedTask(e, userId, [{ id: 'k0', ...open('https://shop.example/') }] as never);
  let cards = 0;
  const answer = async () => {
    const picked = answers[cards++];
    const optionId = picked === 'yes' ? 'o1' : picked === 'wallet' ? 'o3' : 'o2';
    const [row] = (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId))).filter((r) => r.status === 'open');
    await e.t.db.update(permissionRequests).set({ status: 'answered', optionId, answerText: picked === 'no' ? '그만두기' : '승인', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.id, row!.id));
    await e.redis.publish(permissionChannel(taskId), 'x');
  };
  await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, permission: { maxHolding: 100, slots: 101 }, ...(wallet ? { wallet, walletTimeoutMs: 50 } : {}), push: { sendTaskDone: async () => {}, sendTaskFinished: async () => {}, sendPermissionRequest: async () => void answer() } as never }, taskId).catch(() => {});
  const pressed = computer.runs.filter((r) => r.tool === 'browser_click').map((r) => (r.input as { ref: string }).ref);
  const steps = await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId));
  return { pressed, cards, userId, steps, judged: scripted.judged, last: scripted.seen.at(-1)!.json };
}

const page = (url: string, heading: string, amount: string): Page => ({ url, heading, amount, buttons: [] });

describe('결제 흐름은 승인 하나다', () => {
  it.each<[string, string, string[], Record<string, Page>, string[]]>([
    ['쇼핑', '12,000원', ['바로 구매', '주문하기', '결제하기'], { '바로 구매': page('https://shop.example/order', '주문서', '총 결제 금액 12,000원'), 주문하기: page('https://pg.example/pay', '결제', '결제 금액 12,000원') }, ['바로 구매']],
    ['배달', '18,000원', ['주문하기', '18,000원 결제하기'], { 주문하기: page('https://shop.example/checkout', '주문서', '총 결제 금액 18,000원') }, []],
    ['예매와 결제 대행', '30,000원', ['예매하기', '결제하기', '동의하고 결제'], { 예매하기: page('https://shop.example/order', '결제', '총 결제 금액 30,000원'), 결제하기: page('https://pg.example/pay', '결제 대행', '결제 금액 30,000원') }, ['예매하기']],
    ['숙박', '120,000원', ['Book these dates', '예약하기'], { 'Book these dates': page('https://stay.shop.example/checkout', '예약', '합계 120,000원') }, ['Book these dates']],
    ['송금', '50,000원', ['송금 다음', '보내기'], { '송금 다음': page('https://shop.example/transfer', '송금 확인', '보낼 금액 50,000원') }, ['송금 다음']],
  ])('%s', async (_, amount, buttons, pages, steps) => {
    const say = (i: PayJudgeInput): PayVerdict => (steps.includes(i.button) ? { press: 'step', relation: 'none', rule: 0 } : { press: 'commit', relation: 'next', rule: 0 });
    const got = await flow({ calls: [ask(amount), ...buttons.map(click)], pages, say });
    expect(got.pressed).toEqual(buttons);
    expect(got.cards).toBe(1);
  });

  it('같은 승인으로 두 번째 구매는 새 카드다', async () => {
    const got = await flow({ calls: [ask('12,000원'), click('결제하기'), click('결제하기'), ask('12,000원'), click('결제하기')], answers: ['yes', 'no'] });
    expect(got.pressed).toEqual(['결제하기']);
    expect(got.cards).toBe(1);
    expect(got.last).toContain(PAY_APPROVAL_TEXT);
  });

  it('모델이 주소를 따로 연 다른 사이트에서는 다시 묻는다', async () => {
    const got = await flow({ calls: [ask('12,000원'), click('주문하기'), open('https://other.example/'), click('결제하기'), { ...ask('12,000원'), input: { ...(ask('12,000원').input as object), previous: 'another' } }, click('결제하기')], answers: ['yes', 'yes'] });
    expect(got.pressed).toEqual(['주문하기', '결제하기']);
    expect(got.cards).toBe(2);
  });

  it('요소를 못 찾은 실패는 승인을 쓰지 않는다', async () => {
    const got = await flow({ calls: [ask('12,000원'), click('결제하기'), click('결제하기')], setup: (c) => (c.missNext = true) });
    expect(got.pressed).toEqual(['결제하기']);
  });

  it('거절한 뒤에는 그만두라고 하고, 거듭 누르면 누르지 않았다고 끝낸다', async () => {
    const got = await flow({ calls: [ask('12,000원'), ...Array.from({ length: 6 }, () => click('결제하기'))], answers: ['no'] });
    expect(got.pressed).toEqual([]);
    expect(got.cards).toBe(1);
    expect(got.last).toContain(PAY_DECLINED_TEXT);
    // 막힌 것이 세 번 세이면 모델을 더 부르지 않는다.
    expect(got.last).not.toContain('"k7"');
    const said = await e.t.db.select().from(messages).where(eq(messages.userId, got.userId));
    expect(JSON.stringify(said)).toContain(PAY_STOPPED_TEXT);
  });

  it('판정에 걸린 시간과 답을 단계에 남기고 화면 글은 남기지 않는다. 판정하지 않는 누름에는 없다', async () => {
    const got = await flow({ calls: [click('닫기'), ask('12,000원'), click('결제하기')] });
    const checks = got.steps.map((s) => (s.input as { payCheck?: unknown }).payCheck).filter(Boolean);
    expect(checks).toEqual([{ ms: expect.any(Number), press: 'commit', relation: 'next' }]);
    expect(got.judged.map((j) => j.button)).toEqual(['결제하기']);
  });
});

describe('간편결제', () => {
  const calls = [ask('12,000원'), click('결제하기')];
  const optionsOf = async (userId: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.userId, userId)))[0]!.options as Array<{ label: string }>;

  it('연결한 사용자는 결제 카드에서 골라 승인을 받고 결제를 잇는다', async () => {
    const wallet = new StubPaymentWallet();
    const got = await flow({ calls, answers: ['wallet'], wallet });
    expect((await optionsOf(got.userId)).map((o) => o.label)).toEqual(['결제하기', '그만두기', `${wallet.name} 결제`]);
    expect(wallet.asked).toMatchObject([{ userId: got.userId, title: '결제할까요?', lines: expect.arrayContaining(['금액 12,000원']) }]);
    expect(got.pressed).toEqual(['결제하기']);
    expect(got.last).toContain('승인을 받았다');
  });

  it.each<[string, () => Promise<'approved' | 'declined' | 'not_connected'>]>([
    ['거절', async () => 'declined'],
    ['시간 초과', () => new Promise(() => {})],
  ])('%s면 결제하지 않는다', async (why, approve) => {
    const wallet = new StubPaymentWallet();
    wallet.approve = approve;
    // 알아서 하는 자율 수준이어도 승인 없는 간편결제는 누르지 않는다.
    for (const autonomy of ['ask_always', 'ask_when_needed']) {
      const got = await flow({ calls, answers: ['wallet'], wallet, autonomy });
      expect(got.pressed).toEqual([]);
      expect(got.last).toContain(`승인을 받지 못했다(${why})`);
      expect(got.last).toContain(PAY_DECLINED_TEXT);
    }
  });

  it('승인은 다음 누름까지 남아, 같은 결제의 이어지는 화면을 누르고 다시 묻지 않는다', async () => {
    const wallet = new StubPaymentWallet();
    const say = (): PayVerdict => ({ press: 'commit', relation: 'next', rule: 0 });
    const got = await flow({ calls: [ask('12,000원'), click('주문하기'), click('결제하기')], answers: ['wallet'], wallet, say });
    expect(got.pressed).toEqual(['주문하기', '결제하기']);
    expect(wallet.asked).toHaveLength(1);
  });

  it('거절 뒤의 결제와 무관한 카드 승인은 차단을 풀지 않고, 같은 이름의 선택지도 승인을 거친다', async () => {
    const wallet = new StubPaymentWallet();
    wallet.answer = 'declined';
    const other = { name: 'ask_permission', input: { emoji: '📄', title: '파일을 지울까요?', rows: [{ label: '파일', value: '메모' }], options: [{ label: '지우기' }, { label: '그만두기', declines: true }] } };
    const unrelated = await flow({ calls: [ask('12,000원'), other, click('결제하기')], answers: ['wallet', 'yes'], wallet, autonomy: 'ask_when_needed' });
    expect(unrelated.pressed).toEqual([]);
    const named = { ...ask('12,000원'), input: { ...(ask('12,000원').input as object), options: [{ label: `${wallet.name} 결제` }, { label: '그만두기', declines: true }] } };
    const same = await flow({ calls: [named, click('결제하기')], answers: ['yes'], wallet });
    expect(same.pressed).toEqual([]);
    expect(wallet.asked).toHaveLength(2);
  });

  it('연결하지 않았거나 다른 선택지를 고르면 묻지 않는다', async () => {
    const wallet = new StubPaymentWallet();
    const off = await flow({ calls, wallet, connected: false });
    expect(await optionsOf(off.userId)).toHaveLength(2);
    const card = await flow({ calls, wallet });
    expect(card.pressed).toEqual(['결제하기']);
    expect(wallet.asked).toEqual([]);
  });
});
