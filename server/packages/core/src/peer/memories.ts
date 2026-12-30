// 상대에게 말할 수 있는 「연결에서 안 것」(명세 18 §8). 상대 문맥(피클끼리 대화·대행 전화)이 쓴다. 기본은 말하지 않음이다.
import { and, desc, eq, gt, inArray, isNotNull, isNull, ne, notExists, or } from 'drizzle-orm';
import { material } from '@pickle/agent';
import { connections, memories, memorySources, type Db } from '@pickle/db';
import { categoryMinLevel, FACT_CATEGORIES, type ContactLevel } from '@pickle/protocol';

const PEER_MEMORIES = 50;

/**
 * 「맞아요」를 눌렀고, 분류가 있고, 연결이 있으며, 본 연결이 모두 「공개 범위에 따라」인 기억.
 * 단계와 「말하지 않는 것」은 부르는 쪽이 `facts` 와 함께 거른다.
 */
export async function peerMemories(db: Db, userId: string, now: Date): Promise<Array<{ text: string; minLevel: ContactLevel }>> {
  const closed = db
    .select({ id: memorySources.memoryId })
    .from(memorySources)
    .innerJoin(connections, eq(connections.id, memorySources.connectionId))
    .where(and(eq(memorySources.memoryId, memories.id), or(ne(connections.peerShare, 'by_level'), eq(connections.status, 'disconnecting'))));
  const rows = await db
    .select({ text: memories.text, category: memories.category })
    .from(memories)
    .innerJoin(connections, and(eq(connections.id, memories.connectionId), eq(connections.userId, memories.userId)))
    .where(
      and(
        eq(memories.userId, userId),
        isNotNull(memories.confirmedAt),
        isNull(memories.deletedAt),
        or(isNull(memories.expiresAt), gt(memories.expiresAt, now)),
        inArray(memories.category, [...FACT_CATEGORIES]),
        eq(connections.peerShare, 'by_level'),
        ne(connections.status, 'disconnecting'),
        notExists(closed),
      ),
    )
    .orderBy(desc(memories.lastSeenAt))
    .limit(PEER_MEMORIES);
  return rows.map((r) => ({ text: material(r.text), minLevel: categoryMinLevel(r.category as (typeof FACT_CATEGORIES)[number]) }));
}
