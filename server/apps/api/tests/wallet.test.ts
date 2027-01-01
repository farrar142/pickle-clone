import { afterAll, describe, expect, it } from 'vitest';
import { StubPaymentWallet, walletProvider, type PaymentWallet } from '@pickle/core/purchase/wallet.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const open: Harness[] = [];
const harness = async (wallet?: PaymentWallet) => {
  const h = await createHarness({}, wallet ? { wallet } : {});
  open.push(h);
  return h;
};
afterAll(async () => {
  for (const h of open) await h.close();
});

describe('외부 간편결제', () => {
  it('구현이 없으면 상태도 연결도 404 다', async () => {
    const h = await harness();
    const s = await newSession(h);
    for (const [method, url] of [['GET', '/v1/wallet'], ['POST', '/v1/wallet/connect']] as const) {
      const res = await h.app.inject({ method, url, headers: bearer(s) });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: { code: 'wallet_unavailable' } });
    }
  });

  it('스텁은 연결하고 결제마다 승인을 받으며, 답에 카드 정보가 없다', async () => {
    const wallet = new StubPaymentWallet();
    const h = await harness(wallet);
    const s = await newSession(h);
    const get = async () => (await h.app.inject({ method: 'GET', url: '/v1/wallet', headers: bearer(s) })).json();
    const payment = (requestId: string) => ({ requestId, title: '가짜 상점 주문', lines: ['합계 1,000원'] });

    expect(await get()).toEqual({ name: wallet.name, connected: false });
    expect(await wallet.approve(s.user.id, payment('p-1'))).toBe('not_connected');
    const connected = await h.app.inject({ method: 'POST', url: '/v1/wallet/connect', headers: bearer(s) });
    expect(connected.json()).toEqual({ url: null });
    expect(await get()).toEqual({ name: wallet.name, connected: true });

    expect(await wallet.approve(s.user.id, payment('p-1'))).toBe('approved');
    expect(await wallet.approve(s.user.id, payment('p-1'))).toBe('approved');
    wallet.answer = 'declined';
    expect(await wallet.approve(s.user.id, payment('p-2'))).toBe('declined');
    expect(wallet.asked.map((a) => a.requestId)).toEqual(['p-1', 'p-2']);
  });

  it('환경값이 없거나 모르는 이름이면 구현이 없다', async () => {
    const h = await harness();
    expect(walletProvider({}, h.redis)).toBeUndefined();
    expect(walletProvider({ WALLET_PROVIDER: 'other' }, h.redis)).toBeUndefined();
  });

  it('환경값의 스텁은 한 프로세스에서 연결한 것을 다른 프로세스가 승인한다', async () => {
    const base = await harness();
    const env = { WALLET_PROVIDER: 'stub' };
    const h = await harness(walletProvider(env, base.redis)!);
    const s = await newSession(h);
    const elsewhere = walletProvider(env, h.redis)!;
    const payment = { requestId: 'p-1', title: '가짜 상점 주문', lines: [] };
    expect(await elsewhere.approve(s.user.id, payment)).toBe('not_connected');
    await h.app.inject({ method: 'POST', url: '/v1/wallet/connect', headers: bearer(s) });
    expect(await elsewhere.status(s.user.id)).toEqual({ connected: true });
    expect(await elsewhere.approve(s.user.id, payment)).toBe('approved');
  });
});
