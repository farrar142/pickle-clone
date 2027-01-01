// 밤사이 모은 알림(자동화, 먼저 말하기의 제안)을 꺼낸다. 8시 알림(automation)과 브리핑(schedule)이 같이 쓴다.
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { automations, heldNotices, permissionRequests, users, type DbExecutor } from '@pickle/db';

export const heldBriefingLine = (n: number) => `조용한 시간에 알려 드린 것 ${n}건이 위에 있어요`;

/**
 * 모은 것을 비우고 아직 알릴 것의 수와 그 자동화 하나를 돌려준다. 앱이 채팅을 띄운 뒤에 생긴 것만 세고, 이미 답한 물음은 뺀다.
 * 부르는 쪽이 사용자 잠금을 잡는다.
 */
export async function takeHeld(tx: DbExecutor, userId: string): Promise<{ count: number; automationId: string | null; asks: boolean }> {
  const [u] = await tx.select({ seen: users.chatSeenAt }).from(users).where(eq(users.id, userId));
  const taken = await tx.delete(heldNotices).where(eq(heldNotices.userId, userId)).returning();
  const unseen = taken.filter((n) => !u?.seen || n.createdAt > u.seen);
  const asked = unseen.filter((n) => n.kind === 'request').map((n) => n.refId);
  const open = asked.length === 0 ? [] : await tx.select({ id: permissionRequests.id }).from(permissionRequests).where(and(inArray(permissionRequests.id, asked), eq(permissionRequests.status, 'open')));
  const count = unseen.length - asked.length + open.length;
  if (count === 0) return { count, automationId: null, asks: false };
  // 먼저 말하기의 것뿐이면 자동화 알림으로 보내지 않는다.
  if (unseen.every((n) => n.kind === 'suggestion' || n.kind === 'proactive')) return { count, automationId: null, asks: false };
  // 알림의 `scheduleId` 자리에 넣을 자동화. 앱은 그 값이 비면 알림을 버린다.
  const [a] = await tx.select({ id: automations.id }).from(automations).where(eq(automations.userId, userId)).orderBy(sql`${automations.deletedAt} IS NOT NULL`, asc(automations.createdAt)).limit(1);
  return { count, automationId: a?.id ?? null, asks: open.length > 0 };
}
