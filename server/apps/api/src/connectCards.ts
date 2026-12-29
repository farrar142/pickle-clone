import { and, eq, sql } from 'drizzle-orm';
import { cards, pendingActions, type DbExecutor } from '@pickle/db';
import { patchCardTx, type Envelope } from '@pickle/events';
import type { ConnectTarget, PatchOp } from '@pickle/protocol';

/** 채팅에 띄운 휴대폰 쪽 연결 카드(캘린더·연락처)는 켜면 닫는다. */
export async function closeConnectCards(tx: DbExecutor, userId: string, provider: ConnectTarget): Promise<Envelope[]> {
  const open = await tx
    .select()
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'connect'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload}->>'provider' = ${provider}`))
    .for('update');
  const envs: Envelope[] = [];
  for (const a of open) {
    const version = a.version + 1;
    await tx.update(pendingActions).set({ state: 'done', version }).where(eq(pendingActions.id, a.id));
    const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
    if (!card) continue;
    const ops: PatchOp[] = [
      { op: 'replace', path: '/status', value: 'done' },
      { op: 'replace', path: '/statusText', value: '연결했어요' },
      { op: 'replace', path: '/version', value: version },
    ];
    envs.push((await patchCardTx(tx, { userId, cardId: card.id, ops })).env);
  }
  return envs;
}
