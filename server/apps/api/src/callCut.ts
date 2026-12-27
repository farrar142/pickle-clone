// 로그인이 끊길 때 그 통화를 닫는다(명세 09 §5).
import { and, eq, isNull } from 'drizzle-orm';
import { sessions, type DbExecutor } from '@pickle/db';
import { closeSessionCalls, type CallCut } from '@pickle/events';
import type { AppContext } from './app.js';
import { ApiError } from './http.js';

export const signedOut = () => new ApiError(401, 'unauthorized', '로그인이 필요해요.');

/** 방 지우기는 기다리지 않는다: 응답 없는 LiveKit 이 비밀번호 바꾸기·로그아웃을 붙잡지 않는다. */
export async function closeCutCalls(ctx: Pick<AppContext, 'db' | 'redis' | 'rooms' | 'now'>, userId: string, cut: CallCut): Promise<void> {
  const { db, redis, rooms } = ctx;
  const later = rooms && {
    async deleteRoom(room: string): Promise<void> {
      void rooms.deleteRoom(room).catch((e: unknown) => console.warn(JSON.stringify({ event: 'room_delete_failed', callId: room, error: e instanceof Error ? e.name : 'unknown' })));
    },
  };
  await closeSessionCalls({ db, redis, rooms: later }, userId, cut, ctx.now());
}

/** 살아 있는 세션이면 트랜잭션이 끝날 때까지 폐기를 막는다(`cutSignIns` 는 세션 행을 고친다). */
export async function holdSession(tx: DbExecutor, sessionId: string): Promise<boolean> {
  const rows = await tx.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt))).for('share');
  return rows.length > 0;
}
