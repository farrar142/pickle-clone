import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { judgePay, PAY_VERDICT_UNKNOWN, type PayJudgeInput, type PayVerdict } from '@pickle/agent';
import type { Press } from '@pickle/computer';
import { permissionRequests, permissionRules, pickles } from '@pickle/db';
import { isCandidate, judgePress, looksLikePayment, noteMoved, seenPress } from '@pickle/core/purchase/payGate.js';
import { moneyIn, pageAmounts, payable } from '@pickle/core/purchase/money.js';
import { allowsPaying } from '@pickle/core/purchase/payRule.js';
import { covered, previousPayment, sameSite, unpaidPurchase } from '@pickle/core/purchase/purchase.js';
import { fakePayVerdict, seedTask } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const press = (over: Partial<Press> = {}): Press => ({ names: ['12,000원 결제하기'], pick: false, role: 'button', around: '', title: '', url: 'https://shop.example/', cardField: false, headings: [], text: '', ...over });

describe('판정에 올리는 누름', () => {
  it.each<[string, Partial<Press>]>([
    ['카드 번호 칸', { names: ['다음'], cardField: true }],
    ['제목', { names: ['다음'], headings: ['결제'] }],
    ['주소', { names: ['다음'], url: 'https://shop.example/checkout?a=1' }],
    ['화면의 금액', { names: ['Book these dates'], text: '1박 120,000원' }],
    ['돈이 나가는 이름', { names: ['구매하기'] }],
    ['이름의 금액', { names: ['$20'] }],
    ['이름을 못 읽음', { names: [] }],
  ])('%s', (_, over) => expect(isCandidate(press(over), false)).toBe(true));

  it('고르기와 결제와 무관한 누름은 올리지 않고, 카드를 넣은 뒤에는 무엇이든 올린다', () => {
    expect(isCandidate(press({ pick: true, cardField: true }), true)).toBe(false);
    expect(isCandidate(press({ names: ['다음'] }), false)).toBe(false);
    expect(isCandidate(press({ names: ['다음'] }), true)).toBe(true);
    expect(looksLikePayment(press({ url: 'https://shop.example/paypal-guide' }))).toBe(false);
  });

  it('결제 낱말이 없는 같은 사이트의 평범한 링크는 올리지 않는다', () => {
    const link = (over: Partial<Press>) => press({ names: ['상품 안내'], link: 'https://shop.example/guide', text: '12,000원', ...over });
    expect(isCandidate(link({}), false)).toBe(false);
    expect(isCandidate(link({ link: 'https://help.shop.example/guide' }), false)).toBe(false);
    for (const over of [{ link: 'https://other.example/guide' }, { link: 'https://shop.example/checkout' }, { names: ['바로 결제'] }, { names: ['12,000원'] }, { names: [] }, { link: undefined }]) expect(isCandidate(link(over), false)).toBe(true);
    expect(isCandidate(link({}), true)).toBe(true);
  });

  it.each(['예매하기', '바로 구입', '발권하기'])('결제 낱말: %s', (name) => expect(isCandidate(press({ names: [name] }), false)).toBe(true));

  it('내 PC 는 모델이 본 줄의 이름·역할과 둘레 글을 쓴다', () => {
    const seen = ['- heading "결제" [ref=e9]\n- button "결제하기" [ref=e1]\n- radio "카드" [ref=e2]'];
    expect(seenPress('browser_click', { ref: 'e1' }, seen, '')).toMatchObject({ names: ['결제하기'], role: 'button', pick: false, headings: ['결제'], around: expect.stringContaining('카드') });
    expect(seenPress('browser_click', { ref: 'e2' }, seen, '')).toMatchObject({ role: 'radio', pick: true });
    expect(seenPress('browser_type', { ref: 'e2', submit: true }, seen, '')).toMatchObject({ names: [], pick: false });
  });
});

describe('금액', () => {
  const approval = (...lines: string[]) => ({ id: 'a', title: '결제', lines });

  it('결제·합계 줄의 금액, 통화까지 본다', () => {
    expect(payable(['정가 15,000원', '금액 12,000원'])).toEqual(moneyIn('12,000원'));
    expect(payable(['상품 10,000원', '배송비 3,000원', '합계 13,000원'])).toEqual(moneyIn('13,000원'));
    expect(pageAmounts('합계 안내\n총 결제 금액: 12,000원')).toEqual(moneyIn('12,000원'));
    expect(pageAmounts('보낼 금액 50,000원')).toEqual(moneyIn('50,000원'));
    expect(covered(approval('금액 12,000원'), ['금액 12,000원'])).toBe(true);
    expect(covered(approval('금액 $12'), ['금액 12원'])).toBe(false);
  });

  it('합계 줄은 단위 없는 수도 금액으로 읽는다', () => {
    expect(pageAmounts('합계 13,000')).toEqual([{ currency: '', value: 13_000 }]);
    expect(pageAmounts('총 결제 금액: 13,000.')).toEqual([{ currency: '', value: 13_000 }]);
    expect(payable(['결제 카드 1234', '합계 13,000'])).toEqual([{ currency: '', value: 13_000 }]);
    expect(pageAmounts('합계 2개')).toEqual([]);
    expect(pageAmounts('Total 3 items')).toEqual([]);
  });

  it('아래 도메인은 같은 사이트다', () => {
    expect(sameSite('shop.example', 'pay.shop.example')).toBe(true);
    expect(sameSite('shop.example', 'other.example')).toBe(false);
  });
});

describe('사용자의 말로 저장한 예외', () => {
  it.each(['묻지 말고 결제해', '확인 없이 주문해도 돼'])('허락: %s', (rule) => {
    expect(allowsPaying(rule)).toBe('yes');
  });

  it.each(['쿠키 가게 주문은 그냥 해 줘', '커피는 묻지 말고 시켜', 'Just order from the bakery without asking', 'コーヒーは確認せず注文して'])('가게·물건을 말한 허락: %s', (rule) => {
    expect(allowsPaying(rule)).toBe('scoped');
  });

  it.each([
    '결제는 알아서 하지 말고 나한테 말해', '주문 전에 반드시 확인해, 알아서 하지 마', '주문은 그냥 하지 마', '예약은 그냥 하면 안 돼', '알아서 골라 주되 결제 전에는 꼭 확인해', '결제할 때 그냥 넘어가지 말고 확인해', '구매는 알아서 판단하지 말고 물어', '그냥 장바구니에 담아만 줘, 결제는 내가 해',
    '이메일은 그냥 보내 줘', '주문은 꼭 물어보고 해', '1만 원 넘는 결제는 하지 마', '묻지 않고 결제하지 마', '허락 없이 주문하지 마', 'never buy anything without asking', "don't order without confirming", '確認せずに注文しないで',
  ])('허락 아님: %s', (rule) => {
    expect(allowsPaying(rule)).toBe('no');
  });

  it('말한 금액 안에서만 인정한다', () => {
    const under = '3만원 이하 결제는 묻지 말고 해';
    expect(allowsPaying(under, moneyIn('12,000원'))).toBe('yes');
    expect(allowsPaying(under, moneyIn('40,000원'))).toBe('no');
    expect(allowsPaying(under, [])).toBe('no');
  });
});

const rows = [{ label: '금액', value: '12,000원' }];

async function seeded(o: { autonomy?: string; rule?: Partial<typeof permissionRules.$inferInsert> } = {}) {
  const userId = await newSettingUser(e);
  const autonomy = o.autonomy ?? 'ask_always';
  await e.t.db.insert(pickles).values({ userId, name: '콩이', autonomy }).onConflictDoUpdate({ target: pickles.userId, set: { autonomy } });
  if (o.rule) await e.t.db.insert(permissionRules).values({ userId, no: 1, text: '결제는 묻지 말고 해', ...o.rule });
  const { taskId } = await seedTask(e, userId);
  const asked: PayJudgeInput[] = [];
  const judge = async (over: Partial<Press> = {}, say: (i: PayJudgeInput) => PayVerdict = fakePayVerdict, more: { fromCall?: boolean; after?: Date } = {}) =>
    judgePress(e.t.db, { userId, taskId, fromCall: more.fromCall ?? false, press: press(over), after: more.after ?? null, at: new Date(), judge: async (i) => (asked.push(i), say(i)) });
  const passes = async (...args: Parameters<typeof judge>) => (await judge(...args)).held === null;
  const approve = (answeredAt = new Date()) =>
    e.t.db.insert(permissionRequests).values({ userId, taskId, callId: `c${answeredAt.getTime()}`, emoji: '🛒', title: '결제할까요?', rows, options: [{ id: 'o1', label: '결제하기' }], status: 'answered', optionId: 'o1', answeredBy: 'button', answeredAt, holdUntil: answeredAt });
  const row = async () => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)))[0]!;
  return { userId, taskId, judge, passes, approve, asked, row };
}

const next = (): PayVerdict => ({ press: 'commit', relation: 'next', rule: 0 });

describe('누르기 직전의 판정', () => {
  it('중간 단계는 승인 없이 지나가고 승인을 쓰지 않는다', async () => {
    const t = await seeded();
    const step = (): PayVerdict => ({ press: 'step', relation: 'none', rule: 0 });
    expect(await t.passes({}, step)).toBe(true);
    await t.approve();
    expect(await t.passes({}, step)).toBe(true);
    expect((await t.row()).press).toBeNull();
  });

  it('승인 하나는 이어지는 화면까지다. 다시 내는 것이면 끝난 승인이다', async () => {
    const t = await seeded();
    expect(await t.passes()).toBe(false);
    await t.approve();
    expect(await t.passes({ names: ['주문하기'] })).toBe(true);
    expect(await t.passes({ names: ['결제하기'], url: 'https://pg.example/' }, next)).toBe(true);
    expect((await t.row()).press).toMatchObject({ site: 'shop.example', presses: [{ button: '주문하기' }, { button: '결제하기', host: 'pg.example' }] });
    expect(t.asked.at(-1)!.pressed).toEqual([{ button: '주문하기', host: 'shop.example' }]);
    expect(await t.passes({ names: ['결제하기'], url: 'https://pg.example/' })).toBe(false);
    expect((await t.row()).spentAt).not.toBeNull();
    expect(await t.passes({}, next)).toBe(false);
  });

  it('처음 누름은 승인의 사이트에서만, 모델이 주소를 따로 연 뒤의 다른 사이트는 이어지는 화면이 아니다', async () => {
    const t = await seeded();
    await t.approve();
    await e.t.db.update(permissionRequests).set({ press: { site: 'shop.example', presses: [] } }).where(eq(permissionRequests.taskId, t.taskId));
    expect(await t.passes({ url: 'https://other.example/' })).toBe(false);
    expect(await t.passes({ names: ['주문하기'] })).toBe(true);
    await noteMoved(e.t.db, t.taskId);
    expect(await t.passes({ url: 'https://other.example/' }, next)).toBe(false);
    expect(await t.passes({}, next)).toBe(true);
  });

  it('결제 낱말 버튼은 중간 단계라고 답해도 금액이 있으면 남기고, 같은 승인의 다음 구매는 지나가지 않는다', async () => {
    const t = await seeded();
    const step = (): PayVerdict => ({ press: 'step', relation: 'none', rule: 0 });
    const shown = { names: ['결제하기'], text: '총 결제 금액 12,000원' };
    await t.approve();
    expect(await t.passes(shown, step)).toBe(true);
    expect((await t.row()).press).toEqual({ site: null, presses: [{ button: '결제하기', host: 'shop.example', step: true }] });
    expect(await unpaidPurchase(e.t.db, t.taskId)).toBe(false);
    expect(await previousPayment(e.t.db, t.taskId, ['금액 12,000원'], undefined)).toHaveProperty('error');
    expect(await t.passes(shown)).toBe(false);
    expect((await t.row()).spentAt).not.toBeNull();
  });

  it('남긴 중간 단계는 다른 사이트의 첫 결제를 열지 않고, 나가지 않았으면 되돌린다', async () => {
    const t = await seeded();
    const step = (): PayVerdict => ({ press: 'step', relation: 'none', rule: 0 });
    await t.approve();
    await e.t.db.update(permissionRequests).set({ press: { site: 'shop.example', presses: [] } }).where(eq(permissionRequests.taskId, t.taskId));
    const first = await t.judge({ names: ['바로 구매'], text: '12,000원' }, step);
    expect(await t.passes({ url: 'https://other.example/' }, next)).toBe(false);
    await first.undo!();
    expect((await t.row()).press).toEqual({ site: 'shop.example', presses: [] });
  });

  it('합계 줄이 없으면 버튼의 금액으로, 단위 없는 합계는 그 수로 승인 금액을 넘는지 본다', async () => {
    const t = await seeded();
    await t.approve();
    expect(await t.passes({ names: ['13,000원 결제하기'], text: '쿠키 세트 13,000원' }, next)).toBe(false);
    expect(await t.passes({ names: ['결제하기'], text: '합계 13,000' }, next)).toBe(false);
    expect(await t.passes({ names: ['12,000원 결제하기'], text: '합계 12,000' }, next)).toBe(true);
  });

  it('없는 규칙 번호를 답하면 예외로 치지 않는다', async () => {
    const t = await seeded({ rule: { text: '쿠키 가게 주문은 그냥 해 줘' } });
    for (const rule of [2, -1]) expect(await t.passes({}, () => ({ press: 'commit', relation: 'none', rule }))).toBe(false);
  });

  it('누름이 나가지 않았으면 기록을 되돌린다', async () => {
    const t = await seeded();
    await t.approve();
    const first = await t.judge();
    await first.undo!();
    expect(await t.passes()).toBe(true);
  });

  it('승인보다 큰 금액이나 다른 통화는 막고, 버튼의 할인 금액은 보지 않는다', async () => {
    const t = await seeded();
    await t.approve();
    expect(await t.passes({ names: ['13,000원 결제하기'] }, next)).toBe(false);
    expect(await t.passes({ names: ['Pay $9'] }, next)).toBe(false);
    expect(await t.passes({ names: ['결제하기'], text: '총 결제 금액 13,000원' }, next)).toBe(false);
    expect(await t.passes({ names: ['1,000원 할인 결제하기'] }, next)).toBe(true);
    expect(await t.passes({ names: ['결제하기'], text: '총 결제 금액 12,000원' }, next)).toBe(true);
  });

  it('모델이 답하지 못하면 막고, 승인이 있으면 한 번만 누른다', async () => {
    const failing = { model: () => { throw new Error('없음'); } };
    expect(await judgePay(failing as never, {} as never)).toEqual(PAY_VERDICT_UNKNOWN);
    const t = await seeded();
    const unknown = () => PAY_VERDICT_UNKNOWN;
    expect(await t.passes({ names: ['다음'], headings: ['결제'] }, unknown)).toBe(false);
    await t.approve();
    expect(await t.passes({}, unknown)).toBe(true);
    expect(await t.passes({}, unknown)).toBe(false);
  });

  it('누른 승인의 금액은 낸 것으로 친다', async () => {
    const t = await seeded();
    await t.approve();
    expect(await unpaidPurchase(e.t.db, t.taskId)).toBe(true);
    await t.judge();
    expect(await unpaidPurchase(e.t.db, t.taskId)).toBe(false);
    expect(await previousPayment(e.t.db, t.taskId, ['금액 12,000원'], undefined)).toHaveProperty('error');
  });

  it('예외는 일시 정지·바깥 글·통화에서는 쓰지 않는다', async () => {
    const open = await seeded({ rule: {} });
    expect(await open.passes()).toBe(true);
    expect(open.asked).toEqual([]);
    expect(await (await seeded({ rule: {} })).passes({}, fakePayVerdict, { fromCall: true })).toBe(false);
    expect(await (await seeded({ rule: { pausedAt: new Date() } })).passes()).toBe(false);
    expect(await (await seeded({ rule: { tainted: true } })).passes()).toBe(false);
    // 통화에서 시작한 일은 더 엄한 수준으로 본다.
    expect(await (await seeded({ autonomy: 'ask_when_needed' })).passes()).toBe(true);
    expect(await (await seeded({ autonomy: 'ask_when_needed' })).passes({}, fakePayVerdict, { fromCall: true })).toBe(false);
  });

  it('가게를 말한 예외는 모델이 그 가게라고 답할 때만 인정한다', async () => {
    const t = await seeded({ rule: { text: '쿠키 가게 주문은 그냥 해 줘' } });
    expect(await t.passes()).toBe(false);
    expect(t.asked[0]!.rules).toEqual(['쿠키 가게 주문은 그냥 해 줘']);
    expect(await t.passes({}, () => ({ press: 'commit', relation: 'none', rule: 1 }))).toBe(true);
  });

  it('바꾸는 말 앞의 승인과 직접 조작 앞의 승인은 쓰지 않는다', async () => {
    const changed = await seeded();
    await changed.approve(new Date(Date.now() - 60_000));
    expect(await changed.passes({}, fakePayVerdict, { after: new Date() })).toBe(false);

    const handed = await seeded();
    await handed.approve(new Date(Date.now() - 60_000));
    await e.t.db.insert(permissionRequests).values({ userId: handed.userId, taskId: handed.taskId, callId: 't1', emoji: '✋', title: '직접 해 주세요', rows: [], options: [], kind: 'takeover', takeover: { openedAt: new Date().toISOString() } as never, status: 'answered', answeredBy: 'button', answeredAt: new Date(), holdUntil: new Date() });
    expect(await handed.passes()).toBe(false);
    await handed.approve(new Date(Date.now() + 1_000));
    expect(await handed.passes()).toBe(true);
  });
});
