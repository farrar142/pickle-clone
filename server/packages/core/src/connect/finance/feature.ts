// 금융 계좌의 연결 마치기와 끊기(명세 21 §16.36).
import { randomInt } from 'node:crypto';
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { financeConnections, financeFlows, vaultKeys } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { VaultError } from '@pickle/vault';
import type { ConnectJob } from '@pickle/queues';
import type { FeatureDeps, WorkerFeature } from '../../base/feature.js';
import { emit } from '../events.js';
import { ConnectionClosed } from '../google.js';
import { last4, safe } from './read.js';
import { openFinanceToken } from './token.js';
import type { FinanceLink } from '../../base/financeContract.js';

export const FINANCE_FAILED_TEXT = '금융 계좌를 연결하지 못했어요. 잠시 뒤에 다시 해 주세요.';
export const FINANCE_ACCESS_OFF_TEXT = '접근이 꺼져 있어 금융 계좌를 연결하지 못했어요. 앱을 연 뒤 다시 연결해 주세요.';
/** 업체 쪽 해제를 못 했을 때 다시 하는 간격. */
export const UNLINK_RETRY_MS = 60_000;

const NAME_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const recordName = (): string => `FIN_${Array.from({ length: 8 }, () => NAME_CHARS[randomInt(NAME_CHARS.length)]).join('')}`;

async function link(deps: FeatureDeps, job: Extract<ConnectJob, { kind: 'finance_link' }>): Promise<void> {
  // api 가 표를 쓴 흐름만 한 번 잡는다.
  const flow = await deps.db.transaction(async (tx) => {
    const [row] = await tx.select().from(financeFlows).where(and(eq(financeFlows.state, job.state), eq(financeFlows.userId, job.userId))).for('update').limit(1);
    if (!row?.code || row.ticket !== null) return null;
    await tx.update(financeFlows).set({ code: null }).where(eq(financeFlows.state, row.state));
    return row;
  });
  if (!flow) return;
  const provider = deps.finance;
  let linked: FinanceLink | undefined;
  try {
    if (!provider || !deps.vault) throw new Error('unavailable');
    linked = await provider.exchange(flow.code!);
    const [key] = await deps.db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, job.userId)).limit(1);
    if (!key) throw new Error('key_required');
    const { record } = await deps.vault.store({ userId: job.userId, keyId: key.keyId, name: recordName(), sites: [provider.site], value: linked.token, context: '금융 계좌 연결' });
    const values = {
      institution: safe(linked.institution),
      keyRecord: record,
      accounts: linked.accounts.map((a) => ({ id: a.id, name: safe(a.name), kind: a.kind, last4: last4(a.number) })),
      status: 'connected' as const,
    };
    const [row] = await deps.db
      .insert(financeConnections)
      .values({ ...values, userId: job.userId, provider: provider.name, itemId: linked.itemId })
      .onConflictDoUpdate({
        target: [financeConnections.userId, financeConnections.provider, financeConnections.itemId],
        set: values,
        // 끊는 중인 것은 덮지 않는다.
        setWhere: or(eq(financeConnections.status, 'connected'), eq(financeConnections.status, 'reconnect')),
      })
      .returning({ id: financeConnections.id });
    if (!row) throw new Error('disconnecting');
    await emit(deps, job.userId, 'connection.updated', { connectionId: row.id });
  } catch (e) {
    console.warn('[worker] 금융 계좌 연결 실패', { error: (e as Error).name });
    if (linked) await provider!.revoke(linked.token).catch(() => undefined);
    const text = e instanceof VaultError && e.code === 'delegation_absent' ? FINANCE_ACCESS_OFF_TEXT : FINANCE_FAILED_TEXT;
    await postMessage(deps.db, deps.redis, { userId: job.userId, role: 'pickle', kind: 'text', body: { text }, clientId: `finance:${flow.state}` });
  } finally {
    await deps.db.delete(financeFlows).where(eq(financeFlows.state, flow.state));
  }
}

/** 업체 쪽 권한을 해제한 뒤 행을 지운다. 지금 못 하면 두고 정리가 다시 넣는다. */
async function unlink(deps: FeatureDeps, job: Extract<ConnectJob, { kind: 'finance_unlink' }>): Promise<void> {
  const where = and(eq(financeConnections.id, job.connectionId), eq(financeConnections.userId, job.userId), eq(financeConnections.status, 'disconnecting'));
  const [row] = await deps.db.select().from(financeConnections).where(where).limit(1);
  if (!row) return;
  if (deps.finance?.name === row.provider) {
    let token: string | null = null;
    try {
      token = await openFinanceToken(deps.vault, deps.finance, row, '금융 계좌 끊기');
    } catch (e) {
      // 접근이 켜지거나 금고에 닿으면 다시 한다. 키가 바뀌어 열 수 없는 기록만 버린다.
      if (!(e instanceof ConnectionClosed && e.reason === 'gone')) return;
    }
    if (token) {
      try {
        await deps.finance.revoke(token);
      } catch (e) {
        console.warn('[worker] 금융 업체 해제 실패', { error: (e as Error).name });
        return;
      }
    }
  }
  await deps.db.delete(financeConnections).where(where);
  await emit(deps, job.userId, 'connection.updated', { connectionId: row.id });
}

export const financeFeature: WorkerFeature = {
  name: 'finance',
  connectJobs: { finance_link: link, finance_unlink: unlink },
  async sweep(deps) {
    const now = deps.now();
    await deps.db.delete(financeFlows).where(lt(financeFlows.expiresAt, now));
    const stale = await deps.db
      .update(financeConnections)
      .set({ unlinkAt: now })
      .where(and(eq(financeConnections.status, 'disconnecting'), or(isNull(financeConnections.unlinkAt), lt(financeConnections.unlinkAt, new Date(now.getTime() - UNLINK_RETRY_MS)))))
      .returning({ id: financeConnections.id, userId: financeConnections.userId });
    for (const row of stale) await deps.queues.connect.add('finance_unlink', { kind: 'finance_unlink', userId: row.userId, connectionId: row.id }, { jobId: `finance-unlink-${row.id}-${now.getTime()}` });
  },
};
