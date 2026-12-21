import { and, desc, eq, inArray, isNull, notLike, or } from 'drizzle-orm';
import { cards, messages, pickles, tasks, users } from '@pickle/db';
import {
  buildSystemPrompt,
  computerToolSet,
  fallbackTitle,
  isComputerToolName,
  LlmNotConfiguredError,
  logFailure,
  NOT_CONFIGURED_TEXT,
  runAgentStep,
  suggestTaskTitle,
  titleSource,
  SYSTEM_BODY_FLAG,
  toModelMessages,
  TURN_FAILED_TEXT,
  type HistoryItem,
  type ModelRouter,
} from '@pickle/agent';
import { createTaskCard, patchCard, postMessage, publishStatus, STATUS_TTL_SECONDS, type TaskCardState } from '@pickle/events';
import type { ChatDeps } from './chat.js';
import { ACTIVE_STATUSES, transitionTask } from './taskState.js';
import type { Handoff } from './task.js';
import { taskFailedText } from './texts.js';

/** 모델 입력에 넣는 최근 말풍선 수. */
export const HISTORY_LIMIT = 30;

const THINKING = '생각 중...';
const TYPING = '입력 중…';

/** 대화가 열린 온보딩 단계(자율 수준 고르기부터). */
const CHAT_STEPS = new Set(['autonomy', 'done']);

/**
 * 대화 차례(명세 §8): 지금까지의 이력으로 모델 호출(컴퓨터 도구 없음) → 피클 말풍선.
 * 상태 줄은 「생각 중...」 → 「입력 중…」 → 없음. 같은 말에는 답이 한 번만 나간다(고정 clientId).
 *
 * 이력은 말풍선 하나 기준이 아니라 지금까지의 전체(최근 HISTORY_LIMIT 개)다. 앞 차례의 답도 보여야 모델이
 * 이미 답한 말에 거듭 답하지 않는다. 더 나중 사용자 말이 이미 있으면 이 차례는 건너뛴다 — 그 말의 차례가
 * 밀린 말을 한꺼번에 보고 한 번만 답한다.
 * 모델 호출이 안 되면(자격 없음·오류) 그 이유를 말풍선으로 알린다(`body.system` — 이력에는 넣지 않는다).
 */
export interface TurnOptions {
  /** 있으면 컴퓨터 도구를 모델에 보이고, 첫 호출에서 차례를 끝내고 작업을 넘긴다. 없으면 도구 없이 답만 한다. */
  computerQueue?: { enqueue(taskId: string, userId: string): Promise<void> };
}

export function createTurnRunner(router: ModelRouter, opts: TurnOptions = {}) {
  return async (deps: ChatDeps, userId: string, messageId: string): Promise<void> => {
    const { db, redis } = deps;
    const [m] = await db.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.userId, userId))).limit(1);
    if (!m || m.role !== 'user' || m.seq == null) return;
    const replyId = `turn:${messageId}`;
    const [done] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, userId), eq(messages.clientId, replyId))).limit(1);
    if (done) return; // 이미 답했다
    const [handed] = await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.userId, userId), eq(tasks.messageId, messageId))).limit(1);
    if (handed) return; // 이미 작업으로 넘겼다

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
      try {
        const active = await activeTasks(deps, userId);
        const modelMessages = toModelMessages(history);
        if (modelMessages.at(-1)?.role !== 'user') throw new Error('대화 이력의 마지막은 사용자의 말이어야 한다');
        const step = await runAgentStep({
          router,
          system: buildSystemPrompt({ userName: u.name ?? '사용자', pickleName: p?.name ?? '피클', activeTasks: active, computer: opts.computerQueue !== undefined }),
          messages: modelMessages,
          tools: opts.computerQueue ? computerToolSet() : {},
        });
        const calls = step.calls.filter((c) => isComputerToolName(c.name));
        if (calls.length > 0 && opts.computerQueue) {
          // 첫 컴퓨터 도구 호출: 대화 차례는 여기서 끝나고 작업이 이어받는다.
          await handOff(deps, opts.computerQueue, router, { userId, messageId, userText: (m.body as { text?: string }).text ?? '', leadIn: step.text, handoff: { messages: [...modelMessages, ...step.responseMessages], calls, ...(step.truncated ? { truncated: true } : {}) } });
          return;
        }
        text = step.text;
        if (!text) throw new Error('모델이 빈 답을 돌려줬다');
        current = TYPING;
        await publishStatus(redis, userId, current);
      } catch (e) {
        system = true;
        text = e instanceof LlmNotConfiguredError ? NOT_CONFIGURED_TEXT : TURN_FAILED_TEXT;
        if (!(e instanceof LlmNotConfiguredError)) logFailure('turn_failed', { userId, messageId }, e);
      }
      await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: system ? { text, [SYSTEM_BODY_FLAG]: true } : { text }, clientId: replyId });
    } finally {
      clearInterval(keepAlive);
      await publishStatus(redis, userId, null);
    }
  };
}

/** 진행 중인 작업의 제목과 현재 단계 줄(모델이 새 말에 답할 때 본다). */
async function activeTasks(deps: ChatDeps, userId: string): Promise<Array<{ title: string; step: string | null }>> {
  const rows = await deps.db
    .select({ title: tasks.title, status: tasks.status, state: cards.state })
    .from(tasks)
    .leftJoin(cards, eq(cards.taskId, tasks.id))
    .where(and(eq(tasks.userId, userId), inArray(tasks.status, [...ACTIVE_STATUSES])))
    .orderBy(tasks.queuedAt);
  return rows.map((r) => ({
    title: r.title ?? '작업',
    step: r.status === 'running' ? ((r.state as TaskCardState | null)?.currentLabel ?? null) : '준비하는 중',
  }));
}

interface HandOffInput {
  userId: string;
  messageId: string;
  userText: string;
  /** 모델이 도구를 부르기 전에 한 말(있으면 말풍선으로 먼저 나간다). */
  leadIn: string;
  handoff: Handoff;
}

/** 작업 행·카드를 만들고 `computer` 큐에 넣는다. 큐에 못 넣으면 그 자리에서 실패로 닫는다. */
async function handOff(deps: ChatDeps, queue: NonNullable<TurnOptions['computerQueue']>, router: ModelRouter, o: HandOffInput): Promise<void> {
  const { db, redis } = deps;
  const userTexts = o.handoff.messages.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content as string);
  const title = (await suggestTaskTitle(router, titleSource(userTexts.length > 0 ? userTexts : [o.userText], o.handoff.calls)).catch((e) => (logFailure('task_title_failed', { userId: o.userId, messageId: o.messageId }, e), ''))) || fallbackTitle(o.userText);
  if (o.leadIn) await postMessage(db, redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: o.leadIn }, clientId: `lead:${o.messageId}` });
  const [task] = await db.insert(tasks).values({ userId: o.userId, messageId: o.messageId, title, status: 'queued', handoff: o.handoff }).returning({ id: tasks.id });
  const state: TaskCardState = { title, status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
  const card = await createTaskCard(db, redis, { userId: o.userId, taskId: task!.id, state });
  try {
    await queue.enqueue(task!.id, o.userId);
  } catch (e) {
    console.error('[worker] 컴퓨터 큐에 넣지 못했다', { taskId: task!.id }, e);
    const finishedAt = new Date();
    if (await transitionTask(db, task!.id, 'failed', { errorCode: 'queue_error', finishedAt })) {
      await patchCard(db, redis, { userId: o.userId, cardId: card.cardId, ops: [{ op: 'replace', path: '/status', value: 'failed' }, { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() }] });
      await postMessage(db, redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: taskFailedText('queue_error'), [SYSTEM_BODY_FLAG]: true }, clientId: `task-failed:${task!.id}` });
    }
  }
}
