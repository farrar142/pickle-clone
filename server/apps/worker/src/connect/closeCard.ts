import { and, eq } from 'drizzle-orm';
import { cards, connections, pendingActions } from '@pickle/db';
import { patchCardTx, publishEnvelope, type Envelope } from '@pickle/events';
import type { PatchOp, PendingActionState } from '@pickle/protocol';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import type { Outcome } from './calendarRun.js';

export const DISCONNECTED_TEXT = '연결을 끊어 닫았어요';

interface CloseOptions {
  userId: string;
  actionId: string;
  from: PendingActionState[];
  outcome: Outcome;
  /** 실패로 남는 카드의 다시 하기 단추. */
  retryLabel: (action: typeof pendingActions.$inferSelect) => string;
  /** 연결을 끊어 닫을 때 카드에서 지우는 값. */
  wipeOps: PatchOp[];
}

/**
 * [from] 상태인 카드를 [outcome] 으로 옮긴다. 하지 못한 것은 연결을 다시 보고, 그 사이에 끊었으면 값을 지우고 닫는다.
 * 연결 행을 잠가 끊기 작업과 순서를 세운다.
 */
export async function closeCard(deps: FeatureDeps, o: CloseOptions): Promise<void> {
  const mine = and(eq(pendingActions.id, o.actionId), eq(pendingActions.userId, o.userId));
  const envs = await deps.db.transaction(async (tx) => {
    const [seen] = await tx.select({ payload: pendingActions.payload }).from(pendingActions).where(mine).limit(1);
    const connectionId = (seen?.payload as { connectionId?: string } | undefined)?.connectionId;
    let final = o.outcome;
    let wipe = false;
    if (o.outcome.state !== 'done' && connectionId) {
      const [conn] = await tx.select({ status: connections.status }).from(connections).where(eq(connections.id, connectionId)).for('share');
      if (!conn || conn.status === 'disconnecting') {
        final = { state: 'expired', text: DISCONNECTED_TEXT };
        wipe = true;
      }
    }
    const [a] = await tx.select().from(pendingActions).where(mine).for('update');
    if (!a || !o.from.includes(a.state)) return [] as Envelope[];
    const version = a.version + 1;
    await tx.update(pendingActions).set({ state: final.state, version, ...(wipe ? { payload: {} } : {}) }).where(eq(pendingActions.id, a.id));
    const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
    if (!card) return [];
    const ops: PatchOp[] = [
      { op: 'replace', path: '/status', value: final.state },
      { op: 'replace', path: '/statusText', value: final.text },
      { op: 'replace', path: '/version', value: version },
      ...(final.state === 'failed' ? ([{ op: 'replace', path: '/approveLabel', value: o.retryLabel(a) }] as PatchOp[]) : []),
      ...(wipe ? o.wipeOps : []),
    ];
    return [(await patchCardTx(tx, { userId: o.userId, cardId: card.id, ops })).env];
  });
  for (const env of envs) await publishEnvelope(deps.redis, o.userId, env);
}
