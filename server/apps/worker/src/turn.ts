import { and, desc, eq, lte } from 'drizzle-orm';
import { messages, pickles, users } from '@pickle/db';
import { LlmNotConfiguredError, NOT_CONFIGURED_TEXT, runChatTurn, TURN_FAILED_TEXT, type HistoryItem, type ModelRouter } from '@pickle/agent';
import { postMessage, publishStatus } from '@pickle/events';
import type { ChatDeps } from './chat.js';

/** 모델 입력에 넣는 최근 말풍선 수. */
export const HISTORY_LIMIT = 30;

const THINKING = '생각 중...';
const TYPING = '입력 중…';

/**
 * 대화 차례(명세 §8): 방금 온 사용자 말 → 최근 이력으로 모델 호출(컴퓨터 도구 없음) → 피클 말풍선.
 * 상태 줄은 「생각 중...」 → 「입력 중…」 → 없음. 같은 말에는 답이 한 번만 나간다(고정 clientId).
 * 모델 호출이 안 되면(자격 없음·오류) 그 이유를 말풍선으로 알린다.
 */
export function createTurnRunner(router: ModelRouter) {
  return async (deps: ChatDeps, userId: string, messageId: string): Promise<void> => {
    const { db, redis } = deps;
    const [m] = await db.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.userId, userId))).limit(1);
    if (!m || m.role !== 'user' || m.seq == null) return;
    const replyId = `turn:${messageId}`;
    const [done] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, userId), eq(messages.clientId, replyId))).limit(1);
    if (done) return; // 이미 답했다

    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    const [p] = await db.select().from(pickles).where(eq(pickles.userId, userId)).limit(1);
    const rows = await db
      .select()
      .from(messages)
      .where(and(eq(messages.userId, userId), lte(messages.seq, m.seq)))
      .orderBy(desc(messages.seq))
      .limit(HISTORY_LIMIT);
    const history: HistoryItem[] = rows
      .reverse()
      .filter((r) => r.kind === 'text' && typeof (r.body as { text?: unknown }).text === 'string')
      .map((r) => ({ role: r.role as 'user' | 'pickle', text: (r.body as { text: string }).text }));

    let text: string;
    await publishStatus(redis, userId, THINKING);
    try {
      text = await runChatTurn({ router, context: { userName: u?.name ?? '사용자', pickleName: p?.name ?? '피클' }, history });
      await publishStatus(redis, userId, TYPING);
    } catch (e) {
      text = e instanceof LlmNotConfiguredError ? NOT_CONFIGURED_TEXT : TURN_FAILED_TEXT;
      if (!(e instanceof LlmNotConfiguredError)) console.error('[worker] 대화 차례 실패', { userId, messageId }, e);
    }
    try {
      await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text }, clientId: replyId });
    } finally {
      await publishStatus(redis, userId, null);
    }
  };
}
