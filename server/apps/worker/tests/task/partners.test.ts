// 파트너 서비스 주문(명세 21 §16.11): 매번 허락 카드, 승인 한 번에 주문 한 번, 달라지면 다시 묻고, 모르면 「확인 필요」.
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partnerOrders, permissionRequests, users } from '@pickle/db';
import { applyPermissionAnswerTx } from '@pickle/events';
import type { Features } from '@pickle/core/base/feature.js';
import { createPartnerFeature } from '@pickle/core/partners/feature.js';
import { PartnerRejected, stubPartner, type PartnerService } from '@pickle/core/partners/services.js';
import { noopPush } from '@pickle/core/notify/push.js';
import { loadConnectSettings, localizeDeep } from '@pickle/protocol';
import { resumeTask, runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let features: Features;
const stub = stubPartner('consult');
const placed: string[] = [];
let price = 0;
let broken: Error | null = null;
const service: PartnerService = {
  ...stub,
  quote: async (request) => {
    const quote = await stub.quote(request);
    return { ...quote, item: { ...quote.item, price: quote.item.price! + price } };
  },
  order: async (request, key) => {
    placed.push(key);
    if (broken) throw broken;
    return stub.order(request, key);
  },
};
const prompts: Prompt[] = [];
const scripted = scriptedRouter((p) => (prompts.push(p), textReply('끝')));

beforeAll(async () => {
  e = await createEnv();
  features = { list: [createPartnerFeature([service])], deps: { db: e.t.db, redis: e.redis, now: () => new Date(), router: scripted.router, push: noopPush, connect: loadConnectSettings({}), queues: e.queues } };
});
afterAll(() => e.close());

const taskDeps = () => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer(), features });
const requestsOf = (taskId: string) => e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(asc(permissionRequests.createdAt));
const ordersOf = (userId: string) => e.t.db.select().from(partnerOrders).where(eq(partnerOrders.userId, userId));

/** 주문 호출 하나로 시작해 카드에서 멈춘 작업. */
async function waiting() {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  const { taskId } = await seedTask(e, userId, [{ id: 'p1', name: 'partner_order', input: { kind: 'consult', itemId: 'consult-2', details: '저녁 시간' } }]);
  await runTask(taskDeps(), taskId);
  const [request] = await requestsOf(taskId);
  return { userId, taskId, request: request! as NonNullable<typeof request> & { rows: { label: string; value: string }[] } };
}

async function approve(taskId: string) {
  const [r] = await requestsOf(taskId);
  await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId: r!.userId, requestId: r!.id, taskId, optionId: 'o1', answerText: '실행하기', answeredBy: 'button', declined: false, at: new Date() }, async () => null));
  await resumeTask(taskDeps(), taskId, r!.id);
  return JSON.stringify(prompts.at(-1));
}

describe('파트너 주문', () => {
  it('카드에 서비스·고른 것·금액·조건·보내는 정보를 보이고, 승인하면 한 번 주문한다', async () => {
    const { userId, taskId, request } = await waiting();
    expect(placed).toEqual([]);
    expect(await ordersOf(userId)).toEqual([]);
    expect(request.rows.map((r) => r.label)).toEqual(['서비스', '고른 것', '금액', '취소·환불', '결제', '보내는 정보']);
    expect(request.rows[2]!.value).toBe('2,000원');
    await approve(taskId);
    const [order] = await ordersOf(userId);
    expect(order).toMatchObject({ status: 'ordered', price: 2000, orderId: `stub-${order!.id}` });
    expect(placed).toEqual([order!.id]);
  });

  it('승인한 뒤 금액이 달라지면 주문하지 않는다', async () => {
    const { userId, taskId } = await waiting();
    const before = placed.length;
    price = 500;
    expect(await approve(taskId)).toContain('달라져 주문하지 않았다');
    price = 0;
    expect(placed.length).toBe(before);
    expect(await ordersOf(userId)).toEqual([]);
  });

  it('카드의 우리 글은 주인의 언어로 옮기고 어댑터가 준 글은 그대로 둔다', async () => {
    const { request } = await waiting();
    const rows = localizeDeep('en', { rows: request.rows }).rows.map((r) => r.value);
    expect(rows[0]).toBe('Consultation service');
    expect(rows[2]).toBe('₩2,000');
    expect(rows[3]).toBe(request.rows[3]!.value);
    expect(rows[5]).toBe('Selected · 저녁 시간');
  });

  it('응답을 못 받으면 다시 넣지 않고 「확인 필요」로, 거절하면 실패로 남긴다', async () => {
    for (const [error, status, said] of [[new Error('timeout'), 'unknown', '확인하지 못했다'], [new PartnerRejected('no'), 'failed', '받지 않았다']] as const) {
      const { userId, taskId } = await waiting();
      const before = placed.length;
      broken = error;
      expect(await approve(taskId)).toContain(said);
      broken = null;
      expect(placed.length).toBe(before + 1);
      expect((await ordersOf(userId))[0]!.status).toBe(status);
    }
  });

  it('확인이 필요하던 결제 페이지 주문은 결제 전으로 남기고 주소를 다시 알린다', async () => {
    const userId = await newSettingUser(e);
    const gift = stubPartner('gift');
    const feature = createPartnerFeature([{ ...gift, lookup: async () => ({ orderId: 'o-1', payUrl: 'https://pay.example.com/o-1' }), result: async () => ({ status: 'pending', text: '' }) }]);
    await e.t.db.insert(partnerOrders).values({ userId, requestId: randomUUID(), kind: 'gift', title: '선물', price: 1000, status: 'unknown', createdAt: new Date() });
    const tools = await feature.taskTools!(features.deps, { userId, outside: false } as never);
    const answer = await tools!.run({ id: 'r', name: 'partner_result', input: { kind: 'gift' } }, [], undefined);
    expect(answer.text).toContain('https://pay.example.com/o-1');
    expect((await ordersOf(userId))[0]!.status).toBe('awaiting_payment');
  });
});
