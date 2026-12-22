import { and, eq, sql } from 'drizzle-orm';
import { judgeAnswer, logFailure, type ModelRouter } from '@pickle/agent';
import { messages, permissionRequests, tasks, type Db } from '@pickle/db';
import { announcePermissionAnswer, applyPermissionAnswerTx, declinesOption, publishStatus } from '@pickle/events';
import type { Redis } from 'ioredis';
import type { WaitingPermission } from './promptState.js';

export const CLASSIFY_TIMEOUT_MS = 10_000;
/** 카드에 남기는 채팅 답의 길이(코드 포인트). 말풍선 원문은 그대로다. */
const ANSWER_TEXT_LIMIT = 200;

export const clipAnswer = (s: string) => ([...s].length > ANSWER_TEXT_LIMIT ? `${[...s].slice(0, ANSWER_TEXT_LIMIT - 1).join('')}…` : s);

/**
 * 채팅으로 한 허락 답(둘째 조각 명세 §6): 가벼운 모델이 열린 요청의 답이라고 판정하면 버튼과 같이 확정한다.
 * 확정했으면 true — 대화 차례는 답 말풍선 없이 끝난다. 답이 아니거나 시간 초과·오류·확정에서 진 경우는 false.
 * 판정을 마쳤다는 표식은 그 말의 `body.answered` 다(확정과 한 트랜잭션).
 */
export async function answerByChat(
  deps: { db: Db; redis: Redis },
  o: { router: ModelRouter; userId: string; messageId: string; text: string; open: WaitingPermission[]; timeoutMs: number; computerQueue?: { enqueueResume?(taskId: string, userId: string, requestId: string): Promise<void> } },
): Promise<boolean> {
  const { db, redis } = deps;
  const { userId, messageId } = o;
  // 판정의 입력과 결과를 되짚을 수 있게 남긴다. 글(말·카드 내용)은 남기지 않는다.
  const startedAt = Date.now();
  const trace = (result: string, extra: Record<string, unknown> = {}) =>
    console.log('[worker] answer_judged', JSON.stringify({ userId, messageId, open: o.open.map((r) => r.requestId), textLength: [...o.text].length, elapsedMs: Date.now() - startedAt, result, ...extra }));
  const judged = await judgeAnswer(o.router, o.text, o.open, AbortSignal.timeout(o.timeoutMs)).catch((e) => (logFailure('answer_judge_failed', { userId, messageId }, e), null));
  if (!judged) return (trace('failed'), false);
  const { requestId } = judged;
  if (!requestId) return (trace('other'), false);
  const out = await db.transaction(async (tx) => {
    const [r] = await tx.select().from(permissionRequests).where(and(eq(permissionRequests.id, requestId), eq(permissionRequests.userId, userId))).for('update').limit(1);
    if (r?.status !== 'open') return null;
    const [task] = await tx.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, r.taskId)).limit(1);
    if (task?.status !== 'awaiting_permission') return null;
    const envs = await applyPermissionAnswerTx(tx, { userId, requestId: r.id, taskId: r.taskId, optionId: judged.optionId, answerText: clipAnswer(o.text), answeredBy: 'chat', superseded: judged.kind === 'change', declined: judged.declines || declinesOption(r.options, judged.optionId), at: new Date() }, async () => {
      await tx
        .update(messages)
        .set({ body: sql`${messages.body} || ${JSON.stringify({ answered: { requestId: r.id, optionId: judged.optionId } })}::jsonb` })
        .where(eq(messages.id, messageId));
      return null;
    });
    return { envs, taskId: r.taskId };
  });
  trace(out ? 'confirmed' : 'lost', { kind: judged.kind, requestId, optionId: judged.optionId });
  if (!out) return false;
  // 이어 가는 작업이 상태 줄을 새로 쓰므로, 깨우기 전에 이 차례의 「생각 중」을 지운다.
  await publishStatus(redis, userId, null);
  await announcePermissionAnswer(redis, { userId, requestId, ...out });
  // 버튼 답과 같다: 컨테이너를 이미 내렸으면 이 job 이 잇는다. 못 넣어도 worker 의 1분 정리가 다시 넣는다.
  await o.computerQueue?.enqueueResume?.(out.taskId, userId, requestId).catch((e) => logFailure('resume_enqueue_failed', { userId, taskId: out.taskId }, e));
  return true;
}
