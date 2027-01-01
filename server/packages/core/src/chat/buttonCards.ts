// 말로는 승인되지 않고 단추로만 되는 카드(명세 21 §7). 대기 목록에 싣고, 그만두라는 말에는 닫는다.
import { and, asc, eq, inArray } from 'drizzle-orm';
import { cards, pendingActions, type Db } from '@pickle/db';
import { patchCardTx, publishEnvelope } from '@pickle/events';
import type { Redis } from 'ioredis';

const CLOSED_TEXT = { calendar_add: '일정에 넣지 않았어요', calendar_change: '바꾸지 않았어요', calendar_delete: '지우지 않았어요', mail_change: '메일은 그대로 두었어요', mail_send: '보내지 않았어요' } as const;
type Kind = keyof typeof CLOSED_TEXT;

export interface ButtonCard {
  id: string;
  title: string;
  rows: Array<{ label: string; value: string }>;
}

/** 열린 일정·메일 카드. 「되돌리기」 카드는 기다리는 일이 아니라 뺀다. 만료된 것은 정리가 닫는다. */
export async function buttonCards(db: Db, userId: string): Promise<ButtonCard[]> {
  const found = await db
    .select({ id: pendingActions.id, payload: pendingActions.payload, state: cards.state })
    .from(pendingActions)
    .innerJoin(cards, eq(cards.actionId, pendingActions.id))
    .where(and(eq(pendingActions.userId, userId), inArray(pendingActions.kind, Object.keys(CLOSED_TEXT) as Kind[]), inArray(pendingActions.state, ['open', 'failed'])))
    .orderBy(asc(pendingActions.id));
  return found
    .filter((f) => !(f.payload as { undo?: boolean }).undo)
    .map((f) => {
      // 메일 카드의 보낸이·제목은 남이 쓴 글이라 싣지 않는다.
      const state = f.state as { title?: string; rows?: ButtonCard['rows'] };
      return { id: f.id, title: state.title ?? '', rows: state.rows ?? [] };
    });
}

/** 「넣지 않기」를 누른 것과 같이 닫는다. 그 사이에 누른 카드는 두고 false. */
export async function dismissButtonCard(db: Db, redis: Redis, userId: string, id: string): Promise<boolean> {
  const env = await db.transaction(async (tx) => {
    const [a] = await tx.select().from(pendingActions).where(and(eq(pendingActions.id, id), eq(pendingActions.userId, userId))).for('update');
    if (!a || !(a.kind in CLOSED_TEXT) || (a.state !== 'open' && a.state !== 'failed')) return null;
    await tx.update(pendingActions).set({ state: 'dismissed', version: a.version + 1 }).where(eq(pendingActions.id, a.id));
    const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
    if (!card) return null;
    const patched = await patchCardTx(tx, {
      userId,
      cardId: card.id,
      ops: [
        { op: 'replace', path: '/status', value: 'dismissed' },
        { op: 'replace', path: '/statusText', value: CLOSED_TEXT[a.kind as Kind] },
        { op: 'replace', path: '/version', value: a.version + 1 },
      ],
    });
    return patched.env;
  });
  if (env) await publishEnvelope(redis, userId, env);
  return env !== null;
}
