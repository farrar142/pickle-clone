// 거는 중인 연습 전화를 옮기는 한 곳. 앱(`/v1/phone-calls`)과 개발용 받는 화면(`/__dev/phone`)이 함께 써서 먼저 받은 쪽만 받는다.
import { and, eq, gt, isNull } from 'drizzle-orm';
import { phoneCalls } from '@pickle/db';
import { publishEvent } from '@pickle/events';
import { CALL_LIMITS } from '@pickle/protocol';
import type { AppContext } from './app.js';
import { ApiError } from './http.js';

export const phoneEnded = () => new ApiError(409, 'phone_ended', '이미 끝난 전화예요');

export type RingAnswer = 'active' | 'declined' | 'no_answer' | 'failed';

/** 거는 중이고 60초가 지나지 않은 전화를 [status] 로 옮기고 그 통화 id 를 준다. 아니면 409. */
export async function answerRing(ctx: Pick<AppContext, 'db' | 'redis' | 'now'>, userId: string, id: string, status: RingAnswer): Promise<string> {
  const at = new Date(ctx.now());
  const [row] = await ctx.db
    .update(phoneCalls)
    .set({ status, ...(status === 'active' ? { answeredAt: at } : { endedAt: at }) })
    .where(
      and(
        eq(phoneCalls.id, id),
        eq(phoneCalls.userId, userId),
        isNull(phoneCalls.deletedAt),
        eq(phoneCalls.practice, true),
        eq(phoneCalls.status, 'calling'),
        gt(phoneCalls.calledAt, new Date(at.getTime() - CALL_LIMITS.phoneRingMs)),
      ),
    )
    .returning({ callId: phoneCalls.callId });
  if (!row?.callId) throw phoneEnded();
  await publishEvent(ctx.db, ctx.redis, userId, 'phone.changed', { phoneCallId: id, status });
  return row.callId;
}
