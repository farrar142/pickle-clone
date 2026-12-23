import { and, eq, sql } from 'drizzle-orm';
import { cards, type DbExecutor } from '@pickle/db';
import { PEER_CARD_REF, PEER_RESULT_CARD_REF, type PeerCardState, type PeerResultCardState } from '@pickle/protocol';
import type { Envelope } from '../bus.js';
import { insertCard, patchCardTx } from '../cards.js';

/**
 * 용건의 카드를 만들거나 있던 것을 고친다(용건·주인·번들 이름마다 하나). 용건 행을 잠근 트랜잭션 안에서 부르고, 발행은 커밋 뒤.
 */
async function putCard(tx: DbExecutor, o: { userId: string; errandId: string; bundleRef: string; state: object }): Promise<{ cardId: string; envs: Envelope[] }> {
  const name = o.bundleRef.split('@')[0]!;
  const [existing] = await tx
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.peerErrandId, o.errandId), eq(cards.userId, o.userId), sql`split_part(${cards.bundleRef}, '@', 1) = ${name}`));
  if (!existing) {
    const { card, envs } = await insertCard(tx, { userId: o.userId, peerErrandId: o.errandId, bundleRef: o.bundleRef, state: o.state });
    return { cardId: card.cardId, envs };
  }
  const ops = Object.entries(o.state).map(([k, value]) => ({ op: 'add' as const, path: `/${k}`, value }));
  const { env } = await patchCardTx(tx, { userId: o.userId, cardId: existing.id, ops });
  return { cardId: existing.id, envs: [env] };
}

export const putPeerCardTx = (tx: DbExecutor, userId: string, state: PeerCardState) =>
  putCard(tx, { userId, errandId: state.errandId, bundleRef: PEER_CARD_REF, state });
export const putPeerResultCardTx = (tx: DbExecutor, userId: string, state: PeerResultCardState) =>
  putCard(tx, { userId, errandId: state.errandId, bundleRef: PEER_RESULT_CARD_REF, state });
