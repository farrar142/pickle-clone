import { and, desc, eq, isNull, notLike, or } from 'drizzle-orm';
import { messages, pickles, users } from '@pickle/db';
import { LlmNotConfiguredError, NOT_CONFIGURED_TEXT, runChatTurn, SYSTEM_BODY_FLAG, TURN_FAILED_TEXT, type HistoryItem, type ModelRouter } from '@pickle/agent';
import { postMessage, publishStatus, STATUS_TTL_SECONDS } from '@pickle/events';
import type { ChatDeps } from './chat.js';

/** 모델 입력에 넣는 최근 말풍선 수. */
export const HISTORY_LIMIT = 30;

const THINKING = '생각하는 중';
const TYPING = '쓰는 중';

/** 대화가 열린 온보딩 단계(자율 수준 고르기부터). */
const CHAT_STEPS = new Set(['autonomy', 'done']);

/**
 * 대화 차례(명세 §8): 지금까지의 이력으로 모델 호출(컴퓨터 도구 없음) → 피클 말풍선.
 * 상태 줄은 「생각하는 중」 → 「쓰는 중」 → 없음. 같은 말에는 답이 한 번만 나간다(고정 clientId).
 *
 * 이력은 말풍선 하나 기준이 아니라 지금까지의 전체(최근 HISTORY_LIMIT 개)다. 앞 차례의 답도 보여야 모델이
 * 이미 답한 말에 거듭 답하지 않는다. 더 나중 사용자 말이 이미 있으면 이 차례는 건너뛴다 — 그 말의 차례가
 * 밀린 말을 한꺼번에 보고 한 번만 답한다.
 * 모델 호출이 안 되면(자격 없음·오류) 그 이유를 말풍선으로 알린다(`body.system` — 이력에는 넣지 않는다).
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
    if (!u || !CHAT_STEPS.has(u.onboardingStep)) return; // 온보딩 전에는 모델을 부르지 않는다
    // 더 나중 사용자 말(선택 말풍선 제외)이 있으면 그 차례가 대신 답한다.
    const [latest] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.userId, userId), eq(messages.role, 'user'), or(isNull(messages.clientId), notLike(messages.clientId, 'choice:%'))))
      .orderBy(desc(messages.seq))
      .limit(1);
    if (latest && latest.id !== messageId) return;

    const [p] = await db.select().from(pickles).where(eq(pickles.userId, userId)).limit(1);
    const rows = await db.select().from(messages).where(eq(messages.userId, userId)).orderBy(desc(messages.seq)).limit(HISTORY_LIMIT);
    const history: HistoryItem[] = rows
      .reverse()
      .filter((r) => r.kind === 'text' && typeof (r.body as { text?: unknown }).text === 'string' && !(r.body as Record<string, unknown>)[SYSTEM_BODY_FLAG])
      .map((r) => ({ role: r.role as 'user' | 'pickle', text: (r.body as { text: string }).text }));

    let text: string;
    let system = false;
    let current: string | null = THINKING;
    await publishStatus(redis, userId, current);
    // 차례가 길어져도 상태가 TTL 로 사라지지 않게 갱신한다. worker 가 죽으면 TTL 뒤에 저절로 지워진다.
    const keepAlive = setInterval(() => void publishStatus(redis, userId, current).catch(() => undefined), (STATUS_TTL_SECONDS * 1000) / 3);
    keepAlive.unref();
    try {
      text = await runChatTurn({ router, context: { userName: u.name ?? '사용자', pickleName: p?.name ?? '피클' }, history });
      current = TYPING;
      await publishStatus(redis, userId, current);
    } catch (e) {
      system = true;
      text = e instanceof LlmNotConfiguredError ? NOT_CONFIGURED_TEXT : TURN_FAILED_TEXT;
      if (!(e instanceof LlmNotConfiguredError)) console.error('[worker] 대화 차례 실패', { userId, messageId }, e);
    }
    try {
      await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: system ? { text, [SYSTEM_BODY_FLAG]: true } : { text }, clientId: replyId });
    } finally {
      clearInterval(keepAlive);
      await publishStatus(redis, userId, null);
    }
  };
}
