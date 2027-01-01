// 금융 계좌 읽기(명세 21 §16.36). 업체는 스텁이다.
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { financeConnections, financeFlows, messages, sessions, vaultKeys } from '@pickle/db';
import { loadConnectSettings } from '@pickle/protocol';
import { VaultError } from '@pickle/vault';
import { FakeSecretVault } from '@pickle/vault/testing';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { financeFeature, FINANCE_FAILED_TEXT } from '@pickle/core/connect/finance/feature.js';
import { peerFinance } from '@pickle/core/connect/finance/peer.js';
import { stubFinance } from '@pickle/core/connect/finance/providers/stub.js';
import { answerLookUp, lookUpFeature } from '../../src/chat/lookUp.js';
import { searchConnections } from '../../src/connect/lookUp.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const clock = new Date('2027-01-01T03:00:00Z');
const vault = new FakeSecretVault();
const provider = stubFinance(() => clock);
let e: Env;
let deps: FeatureDeps;

beforeAll(async () => {
  e = await createEnv();
  const connect = loadConnectSettings({ PERSONAL_DATA_PROVIDERS: 'anthropic' });
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: scriptedRouter(() => textReply('통장 잔액은 1,234,500원이에요.')).router, connect, queues: e.queues, vault, finance: provider, push: undefined as never, phonebook: false };
});
afterAll(async () => {
  await e.close();
});

/** api 가 끝낸 모양의 흐름 행에서 연결까지. */
async function connect(code = 'stub', userId?: string): Promise<string> {
  if (!userId) {
    userId = await newSettingUser(e);
    await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  }
  const state = crypto.randomUUID();
  const [session] = await e.t.db.insert(sessions).values({ userId, refreshHash: state, expiresAt: new Date(clock.getTime() + 60_000) }).returning({ id: sessions.id });
  await e.t.db.insert(financeFlows).values({ state, userId, sessionId: session!.id, appChallenge: 'a', code, expiresAt: new Date(clock.getTime() + 60_000) });
  await financeFeature.connectJobs!.finance_link!(deps, { kind: 'finance_link', userId, state });
  return userId;
}
const rows = (userId: string) => e.t.db.select().from(financeConnections).where(eq(financeConnections.userId, userId));
const said = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle')))).map((m) => m.body);

describe('금융 계좌', () => {
  it('연결하면 끝 네 자리만 두고, 잔액·거래·반복 결제를 읽어 바깥 말풍선으로 답한다', async () => {
    const userId = await connect();
    const [row] = await rows(userId);
    expect(row).toMatchObject({ institution: '데모 은행', status: 'connected', peerShare: 'never' });
    expect(row!.accounts.map((a) => a.last4)).toEqual(['4455', '7788', '6655']);
    expect(await e.t.db.select().from(financeFlows).where(eq(financeFlows.userId, userId))).toEqual([]);
    const balances = (await searchConnections(deps, userId, { kind: 'balances' }, 'Asia/Seoul')).join('\n');
    expect(balances).toContain('(끝 4455): 잔액 1,234,500 KRW');
    expect(balances).not.toContain('11022334455');
    expect(await searchConnections(deps, userId, { kind: 'transactions', query: '구독' }, 'Asia/Seoul')).toEqual([expect.stringContaining('-10,900 KRW 「음악 구독')]);
    expect(await searchConnections(deps, userId, { kind: 'recurring' }, 'Asia/Seoul')).toEqual(['- 매달 -10,900 KRW 「음악 구독」 · 다음 2027-01-21']);
    expect(await answerLookUp(deps, { userId, asked: '잔액 알려 줘', args: { kind: 'balances' }, clientId: 'q1' })).toBe(true);
    expect(await said(userId)).toEqual([{ text: '통장 잔액은 1,234,500원이에요.', external: true }]);
    expect(await lookUpFeature.chatTools!(deps, { userId, messageId: 'm', userText: '' })).not.toBeNull();
  });

  it('일부 계좌를 못 읽으면 답할 줄에 적는다', async () => {
    const userId = await connect();
    await connect('stub:other', userId);
    vi.spyOn(provider, 'accounts').mockRejectedValueOnce(new Error('down'));
    expect((await searchConnections(deps, userId, { kind: 'balances' }, 'Asia/Seoul')).at(-1)).toBe('(「데모 은행」 은 읽지 못했다)');
  });

  it('남에게는 주인이 「공개 범위에 따라」로 두어야 읽힌다', async () => {
    const userId = await connect();
    const peer = peerFinance(deps);
    expect(await peer.list(userId)).toEqual([]);
    expect(await peer.call(userId, 'mcp__finance__balances', {}, [])).toBeNull();
    await expect(searchConnections(deps, userId, { kind: 'balances' }, 'Asia/Seoul', undefined, [], true)).rejects.toMatchObject({ reason: 'gone' });
    await e.t.db.update(financeConnections).set({ peerShare: 'by_level' }).where(eq(financeConnections.userId, userId));
    expect(await peer.list(userId)).toMatchObject([{ name: '금융 계좌', category: 'money' }]);
    expect(await peer.call(userId, 'mcp__finance__balances', {}, [])).toContain('잔액');
  });

  it('업체가 코드를 받지 않으면 알리고 남기지 않는다', async () => {
    const userId = await connect('wrong');
    expect(await rows(userId)).toEqual([]);
    expect(await said(userId)).toEqual([{ text: FINANCE_FAILED_TEXT }]);
  });

  it('끊으면 업체에서 해제한 뒤 지우고, 접근이 꺼져 있으면 켜질 때까지 둔다', async () => {
    const userId = await connect();
    const [row] = await rows(userId);
    await e.t.db.update(financeConnections).set({ status: 'disconnecting' }).where(eq(financeConnections.id, row!.id));
    const job = { kind: 'finance_unlink' as const, userId, connectionId: row!.id };
    const before = provider.revoked.length;
    vault.off.add(userId);
    await financeFeature.connectJobs!.finance_unlink!(deps, job);
    expect(await rows(userId)).toHaveLength(1);
    vault.off.delete(userId);
    // 금고에 닿지 않으면 토큰을 버리지 않는다.
    vi.spyOn(vault, 'release').mockRejectedValueOnce(new VaultError('unreachable'));
    await financeFeature.connectJobs!.finance_unlink!(deps, job);
    expect(await rows(userId)).toHaveLength(1);
    await financeFeature.connectJobs!.finance_unlink!(deps, job);
    expect(provider.revoked).toHaveLength(before + 1);
    expect(await rows(userId)).toEqual([]);
  });
});
