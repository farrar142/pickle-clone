import { and, eq, inArray } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { permissionRequests, type Db } from '@pickle/db';
import { LIVE_KILL_CHANNEL } from '@pickle/protocol';

/**
 * 로그인이 끊긴 사용자(로그아웃·기기 해제·계정 삭제)의 열린 직접 조작을 끊는다(넷째 조각 명세 §7). 요청은 남는다.
 * 아직 안 쓴 토큰은 발급한 세션이 죽었으므로 교환에서 거절된다(`routes/live.ts`).
 */
export async function cutLive(db: Db, redis: Redis, userIds: string[]): Promise<void> {
  if (userIds.length === 0) return;
  const rows = await db
    .select({ id: permissionRequests.id })
    .from(permissionRequests)
    .where(and(inArray(permissionRequests.userId, userIds), eq(permissionRequests.kind, 'takeover'), eq(permissionRequests.status, 'open')));
  for (const r of rows) await redis.publish(LIVE_KILL_CHANNEL, r.id);
}
