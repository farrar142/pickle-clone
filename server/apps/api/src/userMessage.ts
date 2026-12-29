import type { DictatedSpan } from '@pickle/protocol';
import { eq } from 'drizzle-orm';
import { users } from '@pickle/db';
import { markPending, postMessage } from '@pickle/events';
import type { AppContext } from './app.js';

/** 대화가 열리는 온보딩 단계(자율 수준 고르기부터). */
const CHAT_STEPS = new Set(['autonomy', 'done']);

export type SentMessage =
  | { ok: false; code: 'onboarding_required' | 'rate_limited' }
  /** `enqueue` 는 받았다고 답한 뒤 부른다. 이미 있던 말이면 대화 차례를 다시 만들지 않는다. */
  | { ok: true; messageId: string; enqueue: () => Promise<void> };

/** 사용자의 말 하나를 저장한다: `message.send` 와 둘러보기 「시작하기」가 함께 쓴다. */
export async function sendUserMessage(ctx: AppContext, userId: string, body: { text: string; fromExplore?: true; dictated?: DictatedSpan[] }, clientId: string): Promise<SentMessage> {
  const { db, redis, now } = ctx;
  const [u] = await db.select({ step: users.onboardingStep }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u || !CHAT_STEPS.has(u.step)) return { ok: false, code: 'onboarding_required' };
  // 사용자당 분당 한도(고정 창). 넘으면 저장도 모델 호출도 하지 않는다.
  const key = `pickle:rate:${userId}:${Math.floor(now() / 60_000)}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 120);
  if (count > ctx.config.chatRatePerMinute) return { ok: false, code: 'rate_limited' };
  const posted = await postMessage(db, redis, { userId, role: 'user', kind: 'text', body, clientId });
  // 새 말의 판정이 끝날 때까지 버튼 답을 잡아 둔다(둘째 조각 명세 §6). 표시는 worker 가 치운다.
  if (posted.created) await markPending(redis, 'judging', userId, posted.message.id, ctx.config.judgeHoldMs);
  return { ok: true, messageId: posted.message.id, enqueue: async () => void (posted.created && (await ctx.chatQueue.enqueueTurn(userId, posted.message.id))) };
}
