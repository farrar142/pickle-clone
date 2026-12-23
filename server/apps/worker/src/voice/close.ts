// 통화를 닫는다. `calls` 를 닫는 모든 길은 그 통화의 `phone_calls` 도 닫는다(명세 07 §5).
import { and, eq, inArray, ne } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { calls, phoneCalls, type Db } from '@pickle/db';
import { publishEvent } from '@pickle/events';
import type { CallEndReason } from '@pickle/protocol';

/** 이미 닫힌 통화면 아무것도 하지 않고 false. */
export async function closeCall(deps: { db: Db; redis: Redis; now: () => Date }, callId: string, reason: CallEndReason): Promise<boolean> {
  const { db, redis } = deps;
  const at = deps.now();
  const [call] = await db
    .update(calls)
    .set({ status: 'ended', endReason: reason, endedAt: at })
    .where(and(eq(calls.id, callId), ne(calls.status, 'ended')))
    .returning({ userId: calls.userId });
  if (!call) return false;
  // 연결이 끊겨 닫는 통화의 대행 전화는 받은 뒤라도 「연결 실패」다. 그 밖에 받은 뒤 닫히면 끊긴 통화(`cut`)다.
  const broken = reason === 'restart' || reason === 'agent_lost' || reason === 'voice_unavailable' || reason === 'lost';
  const failed = await db
    .update(phoneCalls)
    .set({ status: 'failed', endedAt: at })
    .where(and(eq(phoneCalls.callId, callId), inArray(phoneCalls.status, broken ? ['queued', 'calling', 'active', 'waiting_owner'] : ['queued', 'calling'])))
    .returning({ id: phoneCalls.id });
  const cut = await db
    .update(phoneCalls)
    .set({ status: 'completed', outcome: 'cut', endedAt: at })
    .where(and(eq(phoneCalls.callId, callId), inArray(phoneCalls.status, ['active', 'waiting_owner'])))
    .returning({ id: phoneCalls.id });
  await publishEvent(db, redis, call.userId, 'call.changed', { callId, status: 'ended', endReason: reason });
  for (const p of failed) await publishEvent(db, redis, call.userId, 'phone.changed', { phoneCallId: p.id, status: 'failed' });
  for (const p of cut) await publishEvent(db, redis, call.userId, 'phone.changed', { phoneCallId: p.id, status: 'completed' });
  return true;
}
